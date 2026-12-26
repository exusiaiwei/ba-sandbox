import test from "node:test";
import assert from "node:assert/strict";
import { assertPlanCompatible, makePlan, parsePlan, serializePlan } from "../src/plan-document.ts";

const site = {
  envId: "active", unitsRevision: "units1", mapRevisions: { city: "c1", field: "f2" },
  catalog: { unitDef: id => id === 57 ? { id, mods: [{ id: 814, opts: [{ id: 3346 }] }] } : undefined },
};
const marks = [
  { id: "squad", map: "city", at: 1, type: "unit", color: "own", pts: [[23, 8]], unitId: 57, mods: { 814: 3346 } },
  { id: "smoke", map: "field", at: 2, type: "smoke", color: "neutral", pts: [[5, 6]], r: 12 },
  { id: "path", map: "city", at: 3, type: "arrow", color: "route", pts: [[5, 6], [60, 6]],
    route: { mode: "move", speed: [50, 25], legs: [{ roadFraction: 0.3, check: false }] } },
];
const parse = data => parsePlan(JSON.stringify(data));

test("旧数组、首版方案和缺失 ID 的标记都保留未知来源及扩展字段", () => {
  const legacy = [{ ...marks[0], id: undefined, at: undefined, transportId: "v" }, marks[1]];
  for (const data of [legacy, { marks: legacy }, { format: "ba-sandbox", version: 1, marks: legacy, envId: site.envId }]) {
    const plan = parse(data);
    assert.equal(plan.envId, null);
    assert.deepEqual(plan.mapRevisions, {});
    assert.ok(plan.documentId && plan.marks[0].id && Number.isFinite(plan.marks[0].at));
    assert.equal(plan.marks[0].transportId, "v");
    assert.deepEqual(parsePlan(serializePlan(plan)), plan);
    assert.throws(() => assertPlanCompatible(plan, site), /环境/);
  }
});

test("新方案携带多图修订、挂载、路线和未迁移项，副本互不影响", () => {
  const a = makePlan(site, marks), b = makePlan(site, marks);
  assert.notEqual(a.documentId, b.documentId);
  a.marks[0].mods[814] = 4;
  a.mapRevisions.city = "other";
  assert.equal(b.marks[0].mods[814], 3346);
  assert.equal(b.mapRevisions.city, "c1");
  b.source = { documentId: "old", envId: null, mapRevisions: {}, unitsRevision: "legacy" };
  b.unresolved = [{ mark: { ...marks[1], map: "removed" }, envId: null, mapRevision: null, reason: "缺图" }];
  assert.deepEqual(parsePlan(serializePlan(b)), b);
  assertPlanCompatible(b, site);
});

test("只可合并环境、单图修订与单位改装均兼容的文件", () => {
  const base = makePlan(site, marks);
  for (const [changes, why] of [
    [{ envId: "different" }, /环境/],
    [{ mapRevisions: { city: "c1", field: "old" } }, /地图修订/],
    [{ unitsRevision: "different" }, /单位表/],
    [{ marks: [{ ...marks[0], mods: { 814: 7 } }] }, /改装/],
    [{ marks: [{ ...marks[0], unitId: 999 }] }, /缺少单位/],
    [{ marks: [{ ...marks[0], transportId: "carrier" }] }, /运输/],
    [{ marks: [{ ...marks[1], capId: "A" }] }, /占点/],
    [{ marks: [{ ...marks[1], r: 0 }] }, /烟幕半径/],
    [{ marks: [{ ...marks[2], route: { ...marks[2].route, speed: [0, 0] } }] }, /路线/],
  ]) {
    const plan = parse({ ...base, ...changes });
    assert.throws(() => assertPlanCompatible(plan, site), why);
  }
});

test("拒绝伪装的版本、不完整修订、重复 ID 和损坏的坐标或路线", () => {
  const plan = makePlan(site, marks);
  for (const change of [
    { version: 3 }, { version: "2" }, { format: "other" }, { documentId: "" },
    { envId: undefined }, { mapRevisions: { city: "c1" } }, { marks: [marks[0], marks[0]] },
    { marks: [{ ...marks[1], pts: [[1, null]] }] }, { marks: [{ ...marks[2], route: {} }] },
    { source: {} }, { unresolved: [{}] },
  ]) assert.throws(() => parse({ ...plan, ...change }), /方案/);
  assert.throws(() => serializePlan({ ...plan, marks: [{ ...marks[0], yaw: NaN }] }), /属性/);
  assert.throws(() => parsePlan('{"marks":[],"__proto__":{}}'), /字段/);
});
