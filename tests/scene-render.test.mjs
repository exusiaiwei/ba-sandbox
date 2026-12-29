import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera, Scene } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { createServer, resolveConfig } from "vite";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true },
  define: { __SCENIC_BLOCKS__: (await resolveConfig({ configLoader: "native" }, "build")).define.__SCENIC_BLOCKS__,
    __DATA_VERSIONS__: "{}", "document.baseURI": JSON.stringify("https://sandbox.test/") },
});
after(() => vite.close());
const { createUnitCatalog } = await vite.ssrLoadModule("/src/units.ts");
const { Overlay } = await vite.ssrLoadModule("/src/overlay.ts");
const { Minis, template } = await vite.ssrLoadModule("/src/minis.ts");
const icons = await vite.ssrLoadModule("/src/icons.ts");
const { Scenery, loadScenery } = await vite.ssrLoadModule("/src/scenery.ts");
const { loadMap, mapAsset } = await vite.ssrLoadModule("/src/maps.ts");

const plane = { id: 1, name: "Jet", type: "Plane", nation: "us", weapons: [], vision: [50, 0, 0] };
const catalog = createUnitCatalog({ units: [plane], specs: [] });
const mark = { id: "1", type: "unit", unitId: 1, color: "own", pts: [[1, 1]] };
const hf = { rules: { rubbleHeight: 2.5 }, meshStep: 10, meshHeight: () => 0, ground: () => 0 };
function view() {
  return {
    scene: new Scene(), overlay: new Group(), viewportWidth: 200, viewportHeight: 200,
    onBeforeRender() {}, onResize() {}, onFrame() {}, requestRender() {}, metersPerPixel: () => 1,
  };
}

test("同图切换清理旧标牌、选区和临时图元，更新复盘注记保留复盘选区", t => {
  const labels = new Set();
  globalThis.document = {
    getElementById: () => ({}),
    createElement: () => ({
      style: { setProperty() {}, removeProperty() {} }, dataset: {},
      classList: { toggle: t.mock.fn(), remove() {}, contains() { return false; } },
      querySelector: selector => selector === ".nm" ? {} : null,
      replaceChildren() {},
      remove() { labels.delete(this); },
    }),
  };
  t.after(() => { delete globalThis.document; });
  const scene = view();
  const overlay = new Overlay(scene, { addEventListener() {}, appendChild: el => labels.add(el) }, catalog);
  const items = () => scene.overlay.children.flatMap(group => group.children);
  overlay.setMap(hf, { caps: [], spawns: [] });
  overlay.setMarks([mark, { ...mark, id: "2" }]);
  assert.equal([...labels][0].title, plane.name);
  overlay.select([mark.id, "2"]);
  assert.equal(overlay.selectedId, null);
  assert.deepEqual(overlay.selectedIds, [mark.id, "2"]);
  for (const label of labels) assert.deepEqual(label.classList.toggle.mock.calls[0].arguments, ["sel", true]);
  assert.equal(items().length, 0);
  overlay.setMarks([mark]);
  assert.equal(overlay.selectedId, mark.id);
  overlay.setRemote([{ cursor: [1, 1], draft: mark, color: "#fff", name: "peer" }]);
  overlay.setDraft(mark);
  overlay.setPreview(mark);
  assert.equal(items().length, 1);
  assert.equal(labels.size, 6);
  overlay.bindScene(catalog);
  overlay.refresh();
  assert.equal(overlay.selectedId, null);
  assert.equal(labels.size, 0);
  assert.equal(items().length, 0);
  overlay.showReplayUnit(plane, [1, 1], 2, false, "#fff", { rings: true, viewshed: false, preset: "dual" });
  overlay.setMarks([{ ...mark, type: "mark" }]);
  assert.equal(items().length, 1);
  overlay.bindScene(createUnitCatalog({ units: [{ ...plane, name: "Other" }], specs: [] }));
  overlay.setMarks([mark]);
  assert.equal([...labels][0].title, "Other");
  assert.equal(items().length, 0);
});

test("移动选中单位复用网格、材质和标签，地形、虚线里程、视野与全新绘制一致", t => {
  globalThis.document = { createElement: () => ({ style: { setProperty() {} }, remove() {} }) };
  t.after(() => { delete globalThis.document; });
  const terrain = { ...hf, meshHeight: (x, y) => 7 * Math.sin(x / 8) + y / 12,
    viewshed: ([x], eye, optics, opts) => ({
      rings: 6, ringStep: 8, vis: new Uint8Array(opts.rays * 7).fill(x > 40 ? 1 : 2),
    }) };
  function make() {
    const overlay = new Overlay(view(), { addEventListener() {}, appendChild() {} }, catalog);
    overlay.setMap(terrain, { caps: [], spawns: [] });
    return overlay;
  }
  const draw = (o, p, fast = true) => o.showReplayUnit(plane, p, 2, false, "#fff",
    { rings: true, viewshed: true, preset: "dual", fast });
  const moving = make(), fresh = make();
  draw(moving, [10, 20]);
  const [surface, ring] = moving.groups.selection.children;
  const old = surface.geometry, line = ring.geometry, tag = moving.labels.selection[0];
  const disposed = t.mock.fn();
  old.addEventListener("dispose", disposed);
  draw(moving, [57, 35]);
  draw(fresh, [57, 35]);
  assert.equal(moving.groups.selection.children[0].geometry, old);
  assert.equal(moving.groups.selection.children[1].geometry, line);
  assert.equal(moving.labels.selection[0], tag);
  assert.equal(tag.x, fresh.labels.selection[0].x);
  assert.equal(disposed.mock.callCount(), 0);
  for (const [i, mesh] of moving.groups.selection.children.entries()) {
    const expected = fresh.groups.selection.children[i].geometry;
    for (const [key, attr] of Object.entries(mesh.geometry.attributes)) {
      assert.deepEqual(attr.array, expected.attributes[key].array, key);
    }
  }
  draw(moving, [57, 35], false);
  assert.equal(disposed.mock.callCount(), 1);
  assert.equal(surface.geometry.attributes.position.count, 360 * 7);
  assert.equal(moving.groups.selection.children[0], surface);
  moving.clearSelection();
  assert.equal(moving.groups.selection.children.length, 0);
  assert.equal(moving.labels.selection.length, 0);
});

test("模型索引和模板按资源修订共享，晚到的模型不复活，切图时移除飞行垂线和阴影", async t => {
  const fetches = t.mock.method(globalThis, "fetch", async () => Response.json({ jet_us: { file: "a.glb" } }));
  const late = Promise.withResolvers();
  const gltf = t.mock.method(GLTFLoader.prototype, "loadAsync", async url =>
    url.endsWith("?v=1") ? late.promise : { scene: new Group() });
  const minis = new Minis(view(), catalog, "models?v=1");
  minis.setMap(hf);
  minis.sync([mark]);
  const old = minis.group.children.find(o => o.isGroup);
  assert.equal(minis.group.children.length, 3);
  await setImmediate();
  minis.bindScene(catalog, "models?v=2");
  assert.equal(minis.group.children.length, 0);
  minis.sync([mark]);
  const fresh = await template("jet_us", "models?v=2");
  late.resolve({ scene: new Group() });
  assert.notEqual(await template("jet_us", "models?v=1"), fresh);
  await setImmediate();
  assert.equal(fetches.mock.callCount(), 2);
  assert.deepEqual(gltf.mock.calls.map(c => c.arguments[0]), [
    "https://sandbox.test/models/a.glb?v=1", "https://sandbox.test/models/a.glb?v=2",
  ]);
  assert.equal(old.children[0].children.length, 0);
  assert.equal(minis.group.children.find(o => o.isGroup).children[0].children.length, 1);
  minis.sync([{ ...mark, unitId: 999 }]);
  assert.equal(minis.group.children.length, 0);
});

test("标牌掩码按路径隔离，旧索引晚到不覆盖新目录，缺包回退到军标", async t => {
  const images = [];
  const instances = [];
  globalThis.Image = class { set src(url) { images.push(url); instances.push(this); } };
  t.after(() => { delete globalThis.Image; });
  const delayed = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async url => {
    if (url.includes("/old/")) return delayed.promise;
    if (url.includes("/empty/")) return new Response(null, { status: 404 });
    return Response.json(["jet-label"]);
  });
  const icon = () => icons.unitIcon({ ...plane, label: "jet" }, "own");
  await icons.initIcons("one");
  const first = icon();
  const lateLoad = instances[0].onload;
  const pending = icons.initIcons("old");
  await icons.initIcons("two");
  delayed.resolve(Response.json([]));
  await pending;
  assert.equal(instances[0].onload, null);
  assert.doesNotThrow(lateLoad, "迟到的旧图不能再生成样式");
  assert.notEqual(icon(), first);
  assert.deepEqual(images, ["https://sandbox.test/one/jet-label.png", "https://sandbox.test/two/jet-label.png"]);
  assert.equal(await icons.initIcons("empty"), false);
  assert.equal(icons.iconMode, "nato");
});

test("建筑加载可取消，缓存的原图可重复装载且不带入旧废墟", async t => {
  const info = { slug: "a", buildings: { count: 1, types: [{ cls: "misc", boxes: [[0, 3, 0, 2, 3, 2]] }] } };
  const buildings = Float32Array.of(10, 10, 0, 0, 1, 1, 1, 0).buffer;
  const late = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async () => late.promise);
  const scenery = new Scenery(new Scene());
  const pending = scenery.load(info, hf, 1);
  scenery.install(info, hf, 1, { buildings, trees: null });
  assert.equal(scenery.setDestroyed([0]).footprints[0].ruinH, hf.rules.rubbleHeight);
  late.resolve(new Response(buildings));
  await pending;
  assert.equal(scenery.setDestroyed([0]).changed, false);
  scenery.install(info, hf, 1, { buildings, trees: null });
  assert.equal(scenery.setDestroyed([]).changed, false);
  assert.equal(scenery.hasBuilding(0), true);
  assert.equal(scenery.group.children.length, 1);
  await assert.rejects(loadScenery(info, AbortSignal.abort()), { name: "AbortError" });
});

function mapImages(t) {
  const info = { tactical: true, height: { w: 1, h: 1, base: 0 }, landcover: { w: 1, h: 1 } };
  const images = new Map();
  const fetch = t.mock.method(globalThis, "fetch", async url => ({
    ok: true,
    json: async () => ({ slug: url.split("/").at(-2), ...info }),
    blob: async () => url.split("/").pop(),
    arrayBuffer: async () => new ArrayBuffer(url.includes("buildings.bin") ? 32 : url.includes("trees.bin") ? 8 : 0),
  }));
  globalThis.OffscreenCanvas = class {
    getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }; }
  };
  globalThis.createImageBitmap = async file => {
    const img = { close: t.mock.fn() };
    images.set(file, img);
    return img;
  };
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.OffscreenCanvas; });
  return { info, images, fetch, closed: name => images.get(name).close.mock.callCount() };
}

test("地图加载仅移交战术图，解码失败时关闭全部位图", async t => {
  const { info, images, closed } = mapImages(t);
  const data = await loadMap("a");
  assert.equal(closed("height.png"), 1);
  assert.equal(closed("landcover.png"), 1);
  assert.equal(closed("tactical.png"), 0);
  data.tactical.close();
  info.height.w = 2;
  await assert.rejects(loadMap("b"), /栅格尺寸/);
  for (const name of images.keys()) assert.equal(closed(name), 1);
});

test("取消地图加载后异步解码完成的位图也会关闭", async t => {
  const { images, closed } = mapImages(t);
  const delayed = Promise.withResolvers(), controller = new AbortController();
  const decode = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async file => {
    if (file === "tactical.png") await delayed.promise;
    return decode(file);
  };
  const pending = loadMap("a", controller.signal);
  await setImmediate();
  controller.abort();
  delayed.resolve();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(images.size, 3);
  for (const name of images.keys()) assert.equal(closed(name), 1);
});

test("一张栅格失败时已完成和稍后完成的位图都由加载器释放", async t => {
  const { closed } = mapImages(t);
  const late = Promise.withResolvers();
  const decode = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async file => {
    if (file === "tactical.png") await late.promise;
    if (file === "landcover.png") throw new Error("解码失败");
    return decode(file);
  };
  await assert.rejects(loadMap("a"), /解码失败/);
  late.resolve();
  await setImmediate();
  assert.equal(closed("height.png"), 1);
  assert.equal(closed("tactical.png"), 1);
});

test("同一地图的栅格、建筑、导航都使用站点子目录与指定修订", async t => {
  const { info, fetch } = mapImages(t);
  const source = { mapRevision: "M1", mapRoot: "./ba/older/maps?branch=one" };
  info.buildings = info.trees = { count: 1 };
  const data = await loadMap("black-coast", undefined, source);
  await loadScenery(data.info, undefined, source);
  data.tactical.close();
  const urls = [...fetch.mock.calls.map(c => c.arguments[0]), data.navigationUrl];
  const files = ["map.json", "height.png", "landcover.png", "tactical.png", "roads.bin", "buildings.bin", "trees.bin", "navigation.bin"];
  assert.deepEqual(urls, files.map(file => `https://sandbox.test/ba/older/maps/black-coast/${file}?branch=one&mapRev=M1`));
  assert.throws(() => mapAsset("../wrong", "map.json", source), /无效/);
  assert.throws(() => mapAsset("m", "map.json", { ...source, mapRoot: "https://other.invalid/maps" }), /本站/);
  info.slug = "other";
  await assert.rejects(loadMap("black-coast", undefined, source), /地图名称不符/);
});

test("列宁号厂房和圆塔作为纯外观绘制，不扩展拆楼索引", async () => {
  const { siteStructures } = await vite.ssrLoadModule("/src/scene-art/structures.ts");
  const structures = siteStructures("nuclear-lenin");
  assert.ok(structures.length >= 7 * 8);
  const info = { slug: "demo", buildings: { count: 1, types: [{ cls: "misc", boxes: [[0, 3, 0, 2, 3, 2]] }] } };
  const buildings = Float32Array.of(10, 10, 0, 0, 1, 1, 1, 0).buffer;
  const scenery = new Scenery(new Scene());
  scenery.install(info, hf, 1, { buildings, structures, trees: null });
  assert.equal(scenery.hasBuilding(1), false);
  assert.equal(scenery.group.children.length, 2);
  assert.equal(scenery.group.children.reduce((sum, mesh) => sum + mesh.count, 0), 1 + structures.length / 8);
  assert.equal(scenery.setDestroyed([0]).footprints.length, 1);
  const matrices = scenery.group.children[0].instanceMatrix.array;
  const finalHeight = matrices[5], events = [{ idx: 0, t: 500 }];
  scenery.settleRuins(events, 500);
  assert.equal(matrices[5], 6);
  scenery.settleRuins(events, 880);
  assert.ok(matrices[5] > finalHeight && matrices[5] < 6);
  assert.equal(scenery.setDestroyed([0]).changed, false);
  scenery.settleRuins(events, 1300);
  assert.equal(matrices[5], finalHeight);
  scenery.settleRuins(events, 500);
  assert.equal(matrices[5], 6);
  scenery.settleRuins([], 0);
  assert.equal(matrices[5], finalHeight);
  assert.equal(buildings.byteLength, 32);
  scenery.dispose();
});

test("地图包建筑外立面命中所属楼号，近处楼体优先，空地和未绑定的装饰不驻楼", () => {
  const info = { slug: "demo", buildings: { count: 2, types: [{ cls: "misc", boxes: [[0, 3, 0, 2, 3, 2]] }] } };
  const buildings = Float32Array.of(10, 10, 0, 0, 1, 1, 1, 0, 20, 20, 0, 0, 1, 1, 1, 0).buffer;
  const scenery = new Scenery(new Scene());
  scenery.install(info, hf, 1, { buildings, trees: null });
  const camera = new PerspectiveCamera(45, 1, 0.1, 100);
  const pick = x => {
    camera.position.set(x, 3, 40);
    camera.updateMatrixWorld();
    return scenery.pickBuilding(camera, 0, 0)?.idx;
  };
  const mesh = new InstancedMesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial(), 3);
  mesh.setMatrixAt(0, new Matrix4().makeTranslation(13, 3, 10));
  mesh.setMatrixAt(1, new Matrix4().makeTranslation(20, 3, 10));
  mesh.setMatrixAt(2, new Matrix4().makeTranslation(25, 3, 10));
  assert.equal(pick(13), undefined);
  scenery.setBuildingDetails([{ mesh, bIdx: Int32Array.of(0, 0, -1) }]);
  assert.equal(pick(13), 0);
  assert.equal(pick(14.1), undefined);
  assert.equal(pick(20), 1);
  assert.equal(pick(25), undefined);
  scenery.setVisible(false, true, "terrain");
  assert.equal(pick(13), undefined);
  scenery.setVisible(true, true, "tactical");
  assert.equal(pick(13), undefined);
  scenery.setVisible(true, true, "terrain");
  assert.equal(pick(13), 0);
  scenery.setBuildingDetails();
  assert.equal(pick(13), undefined);
  assert.equal(pick(10), 0);
  scenery.dispose();
  mesh.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test("静态外观跟随地基、楼体损坏和图层切换，切图时释放实例", async () => {
  const { PackArt } = await vite.ssrLoadModule("/src/scene-art/pack.ts");
  const row = (y, owner) => [1,0,0, 0,1,0, 0,0,1, 25,y,50, 1,1,1, 7,owner];
  const art = new PackArt({ textures: [], batches: [{
    layer: 0, positions: [0,0,0, 0,1,0, 1,0,0], normals: [0,0,1, 0,0,1, 0,0,1], uv: [], index: [],
    material: [1,1,1,-1,1,1,1,1,0,1,0], instances: [row(11, 0), row(23, 1)],
  }] }, () => {});
  const [{ mesh, bIdx }] = art.details;
  const matrix = new Matrix4();
  art.layout(1, () => false);
  assert.equal(mesh.count, 2);
  art.layout(2, () => false);
  mesh.getMatrixAt(0, matrix);
  assert.deepEqual(matrix.elements.slice(12, 15), [25, 18, 50]);
  art.layout(2, id => id === 0, true);
  assert.equal(mesh.count, 1);
  assert.equal(bIdx[0], 1);
  mesh.getMatrixAt(0, matrix);
  assert.equal(matrix.elements[13], 30);
  art.layout(1, () => false, true);
  assert.equal(mesh.count, 2);
  assert.deepEqual([...bIdx], [0, 1]);
  art.layers(false, true, false);
  assert.ok(!mesh.visible && !mesh.castShadow && !mesh.receiveShadow);
  art.layers(true, false, true);
  assert.ok(mesh.visible && mesh.castShadow && mesh.receiveShadow);
  let disposed = 0;
  for (const resource of [mesh, mesh.material, mesh.geometry]) resource.addEventListener("dispose", () => disposed++);
  art.dispose();
  assert.equal(disposed, 3);
  assert.equal(art.root.children.length, 0);
});
