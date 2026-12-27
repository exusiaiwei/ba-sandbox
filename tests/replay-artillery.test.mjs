import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Group } from "three";
import { artilleryFlight, artilleryTrack } from "../src/replay-artillery.ts";
import { trackDefinitions } from "../src/replay.ts";
import { ArtilleryLayer } from "../src/effects/artillery.ts";
import { flightTime } from "../src/flight.ts";

const catalog = JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url)));
const ammo = new Map(catalog.units.flatMap(u => u.flight ?? []).filter(a => [20, 30, 40].includes(a.kind)).map(a => [a.id, a]));
const close = (x, y, tolerance = 1e-6) => assert.ok(Math.abs(x - y) < tolerance, x + " vs " + y);
const hf = { inside: () => true, ground: () => 10, meshHeight: () => 10 };
function salvo(...ids) {
  const def = () => ({ flight: ids.map(id => ammo.get(id)) });
  const track = { ...trackDefinitions({ unitDef: def, resolve: def }, 1), spawnMs: 0, despawnMs: 2000, t: [0],
    garrison: [], x: [100], y: [100], elev: [10], yaw: [0] };
  const shots = ids.map(weaponSlot => ({ t: 1000, gx: 990, gy: 110, shooterNetId: 7, targetNetId: 0, weaponSlot }));
  return { unitByNetId: new Map([[7, track]]), shots };
}

test("目录内三类间射弹都能升空，末段接到目标高程，飞行时间与测距尺相符", () => {
  assert.equal(ammo.size, 89);
  for (const a of ammo.values()) for (const d of [a.min, a.max]) for (const dh of [-8, 0, 8]) {
    const f = artilleryFlight(a, d, dh);
    close(f.height(0), 0);
    close(f.height(d / 2001), f.slope * d / 2001);
    assert.ok(f.height(.5 * d) > dh);
    close(f.height(f.distance), dh);
    close(f.travel(f.duration), f.distance);
    close(f.duration, flightTime(a, d, dh).seconds, .1);
  }
  assert.equal(artilleryFlight(ammo.get(931), 0, 0), undefined);
  assert.equal(artilleryFlight({ ...ammo.get(931), accel: 0 }, 900, 0), undefined);
});

test("远火按 50 ms 步进，先加速再限速，跨越开火提示窗口仍能回拖", () => {
  const f = artilleryFlight(ammo.get(931), 2130, 0);
  const length = t => Math.hypot(1, f.slope) * f.travel(t);
  close(length(.05), 53.5 * .05);
  close(length(3.3) - length(3.25), 281 * .05);
  close(length(4.5) - length(3.3), 280 * 1.2);
  const replay = salvo(931, 417, 261);
  replay.shots.push({ ...replay.shots[0], targetNetId: 22 }, { ...replay.shots[0], weaponSlot: 99 });
  const rounds = artilleryTrack(replay, hf);
  assert.equal(rounds.shots.size, 3);
  const at = t => {
    const result = [];
    rounds.at(t, (round, age) => result.push([round.kind, age, round.flight.travel(age)]));
    return result;
  };
  assert.deepEqual(at(999), []);
  assert.equal(at(1000).length, 3);
  const flying = at(3000);
  assert.equal(flying.length, 3);
  assert.deepEqual(at(30000), []);
  assert.deepEqual(at(3000), flying);
});

test("按弹种画落区，烟幕不重炸，集束和温压分开，短时高密齐射仍复用批次", () => {
  const group = new Group(), layer = new ArtilleryLayer(group);
  const samples = [];
  artilleryTrack(salvo(413, 419, 581, 179, 432, 426, 931, 261, 136), hf).at(1000, r => samples.push(r));
  assert.deepEqual(samples.map(r => r.effect), ["cluster", "cluster", "cluster", "thermobaric", "incendiary", "he", "cluster", "he", "smoke"]);
  function draw(round, seconds, count = 1) {
    layer.begin();
    for (let i = 0; i < count; i++) layer.draw(round, seconds, 1);
    layer.end();
    return group.children[0].children.map(m => {
      assert.ok(m.count <= m.instanceMatrix.count);
      const data = [...m.instanceMatrix.array.subarray(0, m.count * 16), ...m.geometry.attributes.fxAlpha.array.subarray(0, m.count)];
      assert.ok(data.every(Number.isFinite));
      return data;
    });
  }
  const smoke = samples.at(-1), rocket = samples[6];
  assert.ok(draw(smoke, smoke.flight.duration + .1).slice(0, 2).every(batch => !batch.length));
  const snapshot = draw(rocket, 3);
  assert.ok(snapshot[2].length > 0);
  for (const round of samples) if (round !== smoke) assert.ok(draw(round, round.flight.duration + .16)[1].length);
  draw(rocket, 3, 160);
  assert.deepEqual(draw(rocket, 3), snapshot);
  layer.dispose();
  assert.equal(group.children.length, 0);
});
