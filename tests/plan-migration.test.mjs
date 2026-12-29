import test from "node:test";
import assert from "node:assert/strict";
import { previewPlan } from "../src/plan-migration.ts";
import { createUnitCatalog } from "../src/units.ts";

const weapon = n => ({ n, a: "84mm HEAT", r: [200, 0, 0] });
const old = {
  id: 57, name: "Mech. Riflemen", nation: "us", type: "Infantry", cost: 60,
  vision: [700, 900, 1000], speed: [18, 18], arm: [35, 0, 0], weapons: [weapon("AT4CS-RS")],
};
const standard = { id: 3345, n: "标准配装", c: 0, rep: true, arm: [30, 0, 0], w: old.weapons };
const far = { id: 3346, n: "远距配置", c: 10, rep: true, arm: old.arm, w: [weapon("M3 MAAWS")] };
const slot = { id: 814, slot: "班组配置", def: 3345, opts: [standard, far] };
const current = { ...old, arm: standard.arm, cost: 50, mods: [slot] };
const catalog = (...units) => createUnitCatalog({ units, specs: [] });
const target = { envId: "B", unitsRevision: "new", catalog: catalog(current),
  maps: [{ slug: "delta" }, { slug: "coast" }], mapRevisions: { delta: "D", coast: "C" } };
const source = { unitsRevision: "old", catalog: catalog(old) };
const mark = { id: "m", type: "unit", unitId: 57, map: "delta", pts: [[1, 2]], at: 5, color: "own" };
const doc = { documentId: "origin", envId: "A", unitsRevision: "old", mapRevisions: { delta: "D" }, marks: [mark] };

test("57 号班组采用新版默认或保留原配装都说明点数、生命和武器，同价不换装", () => {
  for (const mode of ["defaults", "preserve"]) {
    const report = previewPlan(doc, target, { mode, source });
    assert.equal(report.rows[0].status, "changed");
    assert.match(report.rows[0].detail, /60 → 50 点.*35 → 30.*保留 AT4CS-RS/);
    assert.deepEqual(report.marks, [mark]);
    assert.deepEqual(report.source, { documentId: "origin", envId: "A", unitsRevision: "old", mapRevisions: { delta: "D" } });
    report.marks[0].pts[0][0] = 9000;
    assert.equal(mark.pts[0][0], 1);
  }
});

test("新版默认变为另一武器时，保留原配装会选唯一对应的挂载，不采用歧义组合", () => {
  const alternate = { ...current, weapons: far.w, mods: [{ ...slot, def: far.id }] };
  const b = { ...target, catalog: catalog(alternate) };
  const useDefault = previewPlan(doc, b, { source, mode: "defaults" });
  assert.match(useDefault.rows[0].detail, /AT4CS-RS → M3 MAAWS/);
  const preserve = previewPlan(doc, b, { source, mode: "preserve" });
  assert.deepEqual(preserve.marks[0].mods, { 814: 3345 });
  const ambiguous = { ...alternate, mods: [{ ...slot, def: far.id, opts: [standard, far, { ...standard, id: 3347 }] }] };
  const report = previewPlan(doc, { ...b, catalog: catalog(ambiguous) }, { source, mode: "preserve" });
  assert.equal(report.marks.length, 0);
  assert.match(report.unresolved[0].reason, /唯一/);
});

test("手选挂载必须在两份表中逐槽核实，缺失和被复用的选项不回退", () => {
  const selected = { ...mark, mods: { 814: 3346 } };
  const plan = { ...doc, marks: [selected] };
  const original = { ...source, catalog: catalog(current) };
  for (const mode of ["defaults", "preserve"]) {
    assert.deepEqual(previewPlan(plan, target, { mode, source: original }).marks, [selected]);
    assert.deepEqual(previewPlan(plan, target, { mode, source }).unresolved[0].mark, selected);
    for (const opts of [[standard], [standard, { ...far, w: [weapon("other")] }]]) {
      const t = { ...target, catalog: catalog({ ...current, mods: [{ ...slot, opts }] }) };
      const r = previewPlan(plan, t, { mode, source: original });
      assert.equal(r.marks.length, 0);
      assert.match(r.unresolved[0].reason, /远距配置/);
    }
  }
});

test("不按同名配对或借用未知版本单位，不接收错误来源修订", () => {
  const options = { mode: "defaults", source };
  for (const u of [{ ...current, id: 99 }, { ...current, name: "Other" }, { ...current, type: "Vehicle" }]) {
    const r = previewPlan(doc, { ...target, catalog: catalog(u) }, options);
    assert.equal(r.marks.length, 0);
    assert.deepEqual(r.unresolved[0].mark, mark);
  }
  assert.equal(previewPlan(doc, target, { mode: "defaults" }).marks.length, 0);
  assert.throws(() => previewPlan(doc, target, { ...options, source: target }), /原版本不符/);
});

test("多图副本保留可核实路线、驻楼和废墟，隔离重排建筑、缺图、运输和占点引用", () => {
  const valid = [
    { ...mark, id: "g", roof: 12, garrison: true },
    { ...mark, id: "r", type: "rubble", bldIdx: 5 },
    { ...mark, id: "a", type: "arrow", pts: [[0, 0], [1, 1]], route: {
      speed: [60, 40], legs: [{ roadFraction: 1, check: false }],
    } },
  ];
  const pending = [
    ...valid.map(m => ({ ...m, id: m.id + "2", map: "coast" })),
    { ...mark, id: "x", map: "missing" },
    { ...mark, id: "t", carrierId: "y" },
    { ...mark, id: "c", type: "mark", capId: 3 },
  ];
  const previous = { mark, reason: "旧记录", envId: null, mapRevision: null };
  const mixed = { ...doc, marks: [...valid, ...pending], mapRevisions: { delta: "D", coast: "C2" }, unresolved: [previous] };
  const before = structuredClone(mixed);
  const report = previewPlan(mixed, target, { mode: "defaults", source, trustLegacyCoordinates: true });
  assert.deepEqual(report.marks, valid);
  assert.deepEqual(report.unresolved[0], previous);
  assert.deepEqual(report.unresolved.slice(1).map(u => u.mark), pending);
  assert.equal(report.unresolved[1].mapRevision, "C2");
  assert.deepEqual(mixed, before);
});

test("未知旧档显式指定解释目录和坐标后才可复制，废墟索引仍不可信", () => {
  const legacy = { documentId: "legacy", envId: null, mapRevisions: {},
    marks: [mark, { ...mark, id: "r", type: "rubble", bldIdx: 6 }] };
  const explicit = { mode: "defaults", source: target, trustLegacyCoordinates: true };
  assert.equal(previewPlan(legacy, target, { ...explicit, source: undefined }).marks.length, 0);
  assert.equal(previewPlan(legacy, target, { ...explicit, trustLegacyCoordinates: false }).marks.length, 0);
  const report = previewPlan(legacy, target, explicit);
  assert.equal(report.marks.length, 1);
  assert.equal(report.source.envId, null);
  assert.equal(report.source.unitsRevision, target.unitsRevision);
  assert.equal(report.unresolved[0].mark.bldIdx, 6);
});

test("无效烟幕与车速在迁移预览中保留原件，不能直接带入新档", () => {
  const marks = [
    { ...mark, id: "smoke", type: "smoke", r: 0 },
    { ...mark, id: "path", type: "arrow", pts: [[0, 0], [1, 1]], route: { speed: [0, 0], legs: [{ roadFraction: 0 }] } },
  ];
  const report = previewPlan({ ...doc, marks }, target, { mode: "defaults", source });
  assert.deepEqual(report.marks, []);
  assert.deepEqual(report.unresolved.map(m => m.mark), marks);
});

test("单位版本已知时，内置图与已核对的地图包都不需要重选单位版本", () => {
  const rev = "0".repeat(24), slug = "pack-" + rev;
  const packs = { names: new Map([[slug, "平地测试"]]), rejected: new Map() };
  const base = { ...doc, envId: target.envId, unitsRevision: target.unitsRevision,
    mapRevisions: { delta: "D", [slug]: rev }, marks: [mark, { ...mark, map: slug, id: "n" }] };
  const report = previewPlan(base, target, { mode: "preserve", packs });
  assert.equal(report.marks.length, 2);
  assert.deepEqual(report.rows.map(row => row.status), ["same", "same"]);
  const unknown = previewPlan({ ...base, envId: null, unitsRevision: undefined }, target, {
    mode: "preserve", packs, source: target,
  });
  assert.equal(unknown.marks.length, 2);
  for (const row of unknown.rows) assert.match(row.detail, /按所选版本核对/);
});
