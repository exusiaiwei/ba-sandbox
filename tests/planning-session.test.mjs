import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createVisionRules } from "../src/heightfield.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { createUnitCatalog } from "../src/units.ts";

const catalog = createUnitCatalog(JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))));
const slug = "flat";
function grid() {
  const size = [800, 12], n = size[0] * size[1];
  const dims = { w: size[0], h: size[1], px: 1 };
  return {
    info: { size, slug, height: dims, landcover: dims },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  };
}
const mark = (id, x, unitId) => ({
  id, map: slug, type: "unit", pts: [[x, 6]], unitId, color: "own", at: 1,
});
const query = { type: "visibility", from: "a", to: "b" };

test("本地方案无需 DOM，放烟、撤销、重做与副本各自查询视野", () => {
  const original = createPlanningSession({
    id: "original", map: grid(), mapRevision: "r1", environment: { id: "current", catalog },
  });
  original.execute({ type: "put", mark: mark("a", 10, 235) });
  original.execute({ type: "put", mark: { ...mark("b", 290, 57), mods: { 814: 3346 }, color: "enemy" } });
  const trial = original.fork("trial");
  const baseline = original.observe();
  assert.equal(trial.observe().environmentId, "current");
  assert.equal(trial.observe().mapRevision, "r1");
  assert.equal(trial.query({ type: "unit", id: "b" }).weapons.at(-1).n, "M3 MAAWS");
  assert.equal(trial.query(query).detected, true);
  trial.execute({ type: "put", mark: { id: "s", type: "smoke", color: "neutral", pts: [[150, 6]], map: slug, at: 2 } });
  const result = trial.query(query);
  assert.equal(result.detected, false);
  assert.equal(result.los.blockedBy, "烟幕");
  assert.equal(original.query(query).detected, true);
  trial.execute({ type: "undo" });
  assert.equal(trial.query(query).detected, true);
  trial.execute({ type: "redo" });
  assert.equal(trial.query(query).detected, false);
  trial.execute({ type: "remove", id: "b" });
  assert.throws(() => trial.query(query), /找不到单位/);
  assert.deepEqual(original.observe(), baseline);
});

test("同图同号单位交错查询，隐蔽、掩护与开火暴露由各自环境决定", () => {
  const map = grid();
  const marks = [mark("a", 10, 238), mark("b", 560, 237)];
  const open = environment => createPlanningSession({ id: environment.id, environment, map, mapRevision: "r1", marks });
  const a = open({ id: "a", catalog });
  const modified = createUnitCatalog({
    specs: [], units: [catalog.unitDef(238), { ...catalog.unitDef(237), stealth: 0.6 }],
  });
  const b = open({ id: "b", catalog: modified });
  const c = open({ id: "c", catalog: modified, rules: createVisionRules({ firingReveal: 1 }) });
  assert.equal(a.query(query).range, 560);
  assert.equal(a.query(query).detected, true);
  assert.equal(b.query(query).detected, false);
  assert.equal(b.query({ ...query, firing: true }).detected, true);
  assert.equal(c.fork("other").query({ ...query, firing: true }).detected, false);
  assert.equal(a.query(query).range, 560);
  const wood = grid();
  wood.landcover[6 * 800 + 560] = 2;
  const d = createPlanningSession({
    id: "d", environment: { id: "d", catalog, rules: createVisionRules({ forestCover: 4 }) },
    map: wood, mapRevision: "forest", marks,
  });
  assert.equal(d.query(query).range, 140);
  assert.equal(d.query(query).detected, false);
});

test("拒绝未知单位、无效改装和越界坐标，保留上一次有效结果和撤销历史", () => {
  const plan = createPlanningSession({
    id: "a", environment: { id: "current", catalog }, map: grid(), mapRevision: "r1",
  });
  const before = plan.observe();
  const put = mark => plan.execute({ type: "put", mark });
  assert.throws(() => put(mark("a", 12, -1)), /没有单位/);
  assert.throws(() => put({ ...mark("a", 12, 57), mods: { 814: -1 } }), /无效改装/);
  assert.throws(() => put(mark("a", -1, 57)), /地图范围/);
  assert.deepEqual(plan.observe(), before);
});

test("缺少建筑数据时拒绝驻楼查询，固定翼按棋子飞行档位观察并使用对空探测距离", () => {
  const plane = catalog.unitDef(447); // RQ-7 Shadow
  const plan = createPlanningSession({
    id: "local", environment: { id: "current", catalog }, map: grid(), mapRevision: "r1",
    marks: [mark("a", 10, 235), { ...mark("b", 290, 57), roof: 12 }, mark("c", 30, plane.id)],
  });
  assert.throws(() => plan.query(query), /建筑观察点/);
  const eye = () => plan.query({ type: "observer", id: "c" }).eye;
  assert.equal(eye(), 120);
  assert.equal(plan.query({ ...query, to: "c" }).range, 1000 * plane.stealth);
  assert.equal(plan.query({ type: "visibility", from: "c", to: "a" }).detected, true);
  plan.execute({ type: "update", id: "c", patch: { alt: "low" } });
  assert.equal(eye(), 80);
  assert.equal(plan.query({ type: "visibility", from: "c", to: "a" }).range, plane.vision[0] * catalog.unitDef(235).stealth);
  assert.equal(plan.query({ type: "unit", id: "c" }).id, plane.id);
  plan.execute({ type: "put", mark: { id: "ruin", type: "rubble", color: "warn", pts: [[160, 6]], map: slug, at: 2 } });
  assert.throws(() => plan.query(query), /建筑索引/);
  assert.equal(plan.query({ type: "unit", id: "a" }).id, 235);
});
