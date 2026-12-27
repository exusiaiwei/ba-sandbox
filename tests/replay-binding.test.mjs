import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createUnitCatalog } from "../src/units.ts";
import { trackUnitDef } from "../src/replay.ts";
import { bindReplayScene, rebindReplayUnits, replayMap } from "../src/replay-binding.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { DEFAULT_VISION_RULES } from "../src/vision-rules.ts";

const map = { slug: "delta", name: "Delta", size: [10, 10], caps: [],
  height: { w: 10, h: 10, px: 1 }, landcover: { w: 10, h: 10, px: 1 } };
const data = { info: map, height: new Float32Array(100), building: new Float32Array(100), landcover: new Uint8Array(100) };
const recording = {
  header: { durationMs: 2000, mapSceneName: "Delta", mapName: "Delta" },
  players: new Map(), missiles: [], shots: [], smokeEvents: [], caps: [], buildingDestroys: [],
  supplies: [], econ: new Map(), vpScores: [], phaseScores: [], phaseEndsMs: [],
  units: [{ netId: 1, unitId: 57, spawnMs: 0, d4Ms: -1, cost: 0, maxHp: 0, optionIds: [9],
    t: Uint32Array.of(0), x: Float32Array.of(2), z: Float32Array.of(1), yaw: Float32Array.of(0),
    elev: Float32Array.of(0), garrison: [], team: 0 }],
};
function env(source, units) {
  return { envId: source, replayEnvId: source + "-replay", source, maps: [map, { ...map, slug: "coast", name: "Coast" }], mapRevisions: { delta: "D", coast: "C" },
    capabilities: { replay: true, planning: true }, rules: DEFAULT_VISION_RULES, rulesRevision: "R",
    decoderId: "ba-replay/1", decoderRevision: "D", catalog: createUnitCatalog({ units, specs: [] }) };
}
const site = env("site", [{ id: 57, name: "A", cost: 50, vision: [400, 0, 0], speed: [20, 20], arm: [30, 0, 0], weapons: [],
  mods: [{ id: 5, def: 8, opts: [{ id: 8, n: "default", c: 0 }, { id: 9, n: "upgrade", c: 10, rn: "A+" }] }] }]);
const local = env("local", [{ id: 57, name: "B", cost: 60, arm: [35, 0, 0] }]);

test("私看重用实录并切换同号单位，规划的改装和撤销保持独立", () => {
  const plan = createPlanningSession({ id: "p", environment: site, map: data, mapRevision: "D" });
  plan.execute({ type: "put", mark: { id: "t", type: "unit", pts: [[1, 1]], map: "delta",
    color: "own", at: 1, unitId: 57, mods: { 5: 9 } } });
  const state = plan.observe();
  assert.equal(state.environmentId, site.envId);
  const a = bindReplayScene(recording, site, map, true);
  const b = rebindReplayUnits(a, local);
  assert.equal(b.raw, a.raw);
  assert.equal(b.parsed.units[0].t, a.parsed.units[0].t);
  assert.equal(trackUnitDef(b.parsed.units[0]).name, "B");
  assert.equal(b.unmatchedLoadouts, 1);
  assert.equal(a.unmatchedLoadouts, 0);
  assert.equal(plan.query({ type: "unit", id: "t" }).name, "A+");
  assert.equal(trackUnitDef(rebindReplayUnits(b, site).parsed.units[0]).name, "A+");
  assert.deepEqual(plan.observe(), state);
  assert.equal(plan.execute({ type: "undo" }), true);
  assert.equal(plan.observe().marks.length, 0);
});

test("错误地图、错配修订、共享换表均被拒绝，缺失单位不会借用站点定义", () => {
  const a = bindReplayScene(recording, site, map, true);
  const unknown = rebindReplayUnits(a, env("local", []));
  assert.equal(unknown.missingUnits, 1);
  assert.equal(trackUnitDef(unknown.parsed.units[0]), undefined);
  assert.throws(() => replayMap({ mapSceneName: "Elsewhere" }, site), /无法确认/);
  assert.throws(() => replayMap({ mapSceneName: "Delta", mapName: "Coast" }, site), /冲突/);
  assert.throws(() => bindReplayScene(recording, site, { ...map, size: [1, 2] }, true), /坐标/);
  assert.throws(() => createPlanningSession({ id: "p", environment: site, map: data, mapRevision: "other" }), /修订/);
  for (const change of [{ rules: { ...local.rules, forestCover: 4 } }, { rulesRevision: "other" }, { decoderRevision: "other" }, { mapRevisions: { delta: "other" } }]) {
    assert.throws(() => rebindReplayUnits(a, { ...local, ...change }), /不能更换/);
  }
  assert.throws(() => bindReplayScene(recording, local, map, false), /共享回放/);
  const shared = bindReplayScene(recording, site, map, false);
  assert.equal(shared.raw, null);
  assert.throws(() => rebindReplayUnits(shared, local), /本机复盘/);
});

test("指定表共享需要完全匹配协商环境与地图，加入后不能单独换表", () => {
  const grant = { replayId: "session", envId: local.replayEnvId, mapSlug: map.slug, mapRevision: "D", fileId: "recording" };
  for (const envId of [local.envId, "another-calculation"]) {
    assert.throws(() => bindReplayScene(recording, local, map, false, { ...grant, envId }), /不匹配/);
  }
  const shared = bindReplayScene(recording, local, map, false, grant);
  assert.equal(trackUnitDef(shared.parsed.units[0]).name, "B");
  assert.equal(shared.raw, null);
  assert.throws(() => rebindReplayUnits(shared, site), /本机复盘/);
  assert.throws(() => bindReplayScene(recording, site, map, false, grant), /不匹配/);
  assert.throws(() => bindReplayScene(recording, local, map, false, { ...grant, mapRevision: "other" }), /不匹配/);
});

test("扩展录像与原版使用同图同单位时保留声明，选图与直接绑定均拒绝静默回退", async () => {
  const { readFileSync } = await import("node:fs");
  const { peekReplayZip, decodeReplayRaw, bindReplay } = await import("../src/replay.ts");
  const fixture = readFileSync(new URL("./fixtures/black-coast.synthetic.replay.zip", import.meta.url));
  // 替换合成样本的未压缩元数据，保持字节长度与目录中其他记录的位置。
  const start = fixture.indexOf('{"mapSceneName"'), end = fixture.indexOf("}", start) + 1;
  assert.ok(start > 0 && end > start);
  for (const marker of [{ modName: "Example", modVersion: "0.9" }, { ModVersion: "1" }]) {
    const bytes = Uint8Array.from(fixture);
    const json = JSON.stringify({ mapSceneName: "Delta", ...marker });
    assert.ok(json.length <= end - start);
    bytes.set(Buffer.from(json.padEnd(end - start)), start);
    const { header, zip } = await peekReplayZip(bytes.buffer);
    assert.equal(header.modVersion, marker.modVersion ?? marker.ModVersion);
    assert.throws(() => replayMap(header, site), /扩展/);
    const raw = await decodeReplayRaw(zip, header);
    assert.throws(() => bindReplayScene(raw, local, map, true), /扩展/);
    assert.throws(() => bindReplay(raw, site.catalog, 10), /扩展/);
  }
});

test("真实地图索引只按完整名称和已登记别名绑定录像", () => {
  const maps = JSON.parse(readFileSync("public/maps/index.json", "utf8"));
  const catalog = { ...site, maps, mapRevisions: Object.fromEntries(maps.map(m => [m.slug, "r"])) };
  for (const mapSceneName of ["Rotterdam", "Riverdale", "Coast2027"]) {
    assert.throws(() => replayMap({ mapSceneName }, catalog), /无法确认/);
  }
  for (const m of maps) {
    assert.equal(replayMap({ mapName: m.name }, catalog).slug, m.slug);
    if (m.scene) assert.equal(replayMap({ mapSceneName: m.scene }, catalog).slug, m.slug);
  }
  assert.equal(replayMap({ mapSceneName: "LeninPowerPlant" }, catalog).slug, "nuclear-lenin");
});

test("同版站点能识别实录中的机组，不占规划目录，不覆盖已有定义，也不借给其他环境", () => {
  const ids = [322, 323, 324, 325, 326, 327];
  const raw = { ...recording, units: ids.map(unitId => ({ ...recording.units[0], unitId, netId: unitId, optionIds: [] })) };
  const catalog = createUnitCatalog({ gameVersion: "1.5.0.1", specs: [], units: [{ id: 322, name: "Override" }] });
  for (const privateOnly of [true, false]) {
    const link = bindReplayScene(raw, { ...site, catalog }, map, privateOnly);
    assert.equal(link.missingUnits, 0);
    assert.equal(trackUnitDef(link.parsed.units[0]).name, "Override");
    assert.equal(trackUnitDef(link.parsed.units[1]).name, "Pilots");
    assert.equal(catalog.unitDef(323), undefined);
  }
  assert.equal(bindReplayScene(raw, { ...local, catalog }, map, true).missingUnits, 5);
  assert.equal(bindReplayScene(raw, site, map, true).missingUnits, 6);
});

test("可独立点亮的弹种与雷达只绑定站点目录，不借给同号本机表", () => {
  const catalog = createUnitCatalog(JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))));
  const raw = structuredClone(recording);
  raw.units[0].unitId = 251;
  raw.missiles = [315, 34, 263].map(ammoId => ({ ammoId, z: Float32Array.of(1) }));
  const siteBinding = bindReplayScene(raw, { ...site, catalog }, map, true);
  assert.deepEqual(siteBinding.parsed.missiles.map(m => m.band), ["low", "high", undefined]);
  assert.deepEqual(siteBinding.parsed.units[0].radar, [1, 2, 5000]);
  const privateBinding = rebindReplayUnits(siteBinding, { ...local, catalog });
  assert.equal(privateBinding.parsed.units[0].radar, undefined);
  assert.ok(privateBinding.parsed.missiles.every(m => !m.band));
});
