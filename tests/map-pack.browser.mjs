// node tests/map-pack.browser.mjs [Playwright index.mjs]。只访问本机同步服务，房间和浏览器均临时创建。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { verifyMapPack } from "../server/map-pack.mjs";

const { chromium } = await import(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const file = join(root, "tests/fixtures/flat.synthetic.bamap");
const clip = join(root, "tests/fixtures/black-coast.synthetic.replay.zip");
const { slug, id } = await verifyMapPack(readFileSync(file));
const data = mkdtempSync(join(tmpdir(), "sandbox-pack-"));
const errors = [], transfers = [];
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: data },
  stdio: ["ignore", "pipe", "inherit"],
});
let vite, browser;

const wait = (page, goal, arg) => page.waitForFunction(goal, arg, { polling: 100, timeout: 120000 });
const synced = p => wait(p, () => sb.store.provider?.synced && sb.store.lectureReady && sb.store.table?.ready && sb.store.table.activity?.map);
const active = (p, slug) => wait(p, slug => sb.view.hf?.data.info.slug === slug &&
  document.getElementById("mapSel").value === slug && document.getElementById("loading").hidden, slug);
const ready = async p => {
  await wait(p, () => !!window.sb?.view.renderer);
  if (!process.env.TEST_WEBGL) await p.evaluate(() => { sb.view.renderer.render = () => {}; });
  await wait(p, () => sb.view.hf && document.getElementById("loading").hidden);
};
async function client() {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 0.4 });
  await page.addInitScript(() => localStorage.getItem("ba-sandbox:prefs") || localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { shadows: false, trees: false, buildings: true },
  })));
  page.setDefaultTimeout(120000);
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { console.error(d.message()); errors.push(d.message()); await d.dismiss(); });
  page.on("request", r => {
    const path = new URL(r.url()).pathname;
    if (path.includes("/maps/pack-")) errors.push(path);
    if (path.startsWith("/ws/maps/")) transfers.push(r.method());
  });
  return page;
}
const reload = async p => { await p.reload({ waitUntil: "domcontentloaded" }); await ready(p); };
const choose = (p, name) => p.selectOption("#mapSel", name);
const selectPack = async p => {
  await choose(p, slug);
  await p.click("#mapPackConfirm");
  await active(p, slug);
};
const snapshot = p => p.evaluate(() => JSON.parse(sb.store.exportJSON()));
async function exercise() {
  const p = await client();
  await p.goto(vite.resolvedUrls.local[0] + "#black-coast", { waitUntil: "domcontentloaded" });
  await ready(p);
  const original = await snapshot(p);
  const pick = p.waitForEvent("filechooser");
  await choose(p, "@import");
  await (await pick).setFiles(file);
  await active(p, slug);
  assert.equal(await p.evaluate(() => sb.view.hf.data.navigation instanceof Blob && !sb.view.hf.data.navigationUrl), true);
  await p.click('#toolBtns [data-t="unit"]');
  await p.click('#unitList [data-id="57"]');
  await p.mouse.click(590, 420);
  await wait(p, () => sb.editor.planning.observe().marks.length === 1);
  const mark = (await snapshot(p)).marks[0];
  assert.equal(mark.map, slug);
  assert.ok(await p.evaluate(id => sb.editor.planning.query({ type: "observer", id }).eye > 0, mark.id));
  await p.click('#toolBtns [data-t="route"]');
  await p.mouse.click(580, 380);
  await p.mouse.click(750, 440);
  await p.waitForSelector("#routeSave:enabled");
  await p.keyboard.press("Enter");
  await wait(p, () => sb.editor.planning.observe().marks.some(m => m.route));
  const plan = await snapshot(p);
  assert.equal(plan.envId, original.envId);
  assert.equal(plan.mapRevisions[slug], slug.slice(5));
  console.log("本地导入、摆放、通视、路线、方案修订通过");
  const invalid = readFileSync(file);
  invalid[invalid.length - 1] ^= 1;
  await p.setInputFiles("#mapPackFile", { name: "broken.bamap", mimeType: "application/octet-stream", buffer: invalid });
  await wait(p, () => document.querySelector("#mapPackStatus").textContent.includes("失败"));
  assert.deepEqual(await snapshot(p), plan);
  await active(p, slug);
  await p.click("#combatEntry");
  await p.waitForSelector("#battle-play");
  await p.click("#battle-play [data-key=step]");
  await p.click("#battle-exit");
  await p.waitForSelector("#battle-play", { state: "detached" });
  assert.deepEqual(await snapshot(p), plan);
  await reload(p);
  await active(p, slug);
  assert.deepEqual(await snapshot(p), plan);
  await choose(p, "black-coast");
  await active(p, "black-coast");
  assert.equal(await p.evaluate(() => sb.editor.planning.observe().marks.length), 0);
  const saved = await p.evaluate(id => sb.store.plans.read(id), plan.documentId);
  assert.equal(saved.mapRevisions[slug], slug.slice(5));
  const old = { ...plan, envId: "previous", marks: [...plan.marks, { ...mark, id: "bad", pts: [] }] };
  const migrate = () => p.setInputFiles("#importFile", { name: "previous.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(old)) });
  await migrate();
  await p.waitForSelector("#planMigration .pm-save:enabled");
  assert.match(await p.locator("#planMigration .pm-list").textContent(), /平地测试/);
  await p.click("#planMigration .pm-cancel");
  await active(p, "black-coast");
  await p.evaluate(bytes => {
    const files = new DataTransfer();
    files.items.add(new File([new Uint8Array(bytes)], "drop.BAMAP"));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: files }));
  }, Array.from(readFileSync(file)));
  await active(p, slug);
  assert.equal(await p.locator('#mapSel option[value="' + slug + '"]').count(), 1);
  await choose(p, "@manage");
  await p.click("#mapPackRows button");
  await active(p, "ignalina-powerplant");
  await p.waitForSelector("#mapPackDialog", { state: "hidden" });
  await reload(p);
  assert.equal(await p.locator('#mapSel option[value="' + slug + '"]').count(), 0);
  await migrate();
  await p.waitForSelector("#planMigration .pm-save:disabled");
  assert.match(await p.locator("#planMigration .pm-list").textContent(), /本机导入同一份地图包/);
  await p.click("#planMigration .pm-cancel");
  assert.deepEqual(await snapshot(p), plan);
  await p.setInputFiles("#mapPackFile", file);
  await active(p, slug);
  assert.deepEqual(await snapshot(p), plan);
  console.log("错误回滚、战斗、刷新、切换、拖放去重、移除重装保留方案通过");
  await migrate();
  await p.click("#planMigration .pm-save:enabled");
  await p.waitForSelector("#planImportResult");
  assert.match(await p.locator("#planImportResult").textContent(), /新增 2 · 覆盖 0 · 跳过 1/);
  const copy = await snapshot(p);
  assert.notEqual(copy.documentId, plan.documentId);
  assert.equal(copy.source.envId, old.envId);
  assert.deepEqual(copy.marks, plan.marks);
  assert.equal(copy.mapRevisions[slug], slug.slice(5));
  assert.deepEqual(transfers, []);
  console.log("非当前地图迁移、缺包保护、重装后跨版本复制与跳过计数通过");

  assert.ok(await p.evaluate(() => document.getElementById("roomCarryRow").hidden && !document.getElementById("roomPackHint").hidden));
  // 旧的带标注勾选值仍为 true，也不能把本机地图标注偷偷带入房间。
  const key = await p.evaluate(async () => { await sb.room.create(true); return sb.store.room.key; });
  await synced(p);
  const initial = await p.evaluate(() => sb.store.table.activity.map);
  assert.notEqual(initial, slug);
  await active(p, initial);
  assert.deepEqual((await snapshot(p)).marks, []);
  assert.ok(await p.evaluate(() => !document.getElementById("roomCarryRow").hidden));
  await p.setInputFiles("#mapPackFile", file);
  await wait(p, () => document.querySelector("#mapPackStatus").textContent.includes("保存到本机"));
  await choose(p, slug);
  await p.click("#mapPackClose");
  assert.deepEqual(transfers, []);
  const guest = await client();
  await guest.goto(vite.resolvedUrls.local[0] + "#" + initial + ";room=" + key, { waitUntil: "domcontentloaded" });
  await ready(guest);
  await synced(guest);
  await active(guest, initial);
  await guest.route("**/ws/maps/**", route => route.fulfill({ status: 404, body: "unavailable" }), { times: 1 });
  await selectPack(p);
  await wait(guest, () => !document.getElementById("memberRetry").hidden);
  assert.equal(await guest.evaluate(() => sb.editor.writable), false);
  await active(guest, initial);
  await guest.click("#memberBtn");
  await guest.click("#memberRetry");
  await active(guest, slug);
  await guest.click("#memberBtn");
  assert.equal(await guest.evaluate(() => sb.editor.writable), true);
  assert.equal(await guest.evaluate(() => sb.view.hf.data.pack.id), id);
  const count = transfers.length;
  await guest.evaluate(() => sb.store.provider.disconnect());
  await guest.evaluate(() => sb.store.provider.connect());
  await synced(guest);
  await active(guest, slug);
  await reload(guest);
  await synced(guest);
  await active(guest, slug);
  assert.equal(transfers.length, count);
  console.log("房间显式共享、下载失败冻结、重试、重连、缓存命中通过");
  await p.setInputFiles("#replayFile", clip);
  for (const page of [p, guest]) await wait(page, () => !!sb.store.shared && !sb.replay.pending);
  await p.evaluate(() => sb.replay.endRoomReplay());
  for (const page of [p, guest]) {
    await wait(page, () => !sb.store.shared && !sb.replay.active);
    await active(page, slug);
  }
  await guest.evaluate(slug => new Promise((resolve, reject) => {
    const req = indexedDB.open("ba-sandbox:map-packs");
    req.onsuccess = () => {
      const tx = req.result.transaction("files", "readwrite");
      tx.objectStore("files").put(new Blob(["corrupt"]), slug);
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onabort = reject;
    };
  }), slug);
  await reload(guest);
  await synced(guest);
  await active(guest, slug);
  assert.equal(transfers.length, count + 1);
  assert.equal(await guest.evaluate(() => sb.view.hf.data.pack.id), id);
  assert.deepEqual(errors, []);
  console.log("复盘退出回原图、缓存损坏自动重验和重取通过");
}
try {
  const [line] = await once(service.stdout, "data");
  const target = "http://127.0.0.1:" + /端口 (\d+)/.exec(String(line))[1];
  vite = await createServer({ root, logLevel: "silent", cacheDir: join(data, "vite"),
    // 仅低精度软件绘制模式缩小地表网格，视野和同步仍用原始地图数据。
    plugins: process.env.TEST_WEBGL === "lite" ? [{
      name: "test-small-surface",
      transform(code, id) {
        if (id.endsWith("/src/view.ts")) return code.replace("const MAX_SEGMENTS = 1024", "const MAX_SEGMENTS = 128");
      },
    }] : [],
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
