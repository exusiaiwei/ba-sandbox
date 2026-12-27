import { test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { ammoVersion } from "../src/effects/ammo.ts";
import { NuclearLayer, NUCLEAR_MS } from "../src/effects/nuclear.ts";
import { nuclearTrack } from "../src/replay-nuclear.ts";
import { trackDefinitions } from "../src/replay.ts";

const hf = { inside: (x, y) => x > 0 && y > 0, ground: () => 100 };
function recording() {
  const def = () => ({ type: "Plane" });
  const bomber = { ...trackDefinitions({ unitDef: def, resolve: def }, 1), spawnMs: 0, despawnMs: 2000, t: [0],
    netId: 7, clientId: 2, garrison: [], x: [100], y: [100], elev: [695], yaw: [0] };
  const shots = [304, 336, 562, 340, 453, 901, 902].map(weaponSlot =>
    ({ t: 1000, gx: 990, gy: 110, shooterNetId: 7, targetNetId: 0, weaponSlot }));
  return { header: {}, unitByNetId: new Map([[7, bomber]]), shots, missiles: [] };
}

test("B61 依据投弹记录和未夸张的地形确定落时，离场、击杀数量和普通重弹不会触发额外核爆", () => {
  const r = recording();
  assert.deepEqual(nuclearTrack(r, hf, ammoVersion),
    [{ x: 990, z: 110, atMs: 5123, seed: 7 ^ 1000, clientId: 2 }]);
  assert.deepEqual(nuclearTrack(r, hf), []);
  assert.deepEqual(nuclearTrack(r, hf, "other"), []);
  assert.deepEqual(nuclearTrack({ ...r, header: { modName: "custom" } }, hf, ammoVersion), []);
  r.shots[0].targetNetId = 101;
  assert.deepEqual(nuclearTrack(r, hf, ammoVersion), []);
  r.shots[0].targetNetId = 0;
  r.unitByNetId.clear();
  assert.deepEqual(nuclearTrack(r, hf, ammoVersion), []);
});

test("核巡航导弹只在末次变换贴地且正常移除时触发，拦截、轨迹截断和普通巡航导弹都跳过", () => {
  const r = recording();
  r.shots = [];
  const hit = { x: 2, y: 3, elev: 100, reason: 1 };
  const missile = { netId: 9, ammoId: 340, spawnMs: 230, despawnMs: 5022, terminal: hit, clientId: 1 };
  r.missiles.push({ ...missile, terminal: undefined }, { ...missile, terminal: { ...hit, reason: 2 } },
    { ...missile, terminal: { ...hit, elev: 190 } }, { ...missile, terminal: { ...hit, elev: NaN } },
    { ...missile, ammoId: 302 }, { ...missile, terminal: { ...hit, y: -2 } });
  assert.deepEqual(nuclearTrack(r, hf, ammoVersion), []);
  for (const ammoId of [340, 453, 901, 902]) {
    r.missiles = [{ ...missile, ammoId }];
    assert.deepEqual(nuclearTrack(r, hf, ammoVersion), [{ x: 2, z: 3, atMs: 5022, seed: 9, clientId: 1 }]);
  }
});

test("核爆按时钟复现，倒放与 2D/3D 切换不残留粒子，离开后归还批次", () => {
  const group = new Group(), layer = new NuclearLayer(group);
  const meshes = group.getObjectByName("replay-nuclear").children;
  function draw(t, mode = "3d") {
    layer.begin();
    layer.draw(80, 120, 25, t, 89, mode);
    layer.end();
    return meshes.filter(m => m.count).map(m => {
      const poses = m.instanceMatrix.array.slice(0, 16 * m.count);
      assert.ok(poses.every(Number.isFinite));
      return [poses, m.instanceColor.array.slice(0, 3 * m.count), m.geometry.attributes.fxAlpha.array.slice(0, m.count)];
    });
  }
  assert.deepEqual(draw(-1), []);
  const wave = draw(800);
  assert.ok(wave.length >= 4);
  assert.notDeepEqual(draw(3800), wave);
  assert.notDeepEqual(draw(800, "2d"), wave);
  assert.deepEqual(draw(800), wave);
  assert.deepEqual(draw(NUCLEAR_MS), []);
  assert.deepEqual(draw(800), wave);
  layer.dispose();
  assert.equal(group.children.length, 0);
});
