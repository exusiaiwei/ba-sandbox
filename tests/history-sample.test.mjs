import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveConfig } from "vite";
import { bindLocalUnits } from "../src/environment.ts";
import { parsePlan, serializePlan } from "../src/plan-document.ts";
import { previewPlan } from "../src/plan-migration.ts";
import { bindReplayScene, rebindReplayUnits } from "../src/replay-binding.ts";
import { decodeReplayRaw, peekReplayZip } from "../src/replay-raw.ts";
import { trackUnitDef } from "../src/replay.ts";
import { createUnitCatalog } from "../src/units.ts";
import { clip, fixture, siteTable } from "./history-fixture.mjs";

const map = JSON.parse(readFileSync(new URL("../public/maps/black-coast/map.json", import.meta.url)));
const config = await resolveConfig({ configLoader: "native" }, "build");
const site = {
  ...JSON.parse(config.define.__SITE_ENVIRONMENT__), envId: "site", source: "site",
  catalog: createUnitCatalog(siteTable), maps: [map], capabilities: { replay: true },
};
const { bytes, plan, manifest } = fixture(site.mapRevisions[map.slug]);
const local = await bindLocalUnits(site, Uint8Array.from(bytes).buffer);
const source = manifest.commit ? "9d46727" : "无历史对象，合成表";

test("历史样本导出只写仓库外新目录，缺少历史对象时停止", t => {
  const parent = mkdtempSync(join(tmpdir(), "ba-history-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const dir = join(parent, "export");
  const run = path => spawnSync(process.execPath, ["--experimental-strip-types", "scripts/history-sample.mjs", path]);
  assert.match(run("public/units.json").stderr.toString(), /样本请保存到仓库外/);
  const first = run(dir);
  if (!manifest.commit) {
    assert.notEqual(first.status, 0);
    assert.match(first.stderr.toString(), /需本地提交/);
    assert.throws(() => readFileSync(join(dir, "units.json")), { code: "ENOENT" });
    return;
  }
  assert.equal(first.status, 0, first.stderr.toString());
  assert.equal(manifest.count, 466);
  assert.equal(manifest.gameVersion, null);
  assert.equal(manifest.unitsRevision, "c73f0ff6373db40a");
  assert.deepEqual(manifest.capabilities, { unitLookup: true, migrationPreview: true, syntheticReplay: true,
    artillerySmoke: false, historicalRules: false, historicalDecoder: false, combat: false });
  assert.notEqual(run(dir).status, 0);
  assert.deepEqual(readFileSync(join(dir, "units.json")), bytes);
  assert.deepEqual(parsePlan(readFileSync(join(dir, "plan.json"), "utf8")), plan);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "manifest.json"))), manifest);
});

test(source + " · #57 两种迁移都保留 AT4CS-RS，缺表、错表、失效挂载或地图不符时保留原件", () => {
  const before = serializePlan(plan);
  assert.equal(plan.envId, null);
  assert.equal(local.gameVersion, "");
  assert.equal(local.unitsRevision, plan.unitsRevision);
  assert.equal(plan.mapRevisions[map.slug], site.mapRevisions[map.slug]);
  const alternate = site.catalog.resolve(57, { 814: 3346 });
  assert.deepEqual([alternate.cost, alternate.arm[0], alternate.weapons.at(-1).n], [60, 35, "M3 MAAWS"]);
  for (const mode of ["defaults", "preserve"]) {
    const options = { mode, source: local };
    const result = previewPlan(plan, site, options);
    assert.deepEqual(result.marks, plan.marks);
    assert.match(result.rows[0].detail, /60 → 50 点.*35 → 30.*保留 .*AT4CS-RS/);
    assert.equal(result.source.unitsRevision, local.unitsRevision);
    const missing = previewPlan(plan, site, { mode });
    assert.deepEqual(missing.marks, []);
    assert.deepEqual(missing.unresolved[0].mark, plan.marks[0]);
    assert.throws(() => previewPlan(plan, site, { mode, source: site }), /原版本不符/);
    const invalid = { ...plan, marks: [{ ...plan.marks[0], mods: { 814: 3346 } }] };
    assert.match(previewPlan(invalid, site, options).unresolved[0].reason, /814.*3346/);
    const changed = { ...plan, mapRevisions: { [map.slug]: "different" } };
    assert.match(previewPlan(changed, site, options).unresolved[0].reason, /地图版本/);
  }
  assert.equal(serializePlan(plan), before);
});

test(source + " · 原始轨迹复用，私看换表后仅按当前表推算炮击烟幕，返回站点恢复", async () => {
  const { zip, header } = await peekReplayZip(Uint8Array.from(readFileSync(clip)).buffer);
  const raw = await decodeReplayRaw(zip, header);
  const weaponSlot = Number(Object.keys(siteTable.artillerySmoke)[0]);
  raw.smokeEvents.push({ source: "arty", team: 0, x: 100, z: 100, pitchDeg: 40,
    shot: { t: 10, shooterNetId: 11, weaponSlot, gx: 300, gz: 500 } });
  const a = bindReplayScene(raw, site, map, true);
  const b = rebindReplayUnits(a, local);
  const c = rebindReplayUnits(b, site);
  assert.equal(b.raw, raw);
  assert.equal(b.map, a.map);
  assert.equal(b.environment.rules, a.environment.rules);
  assert.equal(b.parsed.unitByNetId.get(11).x, a.parsed.unitByNetId.get(11).x);
  function observe(binding) {
    const squad = binding.parsed.unitByNetId.get(11);
    return [squad.cost, squad.maxHp, trackUnitDef(squad).weapons.at(-1).n, binding.parsed.stats.artySmokes];
  }
  assert.deepEqual(observe(a), [50, 30, "AT4CS-RS", 1]);
  assert.deepEqual(observe(b), [60, 35, "AT4CS-RS", 0]);
  assert.deepEqual(observe(c), observe(a));
  assert.throws(() => rebindReplayUnits(a, { ...local, mapRevisions: { [map.slug]: "different" } }), /地图/);
});
