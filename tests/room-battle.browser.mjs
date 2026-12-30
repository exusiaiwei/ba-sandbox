// 三名同名队友，验证房间界面与操控权、旁观、重连联动。实战操控另见 combat/room-match.browser.mjs。
// node tests/room-battle.browser.mjs [Playwright 的 index.mjs 绝对路径]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sandbox-room-battle-"));
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: dir },
  stdio: ["ignore", "pipe", "inherit"],
});
const errors = [];
let vite, browser;

async function client() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { console.error(d.message()); errors.push(d.message()); await d.dismiss(); });
  await page.addInitScript(() => {
    // 此处只验房间控件，无需把三套地形同时送入软件光栅器。
    for (const key of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"])
      WebGL2RenderingContext.prototype[key] = () => {};
    localStorage.setItem("ba-sandbox:prefs", JSON.stringify({ peer: { name: "同名", color: "#739acb" } }));
  });
  await page.goto(vite.resolvedUrls.local[0] + "#baltiisk-peninsula/3d", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!window.sb?.view.renderer);
  await page.evaluate(() => { sb.view.renderer.render = () => {}; });
  await page.waitForFunction(() => sb.view.hf && document.querySelector("#loading").hidden);
  return page;
}

const synced = p => p.waitForFunction(() => sb.store.roomProvider?.synced &&
  sb.store.table?.battle.supported && sb.store.table.activity?.map);
const waitStage = (p, stage) => p.waitForFunction(text => document.querySelector("#roomContext").textContent === text, stage);
const start = p => p.evaluate(() => sb.store.table.battle.start(sb.room.name, sb.store.table.activity.map));
const choose = (p, role) => p.evaluate(role => sb.store.table.battle.setControl(role), role);

async function check(p, seat, sides = ["A", "B", "watch"]) {
  await waitStage(p, "推演中");
  await p.waitForFunction(() => document.querySelector("#memberCount").textContent === "推演中 · 3 人");
  assert.equal(await p.isDisabled("#lectureToggle"), true);
  assert.equal(await p.locator("#memberPanel footer").evaluate(el => el.hidden), true);
  assert.equal(await p.locator("#roomMembers button").count(), 0);
  for (const selector of ["#memberList .member-row", "#roomMembers li"]) {
    await p.waitForFunction(({ selector, sides }) =>
      Array.from(document.querySelectorAll(selector), el => el.querySelector("[data-seat]")?.dataset.seat).sort().join() === sides.join(),
      { selector, sides });
    const rows = await p.locator(selector).evaluateAll(els => els.map(el => ({
      role: el.querySelector("[data-seat]")?.dataset.seat, self: el.textContent.includes("我"),
      host: el.textContent.includes("托管"), name: el.textContent.includes("同名"),
    })));
    assert.deepEqual(rows.map(row => row.role).sort(), sides);
    assert.ok(rows.every(row => row.name));
    assert.deepEqual(rows.filter(row => row.self).map(row => row.role), [seat]);
    assert.equal(rows.filter(row => row.host).length, 1);
  }
}

async function exercise() {
  const [a, b, c] = await Promise.all([client(), client(), client()]);
  await a.evaluate(() => sb.room.createPublic("同名测试", false));
  await synced(a);
  await b.click("#roomBtn");
  await b.click("#roomLobbyList [data-join-id]");
  await synced(b);
  await b.waitForFunction(() => document.querySelector("#roomMembers button"));
  if (await b.isHidden("#roomPanel")) await b.click("#roomBtn");
  await b.click("#roomMembers button");
  assert.notEqual(await b.evaluate(() => sb.room.following), null);
  await start(a);
  await waitStage(b, "推演中");
  assert.equal(await b.evaluate(() => sb.room.following), null);
  assert.equal(await b.locator("#roomMembers button").count(), 0);
  assert.equal(await a.evaluate(() => sb.store.table.battle.state.control), "all");
  assert.equal(await b.evaluate(() => sb.store.table.battle.state.control), "watch");
  console.log("发起即同步全房，停止跟随，讲解与推演互斥");
  await c.click("#roomBtn");
  await c.locator("#roomLobbyList").getByText(/推演中/).waitFor();
  const key = await a.evaluate(() => sb.store.room.key);
  assert.ok(!(await c.innerHTML("#roomLobbyList")).includes(key));
  await Promise.all([choose(a, "A"), choose(b, "B")]);
  await c.click("#roomLobbyList [data-join-id]");
  await synced(c);
  await Promise.all([check(a, "A"), check(b, "B"), check(c, "watch")]);
  assert.match(await c.getAttribute("#replayBtn", "title"), /结束当前推演/);
  await c.waitForFunction(() => document.querySelectorAll("#memberDots .ready").length === 3);
  await c.click("#memberBtn");
  assert.ok(await c.isVisible("#memberPanel"));
  assert.match(await c.textContent("#memberScene"), /推演中/);
  await c.click("#memberBtn");
  await c.click("#chatBtn");
  await c.fill("#chatInput", "刚进房，可以看到推演");
  await c.click("#chatSend");
  await a.waitForFunction(() => document.querySelector("#chatLog").textContent.includes("刚进房，可以看到推演"));
  await c.click("#chatClose");
  console.log("大厅、第三人中途加入、同名成员身份和全房聊天通过");
  await choose(c, "B");
  await check(a, "A", ["A", "B", "B"]);
  await b.evaluate(() => sb.store.roomProvider.disconnect());
  await a.waitForFunction(() => document.querySelector("#memberCount").textContent === "推演中 · 2 人");
  await waitStage(c, "推演中");
  await b.evaluate(() => sb.store.roomProvider.connect());
  await synced(b);
  await Promise.all([check(a, "A"), check(c, "B"), check(b, "watch")]);
  await a.evaluate(() => sb.store.roomProvider.disconnect());
  for (const p of [b, c]) {
    await waitStage(p, "一起规划");
    assert.equal(await p.locator("#memberList [data-seat]").count(), 0);
    assert.ok(await p.isEnabled("#lectureToggle"));
    assert.equal(await p.locator("#memberPanel footer").evaluate(el => el.hidden), false);
  }
  await c.evaluate(() => sb.room.leave());
  assert.equal(await c.evaluate(async () => {
    const key = await sb.room.create(false);
    return !!key && key === sb.store.room.key;
  }), true);
  assert.deepEqual(errors, []);
  console.log("多人同侧、断线重入自动旁观、托管离开后恢复规划通过");
}

try {
  const [line] = await once(service.stdout, "data");
  const target = "http://127.0.0.1:" + /端口 (\d+)/.exec(String(line))[1];
  vite = await createServer({ root, logLevel: "silent", cacheDir: join(dir, "vite"),
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, proxy: { "/ws": { target, ws: true } } } });
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-background-timer-throttling", "--disable-renderer-backgrounding"] });
  await exercise();
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) {
    const exit = once(service, "exit");
    service.kill();
    await exit;
  }
  await vite?.close();
  rmSync(dir, { recursive: true, force: true });
}
