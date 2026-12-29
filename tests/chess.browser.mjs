// node tests/chess.browser.mjs [Playwright index.mjs]。两份独立浏览器存储，仅连接临时本机房间。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const data = mkdtempSync(join(tmpdir(), "sandbox-chess-"));
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: data },
  stdio: ["ignore", "pipe", "inherit"],
});
const errors = [];
let vite, browser;

const wait = (p, fn, arg) => p.waitForFunction(fn, arg, { polling: 100 });
const ready = p => wait(p, () => window.sb?.view.hf && document.querySelector("#loading").hidden && sb.chess.center());
const synced = p => wait(p, () => sb.store.provider?.synced && sb.store.table?.ready &&
  sb.store.table.activity?.map && sb.store.table.chess.state);
const state = p => p.evaluate(() => sb.store.table.chess.state);
const snapshot = p => p.evaluate(() => JSON.parse(sb.store.exportJSON()));
const center = (p, square) => p.evaluate(s => sb.chess.center(s), square);
const position = (p, game) => wait(p, fen => sb.chess.fen() === fen, game.fen());
const opened = p => p.waitForSelector("#chessTable[open]");
async function client(url) {
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 },
    deviceScaleFactor: 0.4, reducedMotion: "reduce" });
  page.setDefaultTimeout(process.env.TEST_WEBGL === "full" ? 150000 : 45000);
  await page.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { shadows: false, trees: false, buildings: false },
  })));
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await ready(page);
  return page;
}
async function fromHelp(p) {
  if (await p.isHidden("#hintPanel")) await p.click("#hintBtn");
  await p.click("#chessBtn");
  await opened(p);
}
async function back(p) {
  await p.click("#chessBack");
  await p.waitForSelector("#chessTable", { state: "hidden" });
}
// 只读取棋格的屏幕投影。选中、拖动、落子全部走真实指针事件。
async function move(p, from, to, drag = false) {
  const a = await center(p, from), b = await center(p, to);
  if (drag) {
    await p.mouse.move(...a);
    await p.mouse.down();
    await p.mouse.move(...b, { steps: 4 });
    await p.mouse.up();
  } else {
    await p.mouse.click(...a);
    await p.mouse.click(...b);
  }
}

async function exercise() {
  const white = await client(vite.resolvedUrls.local[0] + "#black-coast");
  await white.click('#toolBtns [data-t="unit"]');
  await white.click('#unitList [data-id="57"]');
  await white.mouse.click(590, 420);
  await wait(white, () => sb.editor.planning.observe().marks.length === 1);
  await white.click('#toolBtns [data-t="pan"]');
  const localPlan = await snapshot(white);
  await white.evaluate(async () => {
    const { view } = sb, { W, H } = view.hf;
    const d = Math.max(W, H);
    sb.setMode("3d");
    view.flyTo({ mode: "3d", t: [W, H], o: [0, d * 0.85, d * 0.4] }, true);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const point = await center(white);
  await white.mouse.move(...point);
  await white.waitForSelector("canvas.chess-near");
  const camera = await white.evaluate(() => sb.view.getCam());
  await white.mouse.click(...point);
  await opened(white);
  const local = new Chess();
  await position(white, local);
  await move(white, "e2", "e5", true);
  assert.equal(await white.evaluate(() => sb.chess.fen()), local.fen());
  await move(white, "d2", "d4", true);
  local.move("d4");
  await position(white, local);
  await move(white, "d7", "d5");
  local.move("d5");
  await position(white, local);
  await white.click("#chessUndo");
  local.undo();
  await position(white, local);
  await back(white);
  assert.deepEqual(await snapshot(white), localPlan);
  assert.deepEqual(await white.evaluate(() => sb.view.getCam()), camera);
  const [x, y] = await center(white);
  await white.mouse.move(x, y);
  await white.waitForSelector("canvas.chess-near");
  await white.mouse.down();
  await white.mouse.move(x + 25, y + 10, { steps: 2 });
  await white.mouse.up();
  assert.ok(await white.isHidden("#chessTable"));
  assert.notDeepEqual(await white.evaluate(() => sb.view.getCam()), camera);
  await fromHelp(white);
  await position(white, local);
  await back(white);
  console.log("3D 桌角点击、双边练习、拖动、悔棋、返回镜头和规划通过");

  await white.click("#roomBtn");
  await white.click("#roomLocal summary");
  await white.click("#roomCreate");
  await synced(white);
  const link = await white.inputValue("#roomLink");
  const black = await client(link);
  await synced(black);
  const plan = await snapshot(white);
  assert.equal(plan.marks.length, 1);
  const both = [white, black];
  const game = new Chess();
  const check = () => Promise.all(both.map(p => position(p, game)));
  await fromHelp(white);
  await white.click("#chessWhite");
  await wait(white, () => sb.store.table.chess.state.you === "w");
  await wait(black, () => sb.store.table.chess.state.white);
  await fromHelp(black);
  await check();
  assert.ok(await white.isHidden("#chessUndo"));
  await move(black, "e2", "e4");
  await black.click("#chessBlack");
  await wait(black, () => sb.store.table.chess.state.you === "b");
  await wait(white, () => sb.store.table.chess.state.black);
  assert.deepEqual((await state(black)).moves, []);
  for (const p of both) {
    await wait(p, whiteBelow => (sb.chess.center("e2")[1] > sb.chess.center("e7")[1]) === whiteBelow, p === white);
  }
  await move(black, "e7", "e5", true);
  await move(white, "e2", "e5", true);
  await check();
  await move(white, "e2", "e4");
  game.move("e4");
  await check();
  await move(black, "e7", "e5", true);
  game.move("e5");
  await check();
  assert.deepEqual((await state(white)).moves, ["e2e4", "e7e5"]);
  console.log("两端入座、朝向、旁观限制、回合限制、非法落点和双向同步通过");

  await back(black);
  assert.equal((await state(black)).you, "b");
  await move(white, "g1", "f3");
  game.move("Nf3");
  await wait(black, () => sb.store.table.chess.state.moves.length === 3);
  await fromHelp(black);
  await check();
  await black.click("#chessLeave");
  await wait(white, () => !sb.store.table.chess.state.black);
  await black.reload({ waitUntil: "domcontentloaded" });
  await ready(black);
  await synced(black);
  await fromHelp(black);
  await check();
  assert.equal((await state(black)).you, undefined);
  await black.click("#chessBlack");
  await wait(black, () => sb.store.table.chess.state.you === "b");
  await wait(white, () => sb.store.table.chess.state.black);
  await wait(black, () => sb.chess.center("e2")[1] < sb.chess.center("e7")[1]);
  await move(black, "b8", "c6");
  game.move("Nc6");
  await check();
  await white.click("#chessRestart");
  await wait(black, () => sb.store.table.chess.state.restart === "w");
  await check();
  await black.click("#chessRestart");
  game.reset();
  await check();
  for (const p of both) await back(p);
  assert.deepEqual(await snapshot(white), plan);
  assert.deepEqual((await snapshot(black)).marks, plan.marks);
  if (await white.isHidden("#roomPanel")) await white.click("#roomBtn");
  white.once("dialog", dialog => dialog.accept());
  await white.click("#roomLeave");
  await wait(white, () => !sb.store.room);
  await fromHelp(white);
  await position(white, local);
  await back(white);
  assert.deepEqual(await snapshot(white), localPlan);
  assert.deepEqual(errors, []);
  console.log("回沙盘接收新着、刷新续局、双方同意重开、离房恢复本机与原规划通过");
}

try {
  const [line] = await once(service.stdout, "data");
  const target = "http://127.0.0.1:" + /端口 (\d+)/.exec(String(line))[1];
  vite = await createServer({ root, logLevel: "silent", cacheDir: join(data, "vite"),
    // 仅降低沙盘地表的细分精度，棋盘、棋子、指针拾取与 WebGL 渲染照常运行。
    plugins: process.env.TEST_WEBGL === "full" ? [] : [{
      name: "test-small-surface",
      transform(code, id) {
        if (id.endsWith("/src/view.ts")) return code.replace("const MAX_SEGMENTS = 1024", "const MAX_SEGMENTS = 128");
      },
    }],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, proxy: { "/ws": { target, ws: true } } } });
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  await exercise();
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) {
    const exit = once(service, "exit");
    service.kill();
    await exit;
  }
  await vite?.close();
  rmSync(data, { recursive: true, force: true });
}
