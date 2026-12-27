import assert from "node:assert/strict";
import { test } from "node:test";
import { HeightField } from "../src/heightfield.ts";
import { createUnitCatalog } from "../src/units.ts";
import { bindReplay, computeTeamSpotted, matchReplayMap, sampleReplayFrame } from "../src/replay.ts";
import { impactTrack } from "../src/replay-impacts.ts";
import { createReplayTimeline } from "../src/replay-timeline.ts";

const grid = { w: 1100, h: 12, px: 1 };

function terrain() {
  const size = grid.w * grid.h;
  return new HeightField({
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(size), building: new Float32Array(size), landcover: new Uint8Array(size),
  });
}

function recording() {
  const units = [[10, 10], [1055, 1065]].map((x, team) => ({
    netId: team + 1, unitId: 7, team, clientId: team + 1, optionIds: [], garrison: [], spawnMs: 0, d4Ms: -1,
    t: Uint32Array.of(0, 2000), x: Float32Array.from(x), z: Float32Array.of(6, 6),
    elev: Float32Array.of(0, 0), yaw: Float32Array.of(0, 0),
  }));
  return {
    header: { durationMs: 40000 }, players: new Map(), units, missiles: [], shots: [],
    supplies: [], smokeEvents: [], caps: [], buildingDestroys: [], econ: new Map(),
    vpScores: [], phaseScores: [], phaseEndsMs: [],
  };
}

function bind(raw, optics = 1050) {
  const units = [{ id: 7, type: "Vehicle", stealth: 1, h: 2, vision: [optics, 0, 0] }];
  return bindReplay(raw, createUnitCatalog({ units, specs: [] }), grid.h);
}

const empty = {
  garrisonAt: () => null,
  findBuilding: () => null,
  setDestroyed: () => ({ sig: "", footprints: [], changed: false }),
};

test("2090 → 2110 米，连续播放、直跳、回拖、切阵营与单帧判定一致", () => {
  const replay = bind(recording());
  const hf = terrain();
  const timeline = createReplayTimeline(replay, hf, empty);
  const direct = timeline.query(2000, 0);
  assert.deepEqual([...direct.spottedUnits], []);
  assert.deepEqual([...timeline.spotted(0, 0).spottedUnits], [2]);
  for (let t = 0; t <= 2000; t += 50) {
    const expected = computeTeamSpotted(sampleReplayFrame(replay, t), 0, hf, empty);
    assert.deepEqual(timeline.spotted(t, 0), expected);
  }
  assert.deepEqual(timeline.query(2000, 0), direct);
  timeline.sample(5000);
  assert.deepEqual([...timeline.query(0, 1).spottedUnits], [1]);
  timeline.query(2000, 1);
  assert.deepEqual(timeline.query(2000, 0), direct);
  assert.equal(timeline.sample(-1).tMs, 0);
  assert.equal(timeline.sample(41000).tMs, 40000);
  assert.throws(() => timeline.sample(NaN), RangeError);
});

test("烟幕与废墟按事件时刻恢复，含同刻拆楼、烟幕结束边界和补给视野", () => {
  const hf = terrain();
  const raw = recording();
  raw.supplies.push({
    netId: 3, team: 1, spawnMs: 0, despawnMs: 40000,
    x: 800, z: 6, initialPoints: 50, ptT: new Uint32Array(), ptV: new Float32Array(),
  });
  raw.smokeEvents.push({ source: "unit", t: 1000, x: 400, z: 6, unitNetId: 1, team: 0 });
  for (const bldHash of [1, 2]) raw.buildingDestroys.push({ t: 500, bldHash, killerNetId: 1 });
  raw.shots.push({ t: 400, shooterNetId: 1, gx: 300, gz: 6, weaponSlot: 11, targetNetId: 0 });

  hf.data.building[6 * grid.w + 300] = 15;
  const wall = { wx: 300, wz: 6, c: 1, s: 0, hx: 1, hz: 1, shape: "box" };
  let matches = 0, installs = 0;
  let sig = "";
  const scene = {
    ...empty,
    findBuilding(x, y, radius, opts) {
      matches++;
      assert.deepEqual([x, y, radius, opts.includeDestroyed], [300, 6, 180, true]);
      if (!opts.exclude.has(7)) return { idx: 7, x: 305, y: 7 };
      return opts.includeNonEnterable ? { idx: 12 } : null;
    },
    setDestroyed(ids) {
      installs++;
      const next = [...ids].join(",");
      const changed = next !== sig;
      sig = next;
      return { changed, sig, footprints: sig ? [wall] : [] };
    },
  };
  const timeline = createReplayTimeline(bind(raw, 1200), hf, scene);
  const visible = t => {
    const { spottedUnits, spottedSupplies } = timeline.query(t, 0);
    return [[...spottedUnits], [...spottedSupplies]];
  };
  const hidden = [[], []], seen = [[2], [3]];
  assert.deepEqual(visible(499), hidden);
  const down = timeline.sample(500);
  assert.deepEqual(down.destroyedBuildings, [7, 12]);
  assert.ok(down.rubbleChanged);
  assert.deepEqual(down.collapses[0], { idx: 7, x: 305, y: 7, t: 500 });
  assert.deepEqual(visible(500), seen);
  assert.equal(timeline.sample(700).environmentChanged, false);
  assert.deepEqual(visible(1000), hidden);
  assert.equal(timeline.sample(1200).rubbleChanged, false);
  assert.deepEqual(visible(31000), hidden);
  assert.deepEqual(visible(31001), seen);
  assert.equal(installs, 2);
  assert.deepEqual(timeline.sample(499).collapses, []);
  assert.deepEqual(visible(499), hidden);
  assert.equal(hf.rubbleSignature, "");
  assert.equal(hf.smokePuffs.length, 0);
  assert.deepEqual(visible(500), seen);
  assert.deepEqual(visible(1000), hidden);
  assert.equal(hf.smokePuffs.length, 1);
  assert.equal(matches, 3); // 匹配一次，第二栋楼需要允许不可驻军的建筑
  assert.deepEqual(down.destroyedBuildings, [7, 12]);
});

test("按绑定、时刻和阵营隔离点亮缓存，清空调用方集合和切目录不影响原结果", t => {
  const raw = recording();
  const hf = terrain();
  const los = t.mock.method(hf, "lineOfSight");
  const a = createReplayTimeline(bind(raw), hf, empty);
  const b = createReplayTimeline(bind(raw, 1000), hf, empty);
  a.sample(0);
  a.spotted(0, 0).spottedUnits.clear();
  assert.deepEqual([...a.query(0, 0).spottedUnits], [2]);
  assert.equal(los.mock.callCount(), 1);
  assert.deepEqual([...a.spotted(0, 1).spottedUnits], [1]);
  assert.equal(los.mock.callCount(), 2);
  assert.deepEqual([...b.spotted(0, 0).spottedUnits], []);
  assert.deepEqual([...a.spotted(0, 0).spottedUnits], [2]);
  hf.setSmokes([{ x: 400, y: 6, r: 45 }]);
  assert.deepEqual([...a.spotted(0, 0).spottedUnits], [2]);
  assert.equal(hf.smokePuffs.length, 0);
});

test("同一张底图上两组烟幕事件的时间轴可反复交替", () => {
  const raw = recording();
  const hf = terrain();
  const a = createReplayTimeline(bind(raw), hf, empty);
  raw.smokeEvents.push({ source: "unit", t: 0, x: 400, z: 6, unitNetId: 1, team: 0 });
  const b = createReplayTimeline(bind(raw), hf, empty);
  for (const [timeline, seen] of [[a, true], [b, false], [a, true], [b, false]]) {
    assert.equal(timeline.query(0, 0).spottedUnits.has(2), seen);
    assert.equal(hf.smokePuffs.length, seen ? 0 : 1);
  }
});

test("只接受能唯一匹配的完整地图名或场景名", () => {
  const maps = Object.freeze([
    { name: "Tallinn Fortress", slug: "tallinn-fortress", scene: "TallinnFortress" },
    { name: "Cold Harbor", slug: "cold-harbor", scene: "TallinnHarbour" },
  ]);
  assert.equal(matchReplayMap({ mapName: "Tallinn" }, maps), null);
  assert.equal(matchReplayMap({ mapName: "Tallinn", mapSceneName: "TallinnHarbour" }, maps), maps[1]);
  assert.equal(matchReplayMap({ mapName: "Cold" }, maps), null);
  assert.equal(matchReplayMap({ mapName: "Cold", mapSceneName: "Fortress" }, maps), null);
});

test("独立点亮来袭弹，按静态高度档、雷达生效时间和三维距离裁切尾迹", () => {
  const hf = terrain();
  const raw = recording();
  raw.units[0].radarOrders = [{ t: 400, on: true }, { t: 8000, on: false }];
  raw.smokeEvents.push({ source: "unit", t: 0, x: 200, z: 6, unitNetId: 1, team: 0 });
  for (const [netId, ammoId, x, elev] of [[11, 1, 460, 2], [12, 2, 460, 2],
    [13, 1, 460, 280], [14, 3, 380, 2], [15, 2, 300, 2]]) {
    raw.missiles.push({
      netId, ammoId, shooterNetId: 2, team: 1, spawnMs: 0, despawnMs: 9000,
      t: Uint32Array.of(0, 1000), x: Float32Array.of(610, x),
      z: Float32Array.of(6, 6), elev: Float32Array.of(elev, elev),
    });
  }
  const catalog = createUnitCatalog({ units: [
    { id: 7, type: "Vehicle", stealth: 1, h: 2, vision: [1000, 400, 200] },
  ], specs: [] });
  const replay = bindReplay(raw, catalog, grid.h, [], {
    missileBand: id => ({ 1: "low", 2: "high" })[id],
    radars: new Map([[7, [1.25, 2, 5000]]]),
  });
  const tl = createReplayTimeline(replay, hf, empty);
  const at = t => tl.spotted(t, 0).spottedMissiles;
  assert.equal(at(5399).size, 0);
  const active = at(5400);
  assert.deepEqual([...active.keys()], [11, 15]);
  assert.ok(Math.abs(active.get(11) - 1 / 3) < 1e-6);
  assert.equal(tl.spotted(5400, 0).spottedUnits.has(2), false);
  assert.equal(tl.spotted(5400, 1).spottedMissiles.size, 0);
  active.clear();
  assert.equal(at(5400).size, 2);
  assert.equal(at(8000).size, 0);
  assert.equal(at(6500).size, 2);
  assert.equal(at(1000).size, 0);
});

test("击毁的视野按事发时刻锁定，不受消失、事后烟幕或跳转顺序影响", () => {
  for (const [smokeT, seen] of [[1100, true], [800, false]]) {
    const raw = recording();
    Object.assign(raw.units[1], { lost: true, d4Ms: 31000 });
    raw.smokeEvents.push({ source: "unit", t: smokeT, x: 400, z: 6, unitNetId: 1, team: 0 });
    const replay = bind(raw, 1200);
    const kill = replay.kills[0];
    const hf = terrain(), tl = createReplayTimeline(replay, hf, empty);
    const sample = tl.query(1800, 0);
    assert.deepEqual(sample.frame.units.map(u => u.track.netId), [1]);
    const smoke = hf.smokePuffs;
    assert.equal(tl.lossVisible(kill, 0), seen);
    assert.equal(tl.lossVisible(kill, 1), true);
    assert.equal(hf.smokePuffs, smoke);
    assert.equal(tl.query(1800, 0).frame, sample.frame);
    assert.equal(tl.spotted(kill.t, 0).spottedUnits.has(2), seen);
    tl.sample(500);
    assert.equal(tl.lossVisible(kill, 0), seen);
  }
});

test("击落当帧仍能结算目击，坠落和触地清理期间不再提供单位或导弹视野", () => {
  for (const type of ["Plane", "Helicopter"]) {
    const raw = recording(), hf = terrain();
    Object.assign(raw.units[0], { unitId: 8, lost: true, d4Ms: 31000, lastMoveT: 2000, elev: Float32Array.of(100, 0) });
    raw.missiles.push({ netId: 3, ammoId: 1, shooterNetId: 2, team: 1, spawnMs: 0, despawnMs: 4000,
      t: Uint32Array.of(0, 4000), x: Float32Array.of(500, 300), z: Float32Array.of(6, 6), elev: Float32Array.of(50, 50) });
    const catalog = createUnitCatalog({ units: [
      { id: 7, type: "Vehicle", stealth: 1, h: 2, vision: [1200, 1200, 1200] },
      { id: 8, type, stealth: 1, h: 3, vision: [1200, 1200, 1200] },
    ], specs: [] });
    const r = bindReplay(raw, catalog, grid.h, [], { missileBand: () => "low", radars: new Map() });
    const tl = createReplayTimeline(r, hf, empty), visual = impactTrack(r, hf);
    for (const t of [1000, 1001, 1500, 2100, 999]) {
      const { spottedUnits, spottedMissiles } = tl.spotted(t, 0);
      assert.equal(spottedUnits.has(2), t <= 1000, type + " unit at " + t);
      assert.equal(spottedMissiles.has(3), t <= 1000, type + " missile at " + t);
    }
    const fall = visual(tl.sample(1500));
    assert.ok(fall.displayUnits.some(u => u.track.netId === 1 && u.falling));
    assert.equal(fall.impacts.length, 0);
    const ground = visual(tl.sample(2100));
    assert.equal(ground.displayUnits.some(u => u.track.netId === 1), false);
    assert.equal(ground.impacts[0].t, 2000);
  }
});
