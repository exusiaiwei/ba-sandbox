import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import siteConfig from "../vite.config.ts";
import { validateUnitData } from "../src/catalog-validation.ts";
import { createUnitCatalog } from "../src/units.ts";
import { createVisionRules, FOREST, HeightField } from "../src/heightfield.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { bindReplay, computeTeamSpotted, trackUnitDef } from "../src/replay.ts";
import { bindCombat } from "./binding.ts";
import { configuredCard, readCatalog } from "./catalog.ts";
import { Encounter } from "./engine/engagement.ts";
import { makeGrid } from "../src/navigation.ts";
import { BuildingIndex, readBuildings } from "../src/buildings.ts";
import { createSession, deployment } from "./session.ts";

const manifest = JSON.parse(siteConfig().define.__SITE_ENVIRONMENT__);
const table = validateUnitData(JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))));
const data = new Uint8Array(readFileSync(new URL("./data/cards.json", import.meta.url))).buffer;
const catalog = createUnitCatalog(table);
const base = Object.freeze({
  ...manifest, envId: "test", source: "site", catalog,
  capabilities: Object.freeze({ planning: true, replay: true, combat: false }),
});
const open = (env = base, bytes = data, rules = base.rules) => bindCombat(env, bytes, rules);
const { environment, cards } = await open();

test("只给已匹配的独立推演环境启用战斗，规划与回放保留原目录", () => {
  assert.notEqual(environment, base);
  assert.equal(environment.envId, base.envId);
  assert.equal(environment.catalog, catalog);
  assert.deepEqual(environment.capabilities, { planning: true, replay: true, combat: true });
  assert.equal(base.capabilities.combat, false);
  assert.ok(Object.isFrozen(environment) && Object.isFrozen(environment.capabilities));
  assert.equal(cards.size, table.units.filter(u => !u.hidden).length);
});

test("拒绝版本、规则、地形参数和同 ID 的旧改装，不改规划能力", async () => {
  const rules = createVisionRules({ forestCover: 4 });
  const changed = structuredClone(table);
  changed.units.find(u => u.id === 57).mods[0].def = 3346;
  for (const [patch, match] of [
    [{ source: "local" }, /本机/], [{ channel: "local" }, /游戏版本/],
    [{ gameVersion: "1.5.0.2" }, /游戏版本/], [{ unitsRevision: "0000000000000000" }, /单位表/],
    [{ catalog: createUnitCatalog(changed) }, /改装/],
    [{ rulesId: "unknown" }, /视野规则/], [{ rulesRevision: "0000000000000000" }, /视野规则/],
    [{ rules }, /视野参数/],
  ]) await assert.rejects(open({ ...base, ...patch }), match);
  await assert.rejects(open(base, data, rules), /视野参数/);
  await assert.rejects(open(base, new ArrayBuffer(0)), /战斗卡内容/);
  // A stale or edited gun can retain the pack's original units SHA-256.
  const pack = JSON.parse(new TextDecoder().decode(data));
  pack.guns[0].damage++;
  await assert.rejects(open(base, new TextEncoder().encode(JSON.stringify(pack) + "\n").buffer), /战斗卡内容/);
  assert.deepEqual(base.capabilities, { planning: true, replay: true, combat: false });
  assert.equal(base.catalog.resolve(57, { 814: 3346 }).weapons.at(-1).n, "M3 MAAWS");
});

test("目录装配核对槽位、默认选项、配置行、枪械索引及同弹种不同武器", () => {
  const pack = JSON.parse(new TextDecoder().decode(data));
  const index = pack.units.findIndex(u => u.base.id === 57);
  function altered(change) {
    const units = [...pack.units];
    units[index] = structuredClone(units[index]);
    change(units[index]);
    return readCatalog({ ...pack, units }, catalog);
  }
  assert.throws(() => altered(u => u.slots[0] = [814, 3346, 3345]), /改装槽/);
  assert.throws(() => altered(u => u.rows[1] = -1), /配置表/);
  assert.throws(() => altered(u => u.variants[1].guns[0] = -1), /配置表/);
  assert.throws(() => altered(u => u.base.cost++), /单位配置/);
  const old = altered(u => u.variants[1].guns = u.base.guns);
  assert.throws(() => configuredCard(old.get(57), { 814: 3346 }), /单位配置/);
  for (const mods of [null, [], false, { 814: "3346" }, { 814: 0 }, { 815: 3346 }])
    assert.equal(configuredCard(cards.get(57), mods), undefined);
});

const grid = { w: 1100, h: 12, px: 1 };
const n = grid.w * grid.h;
const slug = "sample";
function flat() {
  return {
    info: { size: [grid.w, grid.h], slug, height: grid, landcover: grid },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  };
}
function mark(id, unitId, x, mods) {
  return { id, unitId, mods, type: "unit", pts: [[x, 6]], map: slug, color: id === "a" ? "own" : "enemy", at: 1 };
}

function comparison(marks, forest = false, firing = false) {
  const map = flat();
  if (forest) map.landcover[6 * grid.w + Math.floor(marks[1].pts[0][0])] = FOREST;
  const hf = new HeightField(map, base.rules);
  const plan = createPlanningSession({
    id: "p", environment: { ...base, mapRevisions: { [slug]: "sample" } }, map, mapRevision: "sample", marks,
  });
  const replay = bindReplay({
    header: { durationMs: 1000, clientVersion: base.gameVersion },
    players: [], caps: [], buildingDestroys: [], shots: [], smokeEvents: [], missiles: [], supplies: [],
    econ: [], vpScores: [], phaseScores: [], phaseEndsMs: [],
    units: marks.map(({ unitId, mods, pts }, team) => ({
      unitId, team, netId: team + 1, optionIds: Object.values(mods ?? {}), garrison: [], d4Ms: -1,
      x: [pts[0][0]], z: [grid.h - pts[0][1]],
    })),
  }, catalog, grid.h);
  const frame = {
    units: replay.units.map(track => ({ track, x: track.x[0], y: track.y[0], elev: 0, firing: !!track.team && firing })),
    supplies: [],
  };
  const { start, skipped } = deployment(marks, cards, { ...grid, cells: new Uint8Array(n) });
  assert.deepEqual(skipped, []);
  const sim = new Encounter(hf, start);
  const [a, b] = sim.units;
  if (firing) b.flash = hf.rules.firingReveal;
  return { plan, frame, sim, a, b, hf };
}

test("同一班组的默认和 MAAWS 配置在规划、录像和部署中一致", () => {
  for (const [option, weapon] of [[3345, "AT4CS-RS"], [3346, "M3 MAAWS"]]) {
    const { plan, frame, b } = comparison([mark("a", 238, 10), mark("b", 57, 300, { 814: option })]);
    const planned = plan.query({ type: "unit", id: "b" });
    const recorded = frame.units[1].track;
    assert.deepEqual(trackUnitDef(recorded), planned);
    assert.deepEqual(recorded.mods, b.card.mods);
    assert.deepEqual([recorded.cost, recorded.maxHp], [b.card.cost, b.card.hp]);
    assert.deepEqual([planned.name, planned.men, ...planned.vision, planned.stealth],
      [b.card.name, b.card.roster.length, b.card.optics, b.card.lowOptics, b.card.highOptics, b.card.stealth]);
    assert.equal(planned.weapons.at(-1).n, weapon);
    assert.equal(b.card.guns.at(-1).name, weapon);
  }
});

test("1400 m 观瞄对 0.8 隐蔽，三种场景共享开阔地、林地和等量开火暴露的名义距离", () => {
  for (const [forest, firing, meters] of [[false, false, 1120], [true, false, 560], [false, true, 1680]]) {
    for (const delta of [-2, 2]) {
      const { plan, sim, hf, frame, a, b } = comparison(
        [mark("a", 238, 10), mark("b", 237, 10 + meters / 2 + delta)], forest, firing);
      const result = plan.query({ type: "visibility", from: "a", to: "b", firing });
      assert.ok(Math.abs(result.range * 2 - meters) < 1e-8);
      assert.equal(sim.nominalRange(a, b), result.range);
      const spotted = () => computeTeamSpotted(frame, 0, hf, {}).spottedUnits.has(2);
      assert.deepEqual([result.detected, sim.detects(a, b), spotted()], Array(3).fill(delta < 0));
      if (delta < 0) {
        // Replay exposes a predicate. Probe the exact limit independently of
        // the metre sampling and rounding of the real line of sight above.
        hf.lineOfSight = () => ({ visible: true, requiredOptics: result.range });
        assert.equal(spotted(), true);
        hf.lineOfSight = () => ({ visible: true, requiredOptics: result.range + 1e-8 });
        assert.equal(spotted(), false);
      }
    }
  }
});

test("推演保留雷达高低空倍率、观瞄损伤、驻楼掩护、连续开火和零视野", () => {
  const hf = new HeightField(flat(), createVisionRules({ minDetectDist: 60, buildingCover: 4 }));
  const sim = new Encounter(hf, [94, 8, 283, 57].map((id, i) => ({
    id: String(i), team: i ? "B" : "A", card: cards.get(id), pos: [50 + 10 * i, 6], heading: 0,
  })));
  const [aa, heli, plane, squad] = sim.units;
  aa.radar = true;
  assert.equal(sim.nominalRange(aa, heli), 1600);
  assert.equal(sim.nominalRange(aa, plane), 2000);
  assert.equal(sim.nominalRange(plane, aa), 0);
  aa.parts.levels["观瞄"] = 1;
  assert.equal(sim.nominalRange(aa, plane), 1320);
  sim.infantry.building = u => u === squad ? {} : undefined;
  assert.equal(sim.nominalRange(aa, squad), 60);
  aa.parts.levels["观瞄"] = 0;
  squad.flash = 1.25;
  assert.equal(sim.nominalRange(aa, squad), 500 * (0.571 * 1.25 / 4));
  sim.infantry.building = () => undefined;
  squad.flash = 4;
  assert.equal(sim.nominalRange(aa, squad), 750);
});

test("复原和拆楼后，部署与规划按现场状态判断入驻，保留原观察点和显式楼外标记", () => {
  const map = flat();
  map.info.buildings = { count: 1, types: [
    { name: "shed", boxes: [[0, 5, 0, 15, 5, 4]], eye: 4, ruinH: 1.5 },
  ] };
  for (let y = 2; y < 10; y++) map.building.fill(10, y * grid.w + 485, y * grid.w + 515);
  const buildingData = Float32Array.of(500, 6, 0, 0, 1, 1, 1, 0).buffer;
  const hf = new HeightField(map, base.rules);
  const index = new BuildingIndex(readBuildings(map.info, buildingData), hf);
  const order = { type: "toggleRubble", point: [500, 6], at: 2, by: "me", id: "r1" };
  const plan = createPlanningSession({
    id: "p", environment: { ...base, mapRevisions: { [slug]: "sample" } }, map, buildingData,
    mapRevision: "sample", marks: [mark("a", 235, 250), mark("b", 57, 480)],
  });
  const check = (collapsed, inside) => {
    const { footprints, sig } = index.setDestroyed(collapsed ? [0] : []);
    hf.setRubble(footprints, sig);
    const nav = makeGrid(grid, map.landcover, map.building, [], (x, y) => hf.building(x, y));
    const marks = plan.observe().marks;
    const { start, skipped } = deployment(marks, cards, nav, p => index.garrisonAt(...p));
    assert.deepEqual(skipped, []);
    const session = createSession(hf, start);
    const [a, b] = session.field;
    const result = plan.query({ type: "visibility", from: "a", to: "b" });
    assert.equal(!!session.houses.current(b), inside);
    assert.deepEqual(b.pos, marks[1].pts[0]);
    assert.equal(session.sim.nominalRange(a, b), result.range);
    assert.equal(session.sim.detects(a, b), result.detected);
    assert.equal(result.detected, !inside);
    session.close();
  };
  assert.ok(plan.execute(order));
  check(true, false);
  assert.ok(plan.execute({ type: "undo" }));
  check(false, true);
  assert.ok(plan.execute({ type: "update", id: "b", patch: { garrison: false } }));
  check(false, false);
  assert.ok(plan.execute({ type: "garrison", unitId: "b", buildingId: 0 }));
  assert.ok(plan.observe().marks[1].roof > 0);
  assert.ok(plan.execute(order));
  check(true, false);
});
