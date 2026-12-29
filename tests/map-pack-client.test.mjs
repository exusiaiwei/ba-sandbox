import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkMigrationPacks, previewPlan } from "../src/plan-migration.ts";
import { verifyMapPack } from "../server/map-pack.mjs";
import { loadMapBuffer, mapAsset } from "../src/maps.ts";
import { makePlan, parsePlan, serializePlan, assertPlanCompatible } from "../src/plan-document.ts";

const bytes = await readFile(new URL("./fixtures/flat.synthetic.bamap", import.meta.url));
const pack = await verifyMapPack(bytes);
const { slug } = pack;
const mapRevision = slug.slice(5);
const source = { pack, mapRevision };

test("签名包数据按当前会话和内容修订读取，切片不包含相邻资源，不回退到站点路径", async () => {
  const blob = Uint8Array.of(10, 20, 30, 40);
  const files = new Map(pack.files);
  files.set("roads.bin", blob.subarray(1, 3));
  const read = await loadMapBuffer(slug, "roads.bin", undefined, { ...source, pack: { ...pack, files } });
  assert.deepEqual([...new Uint8Array(read)], [20, 30]);
  assert.throws(() => mapAsset(slug, "navigation.bin"));
  await assert.rejects(loadMapBuffer(slug, "roads.bin"), /地图包/);
  await assert.rejects(loadMapBuffer(slug, "roads.bin", undefined, { ...source, mapRevision: "old" }), /地图包/);
  await assert.rejects(loadMapBuffer("black-coast", "roads.bin", undefined, source), /地图包/);
  await assert.rejects(loadMapBuffer(slug, "../units.json", undefined, source), /地图包/);
  await assert.rejects(loadMapBuffer(slug, "tactical.png", undefined, { ...source, mapRoot: "other/" }), /地图包/);
  assert.deepEqual(new Uint8Array(await loadMapBuffer(slug, "navigation.bin", undefined, source)), pack.files.get("navigation.bin"));
});

test("旧方案增加地图包标注后可重开导出，移除地图仍保留标注，不污染内置地图和录像身份", () => {
  const site = Object.freeze({ mapRevisions: Object.freeze({ town: "old" }), envId: "base", replayEnvId: "replay", unitsRevision: "units" });
  const doc = makePlan(site, []);
  doc.marks.push({ id: "pin", type: "mark", map: slug, color: "own", pts: [[20, 30]], at: 1 });
  assertPlanCompatible(doc, site);
  const exported = parsePlan(serializePlan(doc));
  assert.equal(exported.mapRevisions[slug], mapRevision);
  assert.deepEqual(exported.marks, doc.marks);
  assert.equal(exported.envId, site.envId);
  assert.deepEqual(site.mapRevisions, { town: "old" });
  assert.deepEqual(doc.mapRevisions, { town: "old" });
  assertPlanCompatible(exported, site);
  exported.mapRevisions[slug] = "unknown";
  assert.throws(() => assertPlanCompatible(exported, site), /地图包修订/);
  doc.marks[0].map = "town-unknown";
  assert.throws(() => assertPlanCompatible(doc, site), /地图修订/);
});

const town = { slug: "town", nameZh: "城镇", size: [10, 10] };
const site = { envId: "next", maps: [town], mapRevisions: { town: "old" }, unitsRevision: "new" };
const pin = { id: "pin", type: "mark", map: slug, color: "own", pts: [[20, 30]], at: 1 };
const prior = { documentId: "previous", envId: "previous", mapRevisions: { town: "old", [slug]: mapRevision }, marks: [pin] };
const options = { mode: "defaults", trustLegacyCoordinates: true };

test("跨版本迁移仅打开本机同修订的地图包，越界标注和无对应建筑的废墟留待核对", async () => {
  const builtIn = { ...pin, id: "builtin", map: "town", pts: [[1, 2]] };
  const broken = [
    { ...pin, id: "past", type: "pen", pts: [[20, 30], [301, 300]] },
    { ...pin, id: "ruin", type: "rubble", bldIdx: 0 },
  ];
  const doc = { ...prior, marks: [builtIn, pin, ...broken] };
  const signal = new AbortController().signal;
  const calls = [];
  const packs = await checkMigrationPacks(doc, site, {
    has: key => key === slug,
    async open(...args) { calls.push(args); return { pack }; },
  }, signal);
  assert.deepEqual(calls, [[slug, signal]]);
  const report = previewPlan(doc, site, { ...options, packs });
  assert.deepEqual(report.marks, [builtIn, pin]);
  assert.deepEqual(report.unresolved.map(entry => entry.mark), broken);
  assert.match(report.unresolved[0].reason, /范围/);
  assert.match(report.unresolved[1].reason, /废墟/);
  assert.deepEqual(site.maps, [town]);
  assert.deepEqual(site.mapRevisions, { town: "old" });
});

test("空档、缺包、无修订、修订不符与验签失败均不能借用旧坐标开关恢复自制地图", async () => {
  const signal = new AbortController().signal;
  let opens = 0;
  const local = { has: () => true, open: async () => { opens++; return { pack }; } };
  const empty = { ...prior, marks: [] };
  const none = await checkMigrationPacks(empty, site, local, signal);
  assert.deepEqual(previewPlan(empty, site, { ...options, packs: none }).marks, []);
  for (const mapRevisions of [{}, { [slug]: "different" }]) {
    const doc = { ...prior, mapRevisions };
    const packs = await checkMigrationPacks(doc, site, local, signal);
    const report = previewPlan(doc, site, { ...options, packs });
    assert.equal(report.marks.length, 0);
    assert.deepEqual(report.unresolved[0].mark, pin);
    assert.match(report.unresolved[0].reason, /版本/);
  }
  for (const library of [{ ...local, has: () => false }, {
    has: () => true, open: async () => { throw new Error("验签失败"); },
  }]) {
    const packs = await checkMigrationPacks(prior, site, library, signal);
    const report = previewPlan(prior, site, { ...options, packs });
    assert.equal(report.marks.length, 0);
    assert.deepEqual(report.unresolved[0].mark, pin);
    assert.match(report.unresolved[0].reason, /本机/);
  }
  assert.equal(opens, 0);
  await assert.rejects(checkMigrationPacks(prior, site, local, AbortSignal.abort()), { name: "AbortError" });
});
