import { test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { impactTrack } from "../src/replay-impacts.ts";
import { MotionLayer } from "../src/effects/motion.ts";
import { SmokeLayer } from "../src/effects/smoke.ts";
import { WATER } from "../src/heightfield.ts";

const hf = { inside: () => true, meshHeight: () => 10, ground: () => 10, cover: x => x >= 50 ? WATER : 0 };
function snapshot(layer) {
  return layer.children[0].children.map(m => {
    const data = [...m.instanceMatrix.array.slice(0, 16 * m.count), ...m.geometry.attributes.fxAlpha.array.slice(0, m.count)];
    assert.ok(data.every(Number.isFinite));
    return data;
  });
}

test("稀疏坠落先离开击落点，触地帧同时撤下飞机与垂线，保留原始战报和点亮依据", () => {
  const track = { netId: 7, despawnMs: 10250, t: [900, 9999, 10000], elev: [50, 50, 10] };
  const lost = { t: 1000, x: 100, y: 1, victimNetId: 7, airborneLoss: { x: 0, y: 1, elev: 50 } };
  const ground = { t: 7100, x: 1, y: 1, victimNetId: 10 };
  const sample = impactTrack({ kills: [lost, ground], unitByNetId: new Map([[7, track]]) }, hf);
  const u = Object.freeze({ track, x: 0, y: 1, elev: 50 });
  const at = tMs => sample({ tMs, units: [u], recentKills: tMs < 6000 ? [lost] : [] });
  assert.equal(at(999).displayUnits[0], u);
  assert.deepEqual(at(1000).impacts, []);
  const mid = at(5500);
  assert.equal(mid.units[0], u);
  assert.deepEqual([mid.displayUnits[0].x, mid.displayUnits[0].elev], [50, 40]);
  assert.deepEqual(at(9999).impacts.map(e => e.loss), [ground]);
  assert.deepEqual(at(10000).displayUnits, []);
  assert.deepEqual(at(10000).impacts.map(e => [e.loss, e.t, e.x]), [[ground, 7100, 1], [lost, 10000, 100]]);
  assert.equal(at(13500).impacts[0].loss, lost);
  assert.equal(lost.t, 1000);
  assert.deepEqual(at(15001).impacts, []);
  assert.deepEqual(at(5500), mid);
});

test("连续飞行保留实录转弯，轨迹在空中截断时将最后一段接到地表", () => {
  const track = { netId: 7, despawnMs: 5350, t: [750, 2300, 3200, 5100], elev: [120, 115, 93, 25] };
  const lost = { t: 1000, x: 200, y: 3, victimNetId: 7, airborneLoss: { x: 0, y: 1, elev: 120 } };
  const sample = impactTrack({ kills: [lost], unitByNetId: new Map([[7, track]]) }, hf);
  const u = { track, x: 38, y: 125, elev: 115 };
  assert.deepEqual(sample({ tMs: 2300, units: [u] }).displayUnits[0], { ...u, falling: true });
  const last = sample({ tMs: 5349, units: [{ ...u, elev: 25, x: 200, y: 3 }] });
  assert.ok(last.displayUnits[0].elev < 10.1);
  assert.deepEqual(last.impacts, []);
  assert.equal(sample({ tMs: 5350, units: [] }).impacts[0].t, 5350);
});

test("车辆沿真实路径留下尘土与白沫，跨岸不串色，静止、跳点和装载不拉丝", () => {
  const parent = new Group(), motion = new MotionLayer(parent);
  const at = (time, path = t => ({ x: t / 50, y: 0, elev: 10 })) => {
    motion.begin();
    motion.vehicle(hf, 1, time, 15, path);
    motion.end();
    return snapshot(parent);
  };
  const first = at(2000);
  assert.ok(first[0].length && !first[1].length);
  assert.ok(at(3000).every(values => values.length));
  const [dust, foam] = parent.children[0].children;
  for (let i = 0; i < dust.count; i++) assert.ok(dust.instanceMatrix.array[16 * i + 12] < 50);
  for (let i = 0; i < foam.count; i++) assert.ok(foam.instanceMatrix.array[16 * i + 12] >= 50);
  assert.equal(at(5500)[0].length, 0);
  for (const path of [() => null, () => ({ x: 0, y: 0, elev: 10 }),
    t => ({ x: t, y: 0, elev: 10 }), t => ({ x: t / 50, y: 0, elev: 10, inTransport: true })])
    assert.deepEqual(at(2300, path), [[], []]);
  assert.deepEqual(at(2000), first);
  motion.dispose();
  assert.equal(parent.children.length, 0);
});

test("低飞下洗随地表变换，高飞和着陆收起，烟幕独立翻涌并能回拖", () => {
  const parent = new Group(), motion = new MotionLayer(parent);
  const rotor = (x, altitude) => {
    motion.begin();
    motion.rotor(hf, 1, 1500, 17, x, 0, altitude);
    motion.end();
    return snapshot(parent).map(v => !!v.length);
  };
  assert.deepEqual(rotor(0, 8), [true, false]);
  assert.deepEqual(rotor(100, 8), [false, true]);
  for (const h of [0, 40]) assert.deepEqual(rotor(0, h), [false, false]);
  motion.dispose();
  const smoke = new SmokeLayer(parent);
  const at = t => {
    smoke.begin();
    smoke.puff(0, 10, 0, 30, 30, 9, t, 30000 - t, false, false, false);
    smoke.end();
    return snapshot(parent);
  };
  const first = at(100);
  assert.ok(at(2000)[0].length > first[0].length);
  assert.notDeepEqual(at(3000), at(27000));
  assert.deepEqual(at(30000), [[]]);
  assert.deepEqual(at(100), first);
  smoke.dispose();
  assert.equal(parent.children.length, 0);
});
