import test from "node:test";
import assert from "node:assert/strict";
import { recoverLocalDraft, supportsLocalRecovery } from "../src/legacy-plan.ts";
import { assertPlanCompatible, parsePlan } from "../src/plan-document.ts";

const site = {
  source: "site", channel: "release", gameVersion: "1.5.0.1", envId: "current",
  unitsRevision: "d14ee8b57098dfbe", mapSetRevision: "c959b0631f8170c3",
  maps: [{ slug: "city", size: [800, 700] }], mapRevisions: { city: "C" },
  catalog: { unitDef: id => id === 57 ? { type: "Infantry", mods: [{ id: 814, opts: [{ id: 3346 }] }] } : undefined },
};
const ink = { id: "ink", map: "city", type: "pen", pts: [[0, 0], [450, 480]], color: "own", at: 1 };
const squad = { ...ink, id: "squad", type: "unit", pts: [[121, 93]], unitId: 57, mods: { 814: 3346 } };
const rubble = { ...ink, id: "ruin", type: "rubble", bldIdx: 0, pts: [[121, 93]] };
const draft = marks => ({ ...parsePlan(JSON.stringify(marks)), documentId: "local-default" });
const buildings = {
  count: 2, types: [{ boxes: [[1, 0, 3, 5, 6, 8]] }],
  src: new Float32Array([120, 90, 0, 0, 1, 1, 1, 0, 220, 90, 0, 0, 1, 1, 1, 0]),
};

test("只接受本机旧档和核对过的正式版资源，保留未知来源", async () => {
  for (const change of [{ source: "local" }, { channel: "pte" }, { unitsRevision: "different" },
    { mapSetRevision: "different" }, { gameVersion: "1.5.0.2" }]) {
    assert.equal(supportsLocalRecovery({ ...site, ...change }), false);
  }
  await assert.rejects(recoverLocalDraft(parsePlan(JSON.stringify([ink])), site), /手动核对/);
  const original = draft([ink, squad]);
  const copy = await recoverLocalDraft(original, site, undefined, () => assert.fail("不应加载建筑"));
  assert.deepEqual(copy.marks, original.marks);
  assert.notEqual(copy.documentId, original.documentId);
  assert.deepEqual(copy.source, { documentId: "local-default", envId: null, mapRevisions: {} });
  assertPlanCompatible(copy, site);
  copy.marks[1].mods[814] = 0;
  assert.equal(original.marks[1].mods[814], 3346);
});

test("每图只读一次建筑，楼号错位、旧改装、越界和失效路线逐条保留", async () => {
  const valid = [ink, { ...squad, roof: 12 }, rubble];
  const pending = [
    { ...rubble, id: "wrong", bldIdx: 1 },
    { ...squad, id: "roof", roof: 10, pts: [[5, 6]] },
    { ...squad, id: "missing", unitId: 888 },
    { ...squad, id: "mod", mods: { 814: 42 } },
    { ...ink, id: "outside", pts: [[801, 700]] },
    { ...ink, id: "old-map", map: "unknown" },
    { ...ink, id: "route", type: "arrow", route: { speed: [0, 0], legs: [] } },
  ];
  let calls = 0;
  const copy = await recoverLocalDraft(draft([...valid, ...pending]), site, undefined, async slug => {
    assert.equal(slug, "city");
    calls++;
    return buildings;
  });
  assert.equal(calls, 1);
  assert.deepEqual(copy.marks, valid);
  assert.deepEqual(copy.unresolved.map(m => m.mark), pending);
  assertPlanCompatible(copy, site);
});

test("建筑数据不可用时保留其他地图标注，主动中止不发布副本", async () => {
  const doc = draft([ink, rubble]);
  const load = async () => { throw new Error("offline"); };
  const partial = await recoverLocalDraft(doc, site, undefined, load);
  assert.deepEqual(partial.marks, [ink]);
  assert.deepEqual(partial.unresolved[0].mark, rubble);
  await assert.rejects(recoverLocalDraft(doc, site, AbortSignal.abort(), load), { name: "AbortError" });
});
