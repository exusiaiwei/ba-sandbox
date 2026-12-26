import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BuildingIndex, garrisonHeights, readBuildings } from "../src/buildings.ts";
import { HeightField } from "../src/heightfield.ts";
import { memoryStorage } from "../src/memory-storage.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { createUnitCatalog } from "../src/units.ts";

const catalog = createUnitCatalog(JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))));
const slug = "test-map";
const unit = (id, x, unitId) => ({ id, map: slug, type: "unit", pts: [[x, 60]], unitId, color: "own", at: 1 });
const from = unit("squad", 30, 57), to = unit("vehicle", 400, 235);
const smoke = { id: "smoke", map: slug, type: "smoke", color: "neutral", pts: [[200, 60]], at: 4 };
const query = { type: "visibility", from: from.id, to: to.id };
const reverse = { ...query, from: to.id, to: from.id };
const garrison = { type: "garrison", unitId: from.id, buildingId: 0 };
const demolish = x => ({ type: "toggleRubble", point: [x, 60], at: 3, by: "me", id: "r" + x });
const snap = (x, unitId = 57) => ({ type: "snap", point: [x, 60], unitId });

function setup() {
  const dims = { w: 600, h: 120, px: 1 };
  const n = dims.w * dims.h;
  // 左侧楼宽 80 m，比默认驻楼豁免范围大。中间油罐挡住残骸观察点，
  // 右侧楼塌后不可进人。三栋楼均放在一条直线上。
  const types = [
    { name: "tower", boxes: [[0, 10, 0, 40, 10, 10]], eye: 14, ruinH: 6, ruinEye: 3, ruinEnterable: true },
    { name: "tank", boxes: [[0, 3, 0, 8, 3, 8]], shape: "cyl", enterable: false },
    { name: "shed", boxes: [[0, 5, 0, 15, 5, 10]], eye: 4, ruinH: 1.5 },
  ];
  const map = {
    info: { size: [dims.w, dims.h], slug, height: dims, landcover: dims, buildings: { count: 3, types } },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  };
  const x = [100, 250, 500];
  const buildingData = Float32Array.from(x.flatMap((p, i) => [p, 60, 0, 0, 1, 1, 1, i])).buffer;
  types.forEach(({ boxes }, i) => {
    const [, , , hx, hy, hz] = boxes[0];
    for (let y = 60 - hz; y < 60 + hz; y++) {
      const row = y * dims.w + x[i];
      map.building.fill(2 * hy, row - hx, row + hx);
    }
  });
  return { id: "plan", map, buildingData, mapRevision: "r1", environment: { id: "game", catalog }, marks: [from, to] };
}

test("驻楼按实例编号，眼高、双向足迹和目标掩护随楼体变化", () => {
  const plan = createPlanningSession(setup());
  assert.equal(plan.query(query).los.blockedBy, "建筑");
  assert.ok(plan.execute(garrison));
  assert.equal(plan.execute(garrison), false);
  assert.deepEqual(plan.observe().marks[0], { ...unit("squad", 100, 57), roof: 20, garrison: true });
  assert.equal(plan.query(query).detected, true);
  assert.equal(plan.query(reverse).los.visible, true);
  const openRange = 600 * catalog.unitDef(57).stealth;
  assert.equal(plan.query(reverse).range, openRange / 2);
  assert.ok(plan.execute(demolish(100)));
  assert.equal(plan.query(query).los.blockedBy, "建筑");
  assert.ok(plan.query(query).los.blockedAt > 100, "残骸的观察点被油罐挡住，自身足迹仍豁免");
  assert.deepEqual(plan.query(snap(100)), { p: [100, 60], roof: 6 });
  assert.equal(plan.query(reverse).range, openRange / 2);
  assert.ok(plan.execute(demolish(250)));
  assert.equal(plan.query(query).detected, true);
  assert.ok(plan.execute({ type: "update", id: from.id, patch: { garrison: false } }));
  assert.equal(plan.query(query).los.blockedBy, "建筑");
  assert.equal(plan.query(reverse).range, openRange);
  assert.ok(plan.execute({ ...garrison, buildingId: 2 }));
  assert.equal(plan.query(reverse).detected, true);
  assert.ok(plan.execute(demolish(500)));
  assert.equal(plan.query(reverse).range, openRange);
  assert.equal(plan.query(reverse).detected, true);
  assert.deepEqual(plan.query(snap(500)), { p: [500, 60] });
  assert.throws(() => plan.execute({ ...garrison, buildingId: 2 }), /不可驻守/);
  assert.ok(plan.execute({ type: "undo" }));
  assert.equal(plan.query(reverse).range, openRange / 2);
  assert.ok(plan.execute({ type: "update", id: from.id, patch: { pts: [[300, 60]] } }));
  assert.equal(plan.query(reverse).range, openRange);
  assert.equal(plan.observe().marks[0].roof, undefined);
});

test("吸附与拆楼按轮廓计距，旧标记和并发重复拆楼一次恢复、一次撤销", () => {
  const plan = createPlanningSession(setup());
  assert.deepEqual(plan.query(snap(35)), { p: [100, 60], roof: 20 });
  assert.deepEqual(plan.query(snap(34)), { p: [34, 60] });
  assert.deepEqual(plan.query(snap(35, 235)), { p: [35, 60] });
  assert.deepEqual(plan.query(snap(250)), { p: [250, 60] });
  assert.equal(plan.execute(demolish(41)), false);
  assert.ok(plan.execute(demolish(42)));
  const rubble = { type: "rubble", map: slug, pts: [[100, 60]], color: "warn", at: 3, by: "me", id: "r42", bldIdx: 0 };
  assert.deepEqual(plan.observe().marks.at(-1), rubble);
  assert.ok(plan.execute({ type: "put", mark: { ...rubble, id: "old", bldIdx: undefined, pts: [[82, 60]] } }));
  assert.ok(plan.execute(demolish(100)));
  assert.deepEqual(plan.observe().marks, [from, to]);
  assert.equal(plan.query(snap(100)).roof, 20);
  assert.ok(plan.execute({ type: "undo" }));
  assert.equal(plan.observe().marks.length, 4);
  assert.equal(plan.query(snap(100)).roof, 6);
  assert.ok(plan.execute({ type: "redo" }));
  assert.equal(plan.query(snap(100)).roof, 20);
});

test("存储版本变化同步烟幕和废墟，副本继承部署但与后端、历史及动态遮挡隔离", () => {
  const options = setup();
  const storage = memoryStorage([...options.marks, { ...smoke, map: "elsewhere" }]);
  const plan = createPlanningSession({ ...options, marks: [], storage });
  const peer = createPlanningSession({ ...options, marks: [], storage });
  plan.execute(garrison);
  assert.ok(peer.query(query).detected);
  peer.execute(demolish(100));
  assert.equal(plan.query(query).los.blockedBy, "建筑");
  peer.execute(demolish(250));
  assert.equal(plan.query(query).detected, true);
  peer.execute({ type: "put", mark: { ...smoke, id: "local" } });
  assert.equal(plan.query(query).los.blockedBy, "烟幕");
  const fork = plan.fork("trial");
  const baseline = plan.observe();
  storage.writable = false;
  assert.equal(plan.execute(demolish(250)), false);
  assert.equal(plan.execute(garrison), false);
  assert.equal(fork.execute({ type: "undo" }), false);
  assert.equal(fork.query(query).los.blockedBy, "烟幕");
  assert.ok(fork.execute({ type: "remove", id: "local" }));
  assert.equal(fork.query(query).detected, true);
  assert.ok(fork.execute(demolish(250)));
  assert.equal(fork.query(query).los.blockedBy, "建筑");
  assert.equal(fork.query(snap(100)).roof, 6);
  assert.ok(fork.execute(demolish(100)));
  assert.equal(fork.query(query).detected, true);
  assert.equal(fork.query(snap(100)).roof, 20);
  storage.writable = true;
  assert.deepEqual(plan.observe(), baseline);
  assert.equal(plan.query(snap(100)).roof, 6);
  assert.equal(plan.query(query).los.blockedBy, "烟幕");
  peer.execute({ type: "undo" });
  assert.equal(plan.query(query).detected, true);
  peer.execute({ type: "undo" });
  assert.equal(plan.query(query).los.blockedBy, "建筑");
  assert.equal(fork.query(query).detected, true);
  peer.execute({ type: "redo" });
  assert.equal(plan.query(query).detected, true);
  assert.equal(options.map.building[60 * 600 + 250], 6);
});

test("无效建筑、单位、改装或移动不污染当前方案和重做历史", () => {
  const options = setup();
  assert.throws(() => createPlanningSession({ ...options, buildingData: new ArrayBuffer(32) }), /buildings.bin/);
  const plan = createPlanningSession(options);
  plan.execute(garrison);
  plan.execute({ type: "undo" });
  const before = plan.observe();
  for (const buildingId of [-1, 0.1, 1, 3]) assert.throws(() => plan.execute({ ...garrison, buildingId }), /不可驻守/);
  assert.throws(() => plan.execute({ ...garrison, unitId: "vehicle" }), /步兵/);
  assert.throws(() => plan.execute({ ...garrison, unitId: "missing" }), /找不到单位/);
  assert.throws(() => plan.execute({ type: "put", mark: { ...smoke, r: 0 } }), /烟幕半径/);
  assert.throws(() => plan.execute({ type: "update", id: from.id, patch: { mods: { 814: -1 } } }), /无效改装/);
  assert.throws(() => plan.execute({ type: "update", id: from.id, patch: { pts: [[601, 60]] } }), /地图范围/);
  assert.throws(() => plan.execute(demolish(NaN)), /地图范围/);
  assert.throws(() => plan.query(snap(-1)), /地图范围/);
  assert.throws(() => plan.query(snap(50, -1)), /没有单位/);
  assert.deepEqual(plan.observe(), before);
  assert.ok(plan.execute({ type: "redo" }));
  assert.equal(plan.query(query).detected, true);
});

test("旋转多体块按命中楼体的最高处驻守，缩放和地基偏差影响眼高与残骸", () => {
  const { map, buildingData } = setup();
  const src = new Float32Array(buildingData);
  src.set([100, 60, 1, Math.PI / 2, 1, 2, 1, 0]);
  map.info.buildings.types[0].boxes = [[0, 4, 0, 8, 4, 10], [20, 10, 0, 5, 10, 5]];
  const data = readBuildings(map.info, buildingData);
  assert.equal(readBuildings(map.info, buildingData), data);
  assert.equal(data.src.buffer, buildingData);
  const index = new BuildingIndex(data, new HeightField(map));
  const b = index.findBuilding(100, 60, 0);
  assert.equal(b.idx, 0);
  assert.equal(b.footprints.length, 2);
  assert.ok(Math.abs(b.y - 40) < 1e-5);
  assert.equal(b.standH, 41);
  assert.equal(b.eye, 29);
  assert.equal(index.findBuilding(100, 60, 0, { exclude: new Set([0]) }), null);
  const rubble = index.setDestroyed([0, 0, -1, 200]);
  assert.equal(rubble.sig, "0");
  assert.equal(rubble.footprints[0].ruinH, 13);
  assert.equal(index.isDestroyedAt(100, 40), true);
  assert.equal(garrisonHeights(index, { pts: [[100, 40]], roof: 41 }).eye, 7);
  assert.equal(index.setDestroyed([0]).changed, false);
  assert.equal(index.setDestroyed([]).changed, true);
  assert.equal(index.garrisonAt(100, 40).eye, 29);
});

test("当前视图与规划只持有一份动态地形，副本另建，拒绝误接其他地图或规则", () => {
  const options = setup();
  const terrain = new HeightField(options.map);
  const plan = createPlanningSession({ ...options, terrain });
  plan.execute(demolish(250));
  plan.execute({ type: "put", mark: smoke });
  plan.query(query);
  assert.equal(terrain.rubbleSignature, "1");
  assert.equal(terrain.smokePuffs.length, 1);
  const fork = plan.fork("trial");
  fork.execute(demolish(250));
  fork.execute({ type: "remove", id: smoke.id });
  assert.equal(fork.query(query).los.blockedBy, "建筑");
  assert.equal(terrain.rubbleSignature, "1");
  assert.equal(terrain.smokePuffs.length, 1);
  assert.throws(() => createPlanningSession({ ...setup(), terrain }), /地图或视野规则/);
  const environment = { ...options.environment, rules: { ...terrain.rules, smokeHeight: 5 } };
  assert.throws(() => createPlanningSession({ ...options, terrain, environment }), /地图或视野规则/);
});

test("图边与重叠实楼的吸附、按编号驻楼及拆楼均保留原楼号", () => {
  for (const [slug, point, idx] of [["kaliningrad", [4834, 10], 227], ["daugavpils", [4821, 2647], 3095]]) {
    const read = name => readFileSync(new URL("../public/maps/" + slug + "/" + name, import.meta.url));
    const info = JSON.parse(read("map.json"));
    const buildingData = Uint8Array.from(read("buildings.bin")).buffer;
    // 这里只验证平面选楼。使用实图的尺寸和体块，小型平地代替高程栅格。
    info.height = info.landcover = { w: 4, h: 4, px: Math.max(...info.size) / 4 };
    const map = { info, height: new Float32Array(16), building: new Float32Array(16), landcover: new Uint8Array(16) };
    const hf = new HeightField(map);
    const buildings = new BuildingIndex(readBuildings(info, buildingData), hf);
    const plan = createPlanningSession({ id: "real", map, buildingData, mapRevision: "r", environment: { id: "env", catalog } });
    assert.equal(buildings.findBuilding(...point, 25)?.idx, idx);
    const { p, roof } = plan.query({ type: "snap", point, unitId: 57 });
    assert.ok(hf.inside(...p));
    assert.ok(roof !== undefined);
    assert.equal(buildings.garrisonAt(...p)?.idx, idx);
    plan.execute({ type: "put", mark: { ...from, map: slug, pts: [p], roof } });
    plan.execute({ ...garrison, buildingId: idx });
    assert.deepEqual(plan.observe().marks[0].pts, [p]);
    assert.ok(plan.execute({ ...demolish(0), point }));
    const r = plan.fork("copy").observe().marks.at(-1);
    assert.equal(r.bldIdx, idx);
    assert.ok(hf.inside(...r.pts[0]));
  }
});
