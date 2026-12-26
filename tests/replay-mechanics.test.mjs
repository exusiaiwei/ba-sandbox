import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const mechanics = await vite.ssrLoadModule("/src/replay-mechanics.ts");
const heightfield = await vite.ssrLoadModule("/src/heightfield.ts");
const replayModule = await vite.ssrLoadModule("/src/replay.ts");

const db = JSON.parse(readFileSync(new URL("../public/fa/units.json", import.meta.url), "utf8"));
const rules = db.mechanics;
const profile = rules.detection;

test("FA 距离方程符合运行时样本，地面 cap 在原生距离之后应用", () => {
  const spot = (...args) => mechanics.faSpotRange(profile, ...args);
  assert.equal(profile.version, db.modVersion);
  assert.equal(spot(800, 1, 1, 1.2, 1), 960);
  assert.equal(spot(800, 1, 1, 2.2, 1), 1075);
  assert.ok(Math.abs(spot(800, 0.5, 1, 2.2, 1) - 880) < 0.001);
  assert.ok(Math.abs(spot(1050, 0.571, 1, 2.2, 3) - 439.67) < 0.001);
  assert.equal(spot(2500, 1, 1, 1.2, 1, false), 3000);
  assert.equal(spot(2500, 1, 1, 1.2, 1), 1300);
  assert.equal(spot(1250, 1, 1, 1.2, 1), 1500);
  assert.equal(spot(550, 0.5, 2, 2.2, 3.5), 550 * (1.1 / 3.5));
  assert.equal(spot(550, 1, 2.2, 1.2, 1), 825);
  assert.equal(spot(550, 1, 2.2, 1.2, 1, false), 1210);
  assert.equal(spot(0, 1, 1, 1, 1), 0);
});

test("FA 逐发火光按底盘和弹药解析，按秒衰减，重复采样和倒拖均稳定", () => {
  const state = { equipment: {}, shots: [] };
  const flash = time => mechanics.flashAt(profile, mechanics.lastAt(state.shots, time), time);
  mechanics.recordFaShot(rules, state, 10, 19, 100);
  mechanics.recordFaShot(rules, state, 10, 19, 200);
  mechanics.recordFaShot(rules, state, 10, 20, 1100);
  assert.equal(flash(99), 1);
  assert.equal(flash(100), 1.3);
  assert.ok(Math.abs(flash(1000) - 1.45) < 1e-6);
  assert.equal(flash(1100), 2.2);
  assert.equal(flash(10100), 1);
  assert.equal(flash(100), 1.3);
  const replacement = { equipment: { replacement: 21 }, shots: [] };
  mechanics.recordFaShot(rules, replacement, 10, 19, 100);
  assert.equal(replacement.shots[0].flash, 1.4);
});

test("FA 改装雷达、直升机档位、豁免弹药和单选烟幕均取当前配置", () => {
  const def = db.units.find(u => u.id === 508);
  assert.equal(mechanics.faEquipment(rules, 508, [], def).radar, 58);
  const equipment = mechanics.faEquipment(rules, 508, [2191], def);
  assert.equal(equipment.radar, 123);
  const state = { equipment, radar: [{ t: 50, active: true }, { t: 100, active: false }] };
  const radar = mechanics.activeRadar(rules, state, 50);
  assert.deepEqual(mechanics.faOptics(rules, def, radar), { low: 3200, high: 2000, heli: 2000 });
  assert.equal(mechanics.activeRadar(rules, state, 100), undefined);
  assert.equal(mechanics.activeRadar(rules, state, 49), undefined);
  assert.deepEqual(mechanics.faWeaponRange(rules, { ammoId: 20, r: [0, 1100, 1000] }, radar),
    { low: 2200, high: 3000, heli: 1375 });
  assert.deepEqual(mechanics.faWeaponRange(rules, { ammoId: 19, r: [500, 0, 0] }, radar),
    { low: 0, high: 0, heli: 400 });
  for (const id of [902, 1309, 1411, 1413]) {
    assert.equal(mechanics.faEquipment(rules, id, [], db.units.find(u => u.id === id)).smoke, 2000194);
  }
});

test("FA 林地阻光与 BA 原版公式各自保持其机制参数", () => {
  assert.equal(heightfield.forestTotalCost(70, -7_000_000, 100_000), 70);
  assert.equal(heightfield.forestTotalCost(71, -7_000_000, 100_000), 100070);
  assert.equal(heightfield.forestTotalCost(30, -7_000_000, 100_000), 30);
  assert.equal(heightfield.forestTotalCost(30), 61.5);
  assert.equal(heightfield.forestTotalCost(71), 1014.75);
});

test("FA 旧版 Z-10K 选项保留实录挂载、成本与弹药身份", () => {
  const def = db.units.find(u => u.id === 913);
  const old = db.mechanics.optionMigration[24493] ?? 24493;
  const mods = new Map(def.mods.map(m => [m.id, new Set(m.opts.map(o => o.id))]));
  assert.ok(mods.get(2017056).has(old));
  const loadout = def.mods.find(m => m.id === 2017056).opts.find(o => o.id === old);
  assert.equal(loadout.c, 115);
  assert.equal(def.cost - 75 + loadout.c, 235);
  assert.deepEqual(loadout.w.map(w => [w.a, w.ammoId]), [["AKD-10", 2017053], ["PL-5E", 2017060]]);
  assert.equal(mechanics.faEquipment(rules, 913, [old], def).radar, undefined);
});

test("FA 任务按场景或唯一完整 UID 集选权重，赛制开关与争夺状态逐 tick 生效", () => {
  const config = structuredClone(rules.conquest);
  config.openingDelaySeconds = 60;
  config.tickSeconds = 30;
  config.scoreLimit = 99;
  config.destructionRate = 0;
  const zones = new Set(Object.keys(config.weights[0]).map(Number));
  assert.strictEqual(mechanics.faZoneWeights(config, Object.keys(config.scenarios)[0], new Set()), config.weights[0]);
  const key = Object.keys(config.scenarios)[0];
  assert.strictEqual(mechanics.faZoneWeights(config, "online scenario", new Set(zones)), config.weights[0]);
  assert.equal(mechanics.faZoneWeights(config, "missing", new Set([999999])), undefined);

  const events = [
    { t: 10, zoneId: 21, owner: 0 },
    { t: 10, zoneId: 22, owner: 1 },
    { t: 70000, zoneId: 21, owner: 1 },
    { t: 80000, zoneId: 22, owner: -1 },
  ];
  const input = { scenario: key, weights: { 21: 4, 22: 2 }, events, kills: [], start: 0, end: 120000, duration: 120, teamSize: 1 };
  assert.deepEqual(mechanics.faConquestScores(config, input), [
    { t: 0, alpha: 0, bravo: 0 }, { t: 60000, alpha: 2, bravo: 0 },
    { t: 90000, alpha: 2, bravo: 4 }, { t: 120000, alpha: 2, bravo: 8 },
  ]);

  config.scoring = "per_team";
  assert.deepEqual(mechanics.faConquestScores(config, { ...input, contested: id => id === 21 }).at(-1),
    { t: 60000, alpha: 0, bravo: 2 });
  config.ending = "time_limit";
  assert.equal(mechanics.faConquestScores(config, { ...input, duration: 60, end: 120000 }).at(-1).t, 60000);
  assert.deepEqual(mechanics.faConquestScores(config, { ...input, weights: undefined }), [{ t: 0, alpha: 0, bravo: 0 }]);
});

test("FA 摧毁窗口用战损价值和收入按四舍五入十分点累计", () => {
  const config = structuredClone(rules.conquest);
  config.openingDelaySeconds = 30;
  config.tickSeconds = 30;
  config.destructionWindowSeconds = 30;
  config.destructionRate = 0.07;
  config.startingPoints = 1500;
  config.incomePerMinute = 200;
  config.scoring = "per_team";
  const victim = { t: 20000, victimTeam: 1, victimCost: 4000 };
  const input = { scenario: "test", weights: { 1: 50 }, events: [{ t: 1, zoneId: 1, owner: 0 }], kills: [victim],
    start: 0, end: 60000, duration: 60, teamSize: 1 };
  const scores = mechanics.faConquestScores(config, input);
  assert.deepEqual(scores, [
    { t: 0, alpha: 0, bravo: 0 }, { t: 30000, alpha: 54, bravo: 0 }, { t: 60000, alpha: 113, bravo: 0 },
  ]);
  assert.deepEqual(mechanics.faConquestScores(config, { ...input, match: { destruction: [{ t: 30, a: 35, b: 0 }] } }),
    [{ t: 0, alpha: 0, bravo: 0 }, { t: 30000, alpha: 54, bravo: 0 }, { t: 60000, alpha: 112, bravo: 0 }]);
});

test("FA 实录附加记录必须是当前 fight 的有效结构，损坏和异局均跳过", () => {
  assert.equal(mechanics.validFaMatch({ fight: 100, alpha: 304, bravo: 0 }, 100), true);
  assert.equal(mechanics.validFaMatch({ fight: 101, alpha: 304, bravo: 0 }, 100), false);
  assert.equal(mechanics.validFaMatch({ fight: 100, alpha: -1, bravo: 0 }, 100), false);
  assert.equal(mechanics.validFaMatch({ fight: 100, alpha: 0, bravo: 0, destruction: null }, 100), true);
  assert.equal(mechanics.validFaMatch({ fight: 100, alpha: 0, bravo: 0, destruction: [{ t: -1, a: 1, b: 0 }] }, 100), false);
  assert.equal(mechanics.validFaMatch({}, 100), false);
});

test("FA 高低空档有过渡滞回，显式档位覆盖机高推断并支持回拖", () => {
  const hf = { ground: () => 0 };
  const track = {
    t: Uint32Array.from([0, 1000, 2000, 3000]), x: Uint32Array.from([0, 0, 0, 0]),
    y: Uint32Array.from([0, 0, 0, 0]), elev: Float32Array.from([250, 210, 210, 180]), fa: { lowAltitude: [] },
  };
  const high = (t, altitude) => replayModule.faHighPlane(track, altitude, t, hf);
  assert.equal(high(1500, 210), true);
  assert.equal(high(2500, 210), true);
  assert.equal(high(3000, 180), false);
  track.fa.lowAltitude.push({ t: 0, active: true }, { t: 1000, active: false }, { t: 2000, active: true });
  assert.equal(high(500, 250), false);
  assert.equal(high(1500, 210), true);
  assert.equal(high(2500, 210), false);
  assert.equal(high(1500, 210), true);
});
