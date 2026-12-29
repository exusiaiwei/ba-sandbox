// 本机双端演习。两个独立浏览器和独立的同步服务，不访问线上房间。
// node combat/room-match.browser.mjs [Playwright 的 index.mjs 绝对路径]
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { combined } from "./engine/drill-example.ts";

const { chromium } = await import(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sandbox-hosted-"));
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: dir },
  stdio: ["ignore", "pipe", "inherit"],
});
const errors = [];
let vite, browser;
const wait = (p, fn, arg) => p.waitForFunction(fn, arg, { polling: 100, timeout: 60000 });
const observe = p => p.evaluate(() => sb.player?.observe());
const sync = p => wait(p, () => sb.store.roomProvider?.synced && sb.store.table?.battle.supported &&
  sb.store.table.activity?.map && sb.editor.writable);
async function client(url, name) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 848 }, deviceScaleFactor: 1 });
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { console.error(d.message()); errors.push(d.message()); await d.dismiss(); });
  page.setDefaultTimeout(45000);
  await page.addInitScript(name => {
    localStorage.setItem("ba-sandbox:prefs", JSON.stringify({ peer: { name, color: "#739acb" },
      layers: { shadows: false, trees: true, buildings: true },
    }));
  },name);
  console.log("加载", name);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await wait(page, () => !!window.sb?.view.renderer);
  if (!process.env.TEST_WEBGL) await page.evaluate(() => { sb.view.renderer.render = () => {}; });
  await wait(page, () => sb.view.hf && document.querySelector("#loading").hidden);
  return page;
}

async function setup() {
  const A = await client(vite.resolvedUrls.local[0] + "#baltiisk-peninsula/3d", "蓝方");
  await A.evaluate(deployment => {
    for (const [team, unitId, x, y] of deployment)
      sb.editor.add({ map: "baltiisk-peninsula", type: "unit", color: team === "A" ? "own" : "enemy",
        unitId, pts: [[x,y]], garrison: false, yaw: team === "A" ? -Math.PI/2 : Math.PI/2 });
  }, combined);
  await A.click("#roomBtn");
  await A.uncheck("#roomCarry");
  assert.equal(await A.isDisabled("#roomDuelCreate"), true);
  await A.check("#roomCarry");
  await joinBattle(A, "A", "#roomDuelCreate");
  assert.equal(await A.isVisible("#hostedInvite"), true);
  assert.equal(await A.isDisabled("#hostedPlay"), true);
  console.log("从本机部署开私密对战，保留分享选项通过");
  const B = await client(await A.evaluate(() => sb.room.shareLink()), "红方");
  await sync(B);
  for (const p of [A,B]) {
    await wait(p, n => sb.editor.planning.observe().marks.length === n, combined.length);
    await p.evaluate(() => {
      sb.setMode("3d");
      sb.view.flyTo({ mode:"3d", t:[4005,3960], o:[0,482,320] }, true);
    });
  }
  return { A,B };
}
async function joinBattle(p, side, from = "#combatEntry") {
  await p.click(from);
  await wait(p, side => sb.player?.observe()?.side === side ||
    (!document.querySelector("#planImportResult").hidden && !document.querySelector("#hostedMatch")), side);
  const frame = await observe(p);
  assert.ok(frame, await p.textContent("#planImportResult"));
  assert.equal(frame.side, side);
  assert.equal(await p.evaluate(() => sb.editor.writable), false);
  assert.ok(frame.units.some(u => u.team === side));
}

async function exercise() {
  const { A, B } = await setup();
  const plan = p => p.evaluate(() => sb.editor.planning.observe().marks);
  const original = await plan(A);
  await wait(B, () => document.querySelector("#combatEntry")?.ariaLabel === "加入对战");
  await B.click("#roomBtn");
  await joinBattle(B, "B", "#roomDuelAction");
  const a = await observe(A), b = await observe(B);
  assert.equal(a.match, b.match);
  assert.equal(a.paused && b.paused,true);
  assert.equal(await B.isVisible("#hostedPlay"), false);
  assert.equal(await A.isEnabled("#hostedFocus"), true);
  assert.equal(await B.isVisible("#memberBtn"), true);
  for (const p of [A,B]) {
    assert.equal(await p.isVisible("#battle-hud #chatBtn"), true);
    if (process.env.ROOM_SCREEN) await p.screenshot({path: process.env.ROOM_SCREEN + (p === A ? "-A.png" : "-B.png")});
    for (const [width, height] of [[1360,848],[1040,750],[812,420],[390,810]]) {
      await p.setViewportSize({width,height});
      await wait(p, w => innerWidth === w, width);
      const issues = await p.evaluate(() => {
        const rect = id => document.querySelector(id).getBoundingClientRect();
        const hud = rect("#battle-hud"), nav = rect("#hudNav"), seats = rect("#memberBtn");
        return { overlap: hud.left < nav.right - 1 && hud.top < nav.bottom - 1 && nav.top < hud.bottom - 1,
          cut: hud.left < 0 || hud.right > innerWidth, hidden: seats.top < hud.bottom - 1 };
      });
      assert.deepEqual(issues, {overlap:false,cut:false,hidden:false}, width + " 房间栏布局");
    }
    await p.setViewportSize({width:1360,height:848});
  }
  await B.click("#memberBtn");
  await B.waitForSelector('#memberList [data-seat="A"]');
  await B.waitForSelector('#memberList [data-seat="B"]');
  assert.ok(await B.isVisible("#memberPanel"));
  await B.keyboard.press("e");
  assert.ok(await B.isVisible("#memberPanel"));
  await B.keyboard.press("Escape");
  await B.waitForSelector("#memberPanel", {state:"hidden"});
  await A.click("#memberBtn");
  await A.keyboard.press("Space");
  assert.equal((await observe(A)).tick,0);
  assert.ok(await A.isVisible("#memberPanel"));
  await A.keyboard.press("Escape");
  await A.click("#chatBtn");
  await A.locator("#chatInput").pressSequentially("Q E 12");
  assert.equal(await A.inputValue("#chatInput"),"Q E 12");
  assert.equal((await observe(A)).tick,0);
  await A.press("#chatInput","Enter");
  await wait(B, () => document.querySelector("#chatLog").textContent.includes("Q E 12"));
  await A.press("#chatInput","Escape");
  await A.waitForSelector("#chatPanel", { state: "hidden" });
  console.log("成员面板、聊天与战斗按键隔离、窄屏布局通过");
  await B.evaluate(() => { window.oldPlayer = sb.player; });
  const id = a.units.find(u => u.team === "A").id;
  const bad = await B.evaluate(id => sb.player.issue({kind:"stop",ids:[id]}),id);
  assert.equal(bad.ok,false);
  const own = b.units.find(u => u.team === "B");
  const badge = B.locator('.hosted-layer [data-unit="' + own.id + '"] .ms');
  await badge.waitFor({state:"visible"});
  const rect = await badge.boundingBox();
  await B.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await B.waitForSelector("#baUnitDock:not([hidden])");
  assert.ok(await B.isVisible("#baCmdDeck [data-code=Q]"));
  const point = await B.evaluate(() => sb.view.project(3980,3853));
  await B.mouse.click(point.x,point.y,{button:"right"});
  await wait(B, id => sb.player.observe().units.some(u => u.id === id && u.order?.kind === "move"), own.id);
  assert.equal((await observe(B)).tick,0);
  assert.ok((await observe(A)).units.filter(u => u.team === "B").every(u => !u.order));
  if (process.env.ROOM_SCREEN) await B.screenshot({path: process.env.ROOM_SCREEN + "-selected.png"});
  console.log("鼠标选中与右键移动、暂停中回显己方命令通过");
  await A.click("#hostedPlay");
  await wait(B, () => sb.player.observe().tick > 155);
  await A.click("#hostedPlay");
  await wait(B, () => sb.player.observe().paused);
  const paused = await observe(B);
  assert.ok(paused.time > 7);
  assert.notDeepEqual(paused.units.find(u => u.id === own.id)?.pos, own.pos);
  assert.equal(paused.tick, (await observe(A)).tick);
  assert.deepEqual(await plan(B),original);
  console.log("双方视野、指令归属、移动、暂停与规划隔离通过");
  await A.click("#hostedPlay");
  await wait(B, () => !sb.player.observe().paused);
  await B.click("#hostedExit");
  await wait(A, () => sb.player.observe().paused && document.querySelector("#hostedPlay").disabled);
  await wait(B, () => !sb.player && sb.editor.writable && !sb.store.table.battle.state.seat);
  await joinBattle(B,"B");
  assert.equal((await observe(B)).match, a.match);
  assert.equal(await B.evaluate(() => oldPlayer.observe()), undefined);
  assert.equal(await B.evaluate(id => oldPlayer.issue({ kind: "stop", ids: [id] }).ok, own.id), false);
  await A.click("#hostedExit");
  for (const p of [A,B]) {
    await wait(p,()=>!sb.player && sb.editor.writable && !sb.store.table.battle.state &&
      !document.querySelector(".hosted-layer"));
    assert.deepEqual(await plan(p),original);
    assert.ok(await p.isVisible("#hudActions #chatBtn"));
  }
  await joinBattle(A,"A");
  await joinBattle(B,"B");
  await A.click("#hostedExit");
  for (const p of [A,B]) await wait(p,()=>!sb.player && sb.editor.writable && !sb.store.table.battle.state);
  assert.deepEqual(errors,[]);
  console.log("断席暂停、补位续局、退出恢复原部署通过");
}

try {
  const [line] = await once(service.stdout, "data");
  const target = "http://127.0.0.1:" + /端口 (\d+)/.exec(String(line))[1];
  vite = await createServer({ root, logLevel: "silent", cacheDir: join(dir,"vite"),
    server:{ host:"127.0.0.1",port:0,hmr:false,watch:null,proxy:{ "/ws":{ target,ws:true } } } });
  await vite.listen();
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:["--enable-unsafe-swiftshader","--use-angle=swiftshader","--disable-background-timer-throttling","--disable-renderer-backgrounding"]});
  await exercise();
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) {
    const exit = once(service,"exit");
    service.kill();
    await exit;
  }
  await vite?.close();
  rmSync(dir,{recursive:true,force:true});
}
