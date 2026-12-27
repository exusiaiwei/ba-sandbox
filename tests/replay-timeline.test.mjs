import assert from "node:assert/strict";
import { test } from "node:test";
import { HeightField } from "../src/heightfield.ts";
import { createUnitCatalog } from "../src/units.ts";
import { bindReplay, computeTeamSpotted, matchReplayMap, sampleReplayFrame } from "../src/replay.ts";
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
