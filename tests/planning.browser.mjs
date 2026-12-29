// node --experimental-strip-types tests/planning.browser.mjs [Playwright index.mjs]
// 真实 DOM、地图、鼠标事件、IndexedDB。利用同一地图在 Node 独立解码并执行对应命令。
import assert from "node:assert/strict";
import { checkUnitSelection } from "./unit-selection.browser.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import sharp from "sharp";
import { createUnitCatalog } from "../src/units.ts";
import { decodeMapGrids } from "../src/maps.ts";
import { HeightField } from "../src/heightfield.ts";
import { BuildingIndex, readBuildings } from "../src/buildings.ts";
import { createPlanningSession } from "../src/planning-session.ts";

const { chromium } = await import(process.argv[2] || "playwright");
const root = new URL("../", import.meta.url);
const slug = "black-coast";
const resource = file => readFileSync(new URL("public/" + file, root));
const catalog = createUnitCatalog(JSON.parse(resource("units.json")));
const read = file => resource("maps/" + slug + "/" + file);
const info = JSON.parse(read("map.json"));
const rgba = file => sharp(read(file)).toColourspace("srgb").ensureAlpha().raw().toBuffer();
const map = { info, ...decodeMapGrids(info, await rgba("height.png"), await rgba("landcover.png")) };
const buildingData = Uint8Array.from(read("buildings.bin")).buffer;
const buildings = new BuildingIndex(readBuildings(info, buildingData), new HeightField(map));
const local = createPlanningSession({ id: "local", environment: { id: "site", catalog }, map,
  mapRevision: "coast", buildingData });
const point = (x, y) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
const vite = await createServer({ root: fileURLToPath(root), logLevel: "silent",
  plugins: process.env.TEST_WEBGL === "lite" ? [{
    name: "test-small-surface",
    transform(code, id) {
      if (id.endsWith("/src/view.ts")) return code.replace("const MAX_SEGMENTS = 1024", "const MAX_SEGMENTS = 128");
    },
  }] : [],
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1370, height: 900 }, deviceScaleFactor: process.env.TEST_WEBGL === "lite" ? 0.5 : 1 });
  page.setDefaultTimeout(120000);
  await page.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { trees: false, shadows: false, buildings: false },
  })));
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { errors.push(d.message()); await d.dismiss(); });
  await page.goto(vite.resolvedUrls.local[0] + "#" + slug, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.hf && document.getElementById("loading").hidden);
  assert.deepEqual(errors, []);
  // 连续投影不能穿插同步 DOM 测量。窗口变化仍应按新的 CSS 像素投影。
  await page.setViewportSize({ width: 1230, height: 810 });
  await page.waitForFunction(() => sb.view.viewportWidth === 1230 && sb.view.viewportHeight === 810);
  await page.evaluate(() => {
    const { view } = sb;
    const canvas = view.canvas;
    const fail = () => { throw new Error("投影过程中重复测量画布"); };
    for (const key of ["clientWidth", "clientHeight"]) Object.defineProperty(canvas, key, { configurable: true, get: fail });
    try {
      const { x, y } = view.project(...view.getCam().t);
      if (!Number.isFinite(x + y + view.metersPerPixel()) || !view.pick(615, 405)) throw new Error("相机投影失效");
    } finally {
      delete canvas.clientWidth;
      delete canvas.clientHeight;
    }
  });
  await page.setViewportSize({ width: 1370, height: 900 });
  await page.waitForFunction(() => sb.view.viewportWidth === 1370 && sb.view.viewportHeight === 900);
  // 旧版在地平线附近拖几像素就能跨越整张地图，从天空开始拖动还会复用上次的交点。
  const original = await page.evaluate(() => sb.view.mode);
  for (const [mode, distance, polar] of [["3d", 30, 1.45], ["3d", 8200, 0.7], ["2d", 24, 0]]) {
    const { x, y, scale } = await page.evaluate(([mode, distance, polar]) => {
      const v = sb.view;
      v.setMode(mode);
      v.flyTo({ mode, t: [4500, 3000], h: distance, o: [0, distance * Math.cos(polar), distance * Math.sin(polar)] }, true);
      const half = v.viewportHeight / 2;
      const horizon = polar ? half * (1 - 1 / (Math.tan(polar) * Math.tan(v.persp.fov * Math.PI / 360))) : 0;
      return { x: v.viewportWidth / 2, y: horizon > 0 ? Math.ceil(horizon) : half, scale: v.metersPerPixel() };
    }, [mode, distance, polar]);
    for (const [button, from, dx, dy] of [["left", y + 3, 0, -3], ["middle", y - 5, 12, 8]]) {
      const [tx, tz] = await page.evaluate(() => sb.view.getCam().t);
      await page.mouse.move(x, from);
      await page.mouse.down({ button });
      await page.mouse.move(x + dx, from + dy);
      await page.mouse.up({ button });
      const [nx, nz] = await page.evaluate(() => sb.view.getCam().t);
      assert.ok(Math.hypot((nx - tx) / scale + dx, (nz - tz) / scale + dy) < 0.01, mode + " " + button);
    }
  }
  await page.evaluate(mode => { sb.view.setMode(mode); sb.view.fit(); }, original);
  console.log("低角度近景地平线两侧、远景及 2D 平移通过");
  // 在可交互的地图中心选择一栋可驻守、可摧毁的建筑，避开单位面板。
  const candidates = Array.from({ length: info.buildings.count }, (_, i) => buildings.building(i))
    .filter(b => b?.canEnterNow && b.gameDestructible && buildings.garrisonAt(b.x, b.y)?.idx === b.idx)
    .map(({ idx, x, y }) => ({ idx, x, y }));
  const hit = await page.evaluate(rows => {
    const view = sb.view, canvas = view.canvas;
    const rect = canvas.getBoundingClientRect();
    for (const b of rows) {
      const p = view.project(b.x, b.y), x = p.x + rect.left, y = p.y + rect.top;
      if (x < 480 || x > 900 || y < 190 || y > 640 || document.elementFromPoint(x, y) !== canvas) continue;
      const at = view.pick(p.x, p.y);
      if (at && sb.scenery.findBuilding(...at, 25)?.idx === b.idx &&
          sb.scenery.findBuilding(...at, 18, { includeNonEnterable: true, includeDestroyed: true })?.idx === b.idx)
        return { ...b, cx: x, cy: y };
    }
  }, candidates);
  assert.ok(hit, "找不到可直接点击的建筑");
  await page.locator('#toolBtns [data-t="unit"]').click();
  await page.locator('#unitList [data-id="57"]').click();
  await page.evaluate(() => {
    const motion = sb.overlay.motion, land = motion.land.bind(motion);
    window.landings = [];
    motion.land = marks => { land(marks); window.landings.push(...marks.map(m => [m.id, motion.lift(m.id)])); };
  });
  await page.mouse.click(hit.cx, hit.cy);
  const infantry = await page.evaluate(() => sb.editor.planning.observe().marks[0]);
  assert.equal(infantry.unitId, 57);
  assert.deepEqual(await page.evaluate(() => window.landings), [[infantry.id, 1]]);
  const snap = local.query({ type: "snap", unitId: 57, point: [hit.x, hit.y] });
  assert.equal(infantry.roof, snap.roof);
  assert.deepEqual(infantry.pts, [point(...snap.p)]);
  local.execute({ type: "put", mark: { ...infantry, pts: [[20, 20]], roof: undefined } });
  local.execute({ type: "garrison", unitId: infantry.id, buildingId: hit.idx });
  assert.deepEqual(local.observe().marks[0].pts, infantry.pts);
  await page.locator('#unitCard [data-mod="814"]').selectOption("3346");
  local.execute({ type: "update", id: infantry.id, patch: { mods: { 814: 3346 } } });
  const vehicle = { id: "vehicle", unitId: 235, map: slug, type: "unit", pts: [[hit.x + 180, hit.y]], at: 1, color: "enemy" };
  // 模拟已打开卡片的房间在原地失去写权限，纯显示控件仍能用。
  assert.deepEqual(await page.evaluate(() => {
    const previous = sb.store.status;
    const inspect = () => {
      sb.unitUI.syncCardPermissions();
      const disabled = q => document.querySelector("#unitCard " + q).disabled;
      return [disabled('[data-mod="814"]'), disabled('[data-act="del"]'), disabled('[data-opt="rings"]')];
    };
    sb.store.status = "obsolete";
    const locked = inspect();
    sb.store.status = previous;
    return [locked, inspect()];
  }), [[true, true, false], [false, false, false]]);
  const query = { type: "visibility", from: infantry.id, to: vehicle.id };
  local.execute({ type: "put", mark: vehicle });
  await page.evaluate(mark => sb.editor.planning.execute({ type: "put", mark }), vehicle);
  async function check(destroyed) {
    const result = await page.evaluate(query => {
      const session = sb.editor.planning;
      const mark = sb.editor.get(query.from);
      return { weapon: session.query({ type: "unit", id: mark.id }).weapons.at(-1).n,
        destroyed: sb.scenery.garrisonAt(...mark.pts[0]).destroyed,
        eye: session.query({ type: "observer", id: mark.id }).eye, sceneEye: sb.scenery.garrisonEye(mark),
        rubble: sb.view.hf.rubbleSignature, visibility: session.query(query),
        label: document.querySelector('#labels [data-id="' + mark.id + '"]') !== null };
    }, query);
    assert.equal(result.weapon, "M3 MAAWS");
    assert.equal(result.destroyed, destroyed);
    assert.equal(result.rubble, destroyed ? String(hit.idx) : "");
    assert.equal(result.label, true);
    assert.equal(result.eye, local.query({ type: "observer", id: infantry.id }).eye);
    if (result.sceneEye > 0) assert.equal(result.eye, Math.max(1.6, catalog.unitDef(57).h || 2, result.sceneEye));
    assert.deepEqual(result.visibility, local.query(query));
  }
  await check(false);
  await page.locator('#toolBtns [data-t="demolish"]').click();
  await page.mouse.click(hit.cx, hit.cy);
  local.execute({ type: "toggleRubble", point: [hit.x, hit.y], id: "ruin", at: 2 });
  await check(true);
  await page.locator("#undoBtn").click();
  local.execute({ type: "undo" });
  await check(false);
  assert.deepEqual(await page.evaluate(() => window.landings), [[infantry.id, 1]]);
  // Yjs 会在单独的 IndexedDB 事务中持久化撤销。先读回同一文档，避免刷新中止未完成的写入。
  assert.equal(await page.evaluate(async () => {
    const saved = await sb.store.plans.read(sb.store.sceneId);
    return saved.marks.some(mark => mark.type === "rubble");
  }), false);
  console.log("浏览器与 Node 驻楼、改装、拆楼和撤销已验证，准备刷新");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.hf && document.getElementById("loading").hidden);
  await check(false);
  assert.deepEqual(errors, []);
  console.log("黑海岸实图通过，DOM 放置、驻楼、改装、拆楼、撤销、刷新与无头通视一致", hit.idx);
  await checkUnitSelection(page);

  await page.evaluate(() => {
    sb.setMode("2d");
    sb.view.flyTo({ mode: "2d", t: [4500, 3000], h: 1400 }, true);
  });
  const routes = () => page.evaluate(() => sb.editor.planning.observe().marks.filter(m => m.type === "arrow" && m.route));
  const start = async () => {
    await page.click('#toolBtns [data-t="route"]');
    await page.mouse.click(610, 415);
    await page.mouse.click(730, 420);
  };
  await start();
  await page.waitForSelector("#routeSave:enabled");
  await page.mouse.click(790, 480);
  await page.waitForSelector("#routeLegs > div:nth-child(2)");
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => document.getElementById("routeLegs").childElementCount === 1);
  await page.mouse.click(790, 480);
  await page.mouse.click(790, 480, { button: "right" });
  await page.waitForSelector("#routeOpts", { state: "hidden" });
  assert.deepEqual(await routes(), []);
  await start();
  await page.keyboard.press("Enter");
  await page.waitForSelector("#routeOpts", { state: "hidden" });
  assert.equal((await routes()).length, 1);
  console.log("机动规划左键续接、退格撤点、右键取消、回车保存通过");
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await vite.close();
}
