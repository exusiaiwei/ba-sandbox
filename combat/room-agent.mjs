// 本机开发工具。每个进程只接入一个浏览器席位，stdin/stdout 每行一条 JSON。
// ROOM_URL=... node combat/room-agent.mjs B [Playwright 模块路径]
import { once } from "node:events";
import { createInterface } from "node:readline";
import { stdin, stdout } from "node:process";

const [side, modulePath] = process.argv.slice(2);
const url = new URL(process.env.ROOM_URL || "about:blank");
if (!["A","B"].includes(side) || !["127.0.0.1","localhost","[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) || !/;room=[a-f0-9]{32}$/i.test(url.hash))
  throw Error("需要本机开发站的 ROOM_URL 和 A 或 B 席位");

const { chromium } = await import(modulePath || "playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
  args: ["--enable-unsafe-swiftshader", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"] });
async function send(obj) {
  if (!stdout.write(JSON.stringify(obj) + "\n")) await once(stdout, "drain");
}

try {
  const page = await browser.newPage();
  page.setDefaultTimeout(90000);
  await page.addInitScript(side => {
    localStorage.setItem("ba-sandbox:prefs", JSON.stringify({ peer: { name: "Agent " + side } }));
  }, side);
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.renderer);
  // 仍使用同一份沙盘数据和视野；无人观看时跳过 WebGL 绘制。
  await page.evaluate(() => { sb.view.renderer.render = () => {}; });
  await page.waitForFunction(() => sb.store.table?.battle.supported &&
    sb.view.hf && document.querySelector("#loading").hidden);
  // A 可从空沙盘发起。已在推演中的房间会自动跟随，不能等待恢复规划编辑权限。
  if (side === "A") {
    await page.waitForFunction(() => sb.store.table?.battle.state ||
      document.querySelector('#combatEntry[aria-label="开始推演"]:enabled'));
    if (!await page.evaluate(() => !!sb.store.table?.battle.state)) await page.click("#combatEntry");
  }
  await page.waitForSelector("#drillControl:enabled");
  await page.selectOption("#drillControl", side);
  await page.waitForFunction(side => sb.player?.observe()?.side === side, side);
  const player = await page.evaluateHandle(() => sb.player);
  if (!await player.evaluate(p => !!p?.observe())) throw Error(await page.textContent("#planImportResult") || "未能选择操控方");
  let input;
  // 推演结束后离开，绝不重新绑定下一局。慢读者只取最新观测。
  await page.exposeFunction("onSeatFrame", frame => send({ event: "frame", frame }));
  await page.exposeFunction("onSeatClosed", () => { input?.close(); stdin.pause(); });
  await player.evaluate(p => {
    const timer = setInterval(() => {
      if (!p.observe()) { clearInterval(timer); window.onSeatClosed(); }
    }, 500);
  });
  input = createInterface({ input: stdin, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  await send({ event: "ready", side });
  for await (const line of lines) {
    let request;
    try {
      request = JSON.parse(line);
      const { op, order } = request;
      if (op === "close") break;
      if (op === "pause" || op === "play") {
        const pause = op === "pause";
        if (await player.evaluate((p, paused) => p.observe()?.paused !== paused, pause)) {
          await page.click('#battle-play [data-key="Space"]');
          await page.waitForFunction(v => sb.player?.observe()?.paused === v, pause, { timeout: 5000 });
        }
        await send({ id: request.id, ok: true });
        continue;
      }
      const result = await player.evaluate((p, { op, order }) => {
        if (!p.observe()) return { ok: false, reason: "推演已结束" };
        if (op === "observe") return { ok: true, frame: p.observe() };
        if (op === "issue") return p.issue(order);
        if (op !== "subscribe" && op !== "unsubscribe") return { ok: false, reason: "未知操作" };
        window.stopFrames?.();
        if (op === "subscribe") {
          let pending, busy = false, active = true;
          const off = p.subscribe(async frame => {
            pending = frame;
            if (busy) return;
            busy = true;
            try {
              while (active && pending) {
                const f = pending;
                pending = undefined;
                await window.onSeatFrame(f);
              }
            } finally { busy = false; }
          });
          window.stopFrames = () => { active = false; off(); };
        }
        return { ok: true };
      }, { op, order });
      await send({ id: request.id, ...result });
    } catch (e) { await send({ id: request?.id, ok: false, reason: e.message }); }
  }
  input.close();
  stdin.pause();
} finally { await browser.close(); }
