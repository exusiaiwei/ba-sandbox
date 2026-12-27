import { test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { trackDefinitions } from "../src/replay.ts";
import { directTrack } from "../src/replay-direct.ts";
import { FireLayer } from "../src/effects/fire.ts";

const hf = { inside: () => true, ground: () => 10, meshHeight: () => 10 };
function duel(weaponSlot = 11, type = "Vehicle", armor = 800) {
  const track = (netId, x, type) => {
    const def = () => ({ type, h: 3, arm: [40, armor, 0] });
    return { ...trackDefinitions({ unitDef: def, resolve: def }, 1), netId, spawnMs: 0, despawnMs: 5000,
      garrison: [], t: [0], x: [x], y: [100], elev: [10], yaw: [Math.PI / 2], hpT: [10], hpV: [40] };
  };
  const shooter = track(7, 100, type), target = track(8, 625, "Vehicle");
  const shot = { t: 1000, shooterNetId: 7, targetNetId: 8, weaponSlot };
  const replay = { unitByNetId: new Map([[7, shooter], [8, target]]), shots: [shot] };
  const sample = (t = 1000) => {
    const result = [];
    directTrack(replay, hf).at(t, round => result.push(round));
    return result;
  };
  return { shooter, target, shot, replay, sample };
}

test("主炮初速、低角解、射手速度和提前量，未配对的炮弹不追踪转弯", () => {
  const { sample, target, shooter } = duel();
  const ap = sample()[0];
  assert.equal(ap.impact, undefined);
  assert.equal(ap.kind, "AP");
  assert.ok(Math.abs(Math.hypot(ap.distance, ap.lift) / ap.duration - 1050) < 1e-6);
  assert.ok(Math.abs(ap.lift - 35 * ap.duration ** 2) < 1e-6);
  assert.ok(duel(2).sample()[0].duration > .95);
  assert.ok(duel(7).sample(2460)[0].duration > 1.5);
  assert.deepEqual(sample(999), []);
  assert.deepEqual(sample(3000), []);
  Object.assign(shooter, { t: [800, 1000], x: [96, 100], y: [100, 100], elev: [10, 10], yaw: [0, 0] });
  Object.assign(target, { t: [800, 1000, 1600], x: [625, 625, 625], y: [98, 100, 80], elev: [10, 10, 10], yaw: [0, 0, 0] });
  const moving = sample()[0];
  assert.ok(moving.duration < ap.duration);
  assert.ok(Math.abs(moving.distance * moving.dy - 10 * moving.duration) < 1e-5);
  assert.deepEqual(duel(11, "Plane").sample(), []);
  assert.deepEqual(duel(22).sample(), []);
  assert.deepEqual(duel(931).sample(), []);
});

test("有炮口角度时优先保留记录的水平偏差与俯仰，命中时收束到受击帧", () => {
  const { shot, sample, target } = duel();
  Object.assign(shot, { pitchDeg: 358, yawDeg: 91 });
  const result = sample()[0];
  const rad = Math.PI / 180;
  assert.ok(Math.abs(result.dy - Math.sin(rad)) < 1e-6);
  assert.ok(Math.abs(result.dx - Math.cos(rad)) < 1e-6);
  assert.ok(Math.abs(result.offset - (Math.tan(2 * rad) * result.distance - result.lift)) < 1e-6);
  Object.assign(target, { hpT: [10, 1510], hpV: [40, 35] });
  const hit = sample()[0];
  assert.equal(hit.impact, "damage");
  assert.equal(hit.dy, 0);
  assert.equal(hit.offset, 0);
  assert.equal(hit.duration, .51);
});

test("只配对孤立扣血，按记录对齐受击帧，同目标多发、机枪、导弹与修理均不归因", () => {
  const { target, sample, replay, shot } = duel();
  Object.assign(target, { hpT: [20, 1601], hpV: [40, 35] });
  const hit = sample()[0];
  assert.equal(hit.impact, "damage");
  assert.equal(hit.duration, .601);
  replay.shots.push({ ...shot, t: 1010 });
  assert.deepEqual(sample(1100).map(r => r.impact), [undefined, undefined]);
  replay.shots.pop();
  replay.shots.push({ ...shot, weaponSlot: 22, t: 700 });
  replay.shots.sort((a,b) => a.t - b.t);
  assert.equal(sample()[0].impact, undefined);
  replay.shots.shift();
  replay.missiles = [{ targetNetId: 8, despawnMs: 1520 }];
  assert.equal(sample()[0].impact, undefined);
  replay.missiles.length = 0;
  target.hpV[1] = 45;
  assert.equal(sample()[0].impact, undefined);
  target.hpV[1] = 35;
  target.hpT[1] = 1700;
  assert.equal(sample()[0].impact, undefined);
  Object.assign(target, { killerNetId: 7, deathReason: 2, despawnMs: 1510 });
  assert.equal(sample()[0].impact, "kill");
  target.killerNetId = 99;
  assert.equal(sample()[0].impact, undefined);
});

test("疑似未穿必须同时有正面动能、已知血量、未饱和的完整压力增量，近失不画跳弹", () => {
  function check(change, ammo = 11, armor = 800) {
    const { target, sample } = duel(ammo, "Vehicle", armor);
    Object.assign(target, { stressT: [900, 1510], stressV: [25, 150] }, change);
    return sample()[0].impact;
  }
  assert.equal(check({}), "glance");
  assert.equal(check({}, 11, 500), undefined);
  assert.equal(check({}, 1), undefined);
  assert.equal(check({ stressT: [900, 1960] }, 2), undefined);
  for (const change of [{ yaw: [0] }, { hpT: undefined }, { stressV: [875, 1000] }, { stressV: [25, 149] },
    { stressT: [1510], stressV: [125] }, { stressT: [900, 1495, 1510], stressV: [25, 150, 275] }])
    assert.equal(check(change), undefined);
});

test("受击碎屑可回拖，击毁和无结果不另起爆点，高密度射击仍共用三个批次", () => {
  const parent = new Group(), fire = new FireLayer(parent);
  const round = duel(7).sample()[0];
  function draw(impact, age, count = 1) {
    fire.begin();
    for (let i = 0; i < count; i++) fire.direct({ ...round, kind: impact === "glance" ? "AP" : round.kind, impact }, age, 1);
    fire.end();
    return parent.children[0].children.map(m => {
      assert.ok(m.count <= m.instanceMatrix.count);
      const data = [...m.instanceMatrix.array.subarray(0, m.count * 16)];
      assert.ok(data.every(Number.isFinite));
      return data;
    });
  }
  const time = round.duration + .09;
  for (const impact of [undefined, "kill"]) assert.deepEqual(draw(impact, time), [[], [], []]);
  assert.ok(draw("damage", round.duration - .01)[0].length);
  const damage = draw("damage", time);
  assert.ok(damage.every(batch => batch.length));
  assert.equal(draw("glance", time)[2].length, 0);
  draw("damage", .08, 300);
  assert.deepEqual(draw("damage", time), damage);
  fire.dispose();
  assert.equal(parent.children.length, 0);
});
