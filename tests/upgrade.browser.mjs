// 从仓库根目录运行 node tests/upgrade.browser.mjs [Playwright 的 index.mjs 绝对路径]
// 需要 git、tar、已安装的前端依赖及 Chromium。两版均用临时目录内的生产构建。
// 一套浏览器存储、同一个回环地址，切换静态目录模拟升级与回退，不启动同步服务。
import assert from "node:assert/strict";
import { withChess } from "./upgrade-dependencies.mjs";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";

const { chromium } = await import(process.argv[2] || "playwright");
const root = process.cwd();
const base = "a76279c17c342aa8213a9cce1727d2fb9858e503";
const tmp = mkdtempSync(join(tmpdir(), "sandbox-upgrade-"));
const old = join(tmp, "old"), current = join(tmp, "current");
const files = ["src", "public", "index.html", "package.json", "tsconfig.json", "vite.config.ts"];
const errors = [], requests = [], dialogs = [];
let browser, origin, serving = old;

function build() {
  mkdirSync(old);
  mkdirSync(current);
  const archive = join(tmp, "old.tar");
  // 两版共用依赖。保留项目版本号差异，只允许新版新增固定版本的棋局库。
  const previous = JSON.parse(execFileSync("git", ["show", base + ":package-lock.json"]));
  const next = JSON.parse(readFileSync("package-lock.json"));
  previous.version = next.version;
  previous.packages[""].version = next.packages[""].version;
  assert.deepEqual(withChess(previous), next);
  execFileSync("git", ["archive", "-o", archive, base, "--", ...files], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", old]);
  for (const file of [...files, "combat", "server/map-pack.mjs"]) cpSync(join(root, file), join(current, file), { recursive: true });
  cpSync(join(root, "node_modules"), join(tmp, "node_modules"), { recursive: true, verbatimSymlinks: true });
  for (const cwd of [old, current]) {
    execFileSync(process.execPath, [join(tmp, "node_modules/vite/bin/vite.js"), "build", "--logLevel", "warn"],
      { cwd, stdio: "inherit" });
  }
}

const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".json": "application/json" };
const server = createServer((req, res) => {
  const path = new URL(req.url, origin).pathname;
  res.setHeader("Cache-Control", "no-store");
  if (path.startsWith("/ws/")) {
    requests.push([req.method, path]);
    return res.writeHead(404).end();
  }
  const dist = join(serving, "dist");
  const file = resolve(dist, path === "/" ? "index.html" : "." + path);
  if (!file.startsWith(dist + sep) || !existsSync(file)) return res.writeHead(404).end();
  res.setHeader("Content-Type", mime[extname(file)] || "application/octet-stream");
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
});
server.on("upgrade", (req, socket) => { errors.push("意外的 WebSocket " + req.url); socket.destroy(); });

async function open(context, room = "") {
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on("pageerror", e => { errors.push(e.message); console.error(e); });
  page.on("dialog", async d => {
    if (room && d.type() === "alert" && d.message().includes("未加入房间，当前方案已保留")) {
      dialogs.push(d.message());
      return d.dismiss();
    }
    if (d.type() === "confirm" && (d.message().includes("待确认条目") || d.message().startsWith("合并导入"))) {
      dialogs.push(d.message());
      return d.accept();
    }
    errors.push(d.message());
    console.error(d.message());
    await d.dismiss();
  });
  await page.addInitScript(skip => {
    if (!localStorage.getItem("ba-sandbox:prefs")) localStorage.setItem("ba-sandbox:prefs",
      JSON.stringify({ layers: { trees: false, shadows: false, buildings: false } }));
    // 软件渲染环境默认跳过 GPU 绘制，保留真实地形、相机、拾取、标注和存储流程。
    if (skip) for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
      WebGL2RenderingContext.prototype[name] = () => {};
    }
  }, !process.env.TEST_WEBGL);
  await page.goto(origin + "/#black-coast" + room, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#mapSel").value === "black-coast" &&
    document.querySelector("#loading").hidden);
  assert.equal(await page.locator("#planSelect").count(), Number(serving === current));
  return page;
}

async function download(page) {
  await page.click("#planBtn");
  const event = page.waitForEvent("download");
  await page.click("#exportBtn");
  const file = await event;
  assert.match(file.suggestedFilename(), /\.json$/);
  const buffer = readFileSync(await file.path());
  return { data: JSON.parse(buffer), file: { name: file.suggestedFilename(), mimeType: "application/json", buffer } };
}

async function place(page, tool, x, y) {
  await page.click('#toolBtns [data-t="' + tool + '"]');
  if (tool === "unit") await page.click('#unitList [data-id="57"]');
  await page.mouse.click(x, y);
  if (tool === "unit") await page.selectOption('#unitCard [data-mod="814"]', "3346");
}

// 逐字节比较旧库及已发布副本。只读 updates，不连接会自动追加状态的 y-indexeddb。
const updates = (page, name = "ba-sandbox:local-default") => page.evaluate(async name => {
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const open = indexedDB.open(name);
  open.onupgradeneeded = () => open.transaction.abort();
  const db = await request(open);
  try {
    const rows = await request(db.transaction("updates").objectStore("updates").getAll());
    return rows.map(row => Array.from(new Uint8Array(row)));
  } finally { db.close(); }
}, name);

async function chooseFile(page, button, file) {
  const event = page.waitForEvent("filechooser");
  await page.click(button);
  await (await event).setFiles(file);
}

async function migrate(page, useFile = false) {
  await page.waitForSelector("#planMigration");
  assert.equal(await page.isDisabled(".pm-save"), true);
  await page.check(".pm-coords input");
  assert.match(await page.innerText(".pm-unresolved"), /请载入旧版单位数据/);
  if (useFile) {
    await chooseFile(page, ".pm-file", join(old, "public/units.json"));
    await page.waitForSelector(".pm-source span:text('已载入旧版数据')");
  } else await page.click(".pm-site");
  await page.check('.pm-options [value="preserve"]');
  assert.match(await page.innerText(".pm-unresolved"), /建筑/);
  assert.match(await page.innerText("#planMigration footer"), /复制 2 条/);
  const previous = await page.inputValue("#planSelect");
  await page.click(".pm-save");
  await switched(page, previous);
}

const switched = (page, previous) => page.waitForFunction(previous => {
  const select = document.getElementById("planSelect");
  return select.value && select.value !== previous && select.value !== "legacy";
}, previous);

try {
  build();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const viewport = { width: 1320, height: 880 };
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 0.5 });
  const v1 = await open(ctx);
  // 旧版黑海岸默认全图视野。中心为空地，左上方是 37 号机库。
  await place(v1, "unit", 660, 440);
  await place(v1, "smoke", 760, 420);
  await place(v1, "demolish", 628, 420);
  const initial = await download(v1);
  assert.equal(initial.data.version, 1);
  const [unit, smoke, rubble] = initial.data.marks;
  assert.equal(unit.unitId, 57);
  assert.deepEqual(unit.mods, { 814: 3346 });
  assert.equal(smoke.type, "smoke");
  assert.equal(rubble.bldIdx, 37);
  const original = await updates(v1);
  assert.ok(original.length);
  console.log("主线已导出改装 57 号步兵、烟幕和机库废墟");

  // 同一份旧存档的两个升级路径。直接启动时自动恢复，房间链接不改变本地编辑目标。
  const direct = await browser.newContext({ viewport, deviceScaleFactor: 0.5 });
  const seed = await direct.newPage();
  await seed.goto(origin + "/maps/index.json");
  await seed.evaluate(rows => new Promise((resolve, reject) => {
    const req = indexedDB.open("ba-sandbox:local-default");
    req.onupgradeneeded = () => {
      const updates = req.result.createObjectStore("updates", { autoIncrement: true });
      req.result.createObjectStore("custom");
      for (const row of rows) updates.add(new Uint8Array(row));
    };
    req.onsuccess = () => { req.result.close(); resolve(); };
    req.onerror = () => reject(req.error);
  }), original);
  await seed.close();
  serving = current;
  const first = await open(direct);
  const recovered = (await download(first)).data;
  assert.equal(await first.locator("#planMigration").count(), 0);
  assert.equal(await first.locator("#planSelect option:checked").textContent(), "旧方案副本");
  assert.deepEqual(recovered.marks, initial.data.marks);
  assert.equal(recovered.source.envId, null);
  assert.deepEqual(await updates(first), original);
  await first.close();
  const second = await open(direct);
  assert.deepEqual((await download(second)).data, recovered);
  assert.equal(await second.locator("#planSelect option").count(), 2);
  assert.ok(await second.isHidden("#legacyNotice"));
  await direct.close();
  console.log("首次启动自动恢复改装、烟幕和核对过的废墟，刷新无重复副本");

  // 首次升级走已经失效的邀请，回到本机后仍应主动提示旧档。
  let v2 = await open(ctx, ";room=" + "a".repeat(32));
  assert.equal(dialogs.length, 1);
  assert.match(dialogs.shift(), /未加入房间，当前方案已保留/);
  assert.equal(requests.length, 1);
  assert.match(requests.shift()[1], /^\/ws\/v2\/[a-f0-9]{32}$/);
  await v2.waitForSelector("#legacyNotice .primary");
  assert.equal(await v2.locator("#planMigration").count(), 0);
  assert.equal(new URL(v2.url()).hash, "#black-coast");
  await v2.click("#legacyNotice .icon");
  const empty = (await download(v2)).data;
  assert.equal(empty.version, 2);
  assert.deepEqual(empty.marks, []);
  assert.deepEqual(await updates(v2), original);
  await place(v2, "supply", 620, 510);
  const edited = (await download(v2)).data;
  assert.equal(edited.marks.length, 1);
  await v2.close();
  v2 = await open(ctx);
  await v2.waitForSelector("#legacyNotice .primary");
  assert.deepEqual((await download(v2)).data, edited);
  const activeKey = "ba-sandbox:plan:v2:" + edited.documentId;
  const previous = await updates(v2, activeKey);
  await v2.click("#legacyNotice .primary");
  await switched(v2, edited.documentId);
  assert.deepEqual(await updates(v2, activeKey), previous);
  const copy = (await download(v2)).data;
  assert.notEqual(copy.documentId, empty.documentId);
  assert.equal(copy.source.documentId, "local-default");
  assert.equal(copy.source.envId, null);
  assert.ok(copy.envId && copy.unitsRevision && copy.mapRevisions["black-coast"]);
  assert.equal(copy.source.unitsRevision, undefined);
  assert.deepEqual(copy.marks, [unit, smoke, rubble]);
  assert.equal(copy.unresolved, undefined);
  assert.deepEqual(await updates(v2), original);
  console.log("关闭提示后继续编辑并重开，一键恢复不覆盖新版方案，旧库内容逐字节不变");

  // 已加载的旧标签仍可写自己的原件。回退后由另一次启动验证落盘，期间保留新版标签。
  const key = "ba-sandbox:plan:v2:" + copy.documentId;
  const committed = await updates(v2, key);
  await place(v1, "supply", 620, 510);
  const late = (await download(v1)).data;
  assert.deepEqual(late.marks.slice(0, 3), initial.data.marks);
  assert.equal(late.marks[3].type, "supply");
  assert.deepEqual(await updates(v1, key), committed);
  assert.deepEqual((await download(v2)).data, copy);
  await v1.close();
  serving = old;
  const rollback = await open(ctx);
  const restored = (await download(rollback)).data;
  assert.equal(restored.version, 1);
  assert.deepEqual(restored.marks, late.marks);
  await place(rollback, "smoke", 680, 510);
  const rolled = (await download(rollback)).data;
  assert.equal(rolled.marks.length, 5);
  assert.deepEqual(await updates(rollback, key), committed);
  const legacyRows = await updates(rollback);
  await place(v2, "supply", 740, 520);
  const changed = await download(v2);
  assert.equal(changed.data.documentId, copy.documentId);
  assert.equal(changed.data.marks.length, 4);
  assert.equal(changed.data.marks[3].type, "supply");
  assert.notEqual(changed.data.marks[3].id, late.marks[3].id);
  assert.deepEqual(await updates(v2), legacyRows);
  await rollback.close();
  await v2.close();
  console.log("旧标签与回退版本继续写原件，新标签继续写副本，未写入对方的库");

  serving = current;
  const again = await open(ctx);
  assert.deepEqual((await download(again)).data, changed.data);
  assert.equal(await again.locator("#planSelect option").count(), 3);
  await again.click("#planBtn");
  await again.selectOption("#planSelect", "legacy");
  const event = again.waitForEvent("download");
  await again.click("#downloadPlan");
  const reread = JSON.parse(readFileSync(await (await event).path()));
  assert.equal(reread.envId, null);
  assert.deepEqual(reread.marks, rolled.marks);
  assert.deepEqual(await updates(again), legacyRows);
  const databases = page => page.evaluate(async () => (await indexedDB.databases()).map(d => d.name).sort());
  const before = await databases(again);
  await again.close();
  const rejected = await open(ctx, ";room=" + "a".repeat(32));
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0], /未加入房间，当前方案已保留/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], "POST");
  assert.match(requests[0][1], /^\/ws\/v2\/[a-f0-9]{32}$/);
  assert.equal(new URL(rejected.url()).hash, "#black-coast");
  assert.deepEqual(await databases(rejected), before);
  assert.deepEqual((await download(rejected)).data, changed.data);
  await ctx.close();
  console.log("再次升级恢复原副本和旧档，房间协商 404 不创建缓存或连接，保留当前方案");

  const clean = await browser.newContext({ viewport, deviceScaleFactor: 0.5 });
  const fresh = await open(clean);
  await fresh.click("#planBtn");
  await chooseFile(fresh, "#importBtn", initial.file);
  await migrate(fresh, true);
  const retained = await download(fresh);
  const imported = retained.data;
  // 外部文件没有可靠来源，继续手动迁移并核对建筑。
  assert.deepEqual(imported.marks, [unit, smoke]);
  assert.deepEqual(imported.unresolved.map(u => u.mark), [rubble]);
  assert.equal(imported.source.unitsRevision, copy.unitsRevision);
  assert.match(await fresh.textContent("#planPending"), /黑海岸.*建筑/);
  await fresh.click("#planBtn");
  await chooseFile(fresh, "#importBtn", retained.file);
  await switched(fresh, imported.documentId);
  assert.equal(dialogs.length, 2);
  assert.match(dialogs[1], /待确认条目/);
  const readBack = (await download(fresh)).data;
  assert.notEqual(readBack.documentId, imported.documentId);
  for (const field of ["envId", "mapRevisions", "unitsRevision", "marks", "unresolved", "source"]) {
    assert.deepEqual(readBack[field], retained.data[field], field);
  }
  await fresh.close();
  assert.deepEqual((await download(await open(clean))).data, readBack);
  assert.deepEqual(errors, []);
  console.log("空白浏览器存储重新导入两版真实下载文件，核对改装、来源、待确认项及重启恢复通过");

  const countContext = await browser.newContext({ viewport, deviceScaleFactor: 0.5 });
  const counts = await open(countContext);
  const blank = (await download(counts)).data;
  const mixed = [smoke, { ...smoke, id: "missing", pts: undefined }];
  const send = async data => {
    await counts.click("#planBtn");
    await chooseFile(counts, "#importBtn", {
      name: "mixed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
    });
  };
  const reported = text => counts.locator("#planImportResult").filter({ hasText: text }).waitFor();
  for (const summary of ["新增 1 · 覆盖 0 · 跳过 1", "新增 0 · 覆盖 1 · 跳过 1"]) {
    await send({ ...blank, marks: mixed });
    await reported(summary);
    assert.match(dialogs.at(-1), /跳过 1/);
    assert.deepEqual((await download(counts)).data.marks, [smoke]);
  }
  assert.match(dialogs.at(-1), /覆盖已有标注/);
  await send({ ...blank, marks: [mixed[1]] });
  await reported("新增 0 · 覆盖 0 · 跳过 1");
  assert.deepEqual((await download(counts)).data.marks, [smoke]);
  await send(mixed);
  await counts.check(".pm-coords input");
  assert.match(await counts.textContent(".pm-note"), /跳过 1/);
  await counts.click(".pm-save");
  await reported("已另存副本 · 新增 1 · 覆盖 0 · 跳过 1");
  const migrated = (await download(counts)).data;
  assert.notEqual(migrated.documentId, blank.documentId);
  assert.deepEqual(migrated.marks, [smoke]);
  await countContext.close();
  assert.deepEqual(errors, []);
  console.log("重复导入、全部跳过、旧数组迁移到副本的标注数与提示一致");
} finally {
  await browser?.close();
  server.close();
  rmSync(tmp, { recursive: true, force: true });
}
