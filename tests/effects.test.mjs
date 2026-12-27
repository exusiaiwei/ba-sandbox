import test from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { miniature } from "../src/appearance.ts";
import { EffectsLayer, MAX_DESTRUCTIONS, DESTRUCTION_MS } from "../src/effects/layer.ts";

const burst = { ...miniature.effects, destruction: "burst", fragments: 12 };
const event = Object.freeze({ kind: "destruction", atMs: 1000, x: 120, z: 240, ground: 9, seed: 208 });
function instances(meshes) {
  return meshes.map(m => {
    const matrices = m.instanceMatrix.array.slice(0, m.count * 16);
    const colors = m.instanceColor?.array.slice(0, m.count * 3);
    assert.ok(matrices.every(Number.isFinite) && (!colors || colors.every(Number.isFinite)));
    return { matrices, colors };
  });
}

test("默认击毁保持原有金环半径、火簇高度和烟柱转角", () => {
  const parent = new Group(), layer = new EffectsLayer(parent);
  layer.draw([event], event.atMs + 700, "3d");
  const [ring, fire, plume] = parent.children[0].children.map(m => m.instanceMatrix.array);
  const close = (lhs, rhs) => assert.ok(Math.abs(lhs - rhs) < .00001);
  const age = .14;
  close(ring[0], 12 + age * 36);
  close(ring[13], event.ground + 2.8);
  close(fire[5], 23 * (.88 + .18 * Math.sin(1700 * .025 + event.seed)));
  const yaw = (event.seed * 2.13 + age * 1.4) % (2 * Math.PI);
  close(plume[0], (8 + 10 * (.35 + age * 1.15)) * Math.cos(-yaw * .5));
  close(plume[13], event.ground + 1.5 + age * 8);
  layer.clear();
});

test("击毁按时间采样，跳转、暂停和换视角不积累动画状态", () => {
  const parent = new Group(), layer = new EffectsLayer(parent);
  const draw = (t, mode = "3d") => layer.draw([event], event.atMs + t, mode, burst);
  draw(-1);
  draw(DESTRUCTION_MS + 1);
  assert.equal(parent.children.length, 0);
  draw(240);
  const meshes = parent.children[0].children;
  const before = instances(meshes);
  const fragments = meshes.find(m => m.geometry.type === "OctahedronGeometry");
  assert.equal(fragments.count, 24);
  draw(240, "2d");
  assert.equal(fragments.count, 0);
  draw(1440);
  assert.notDeepEqual(instances(meshes), before);
  draw(240);
  assert.deepEqual(instances(meshes), before);
  draw(240);
  assert.deepEqual(instances(meshes), before);
  layer.draw([{ ...event, seed: 340 }], 1240, "3d", burst);
  assert.notDeepEqual(instances(meshes), before);
  layer.draw([event], 1240, "3d", { ...burst, fragments: 0 });
  assert.equal(fragments.count, 0);
  draw(DESTRUCTION_MS + 1);
  assert.ok(meshes.every(m => !m.count));
  layer.clear();
});

test("密集击毁沿用三个批次，有容量上限，换肤和退出各释放一次", () => {
  const parent = new Group(), layer = new EffectsLayer(parent);
  const events = Array.from({ length: MAX_DESTRUCTIONS + 100 }, (_, seed) => ({ ...event, seed }));
  layer.draw(events, 1240, "3d", burst);
  const batch = parent.children[0];
  const meshes = batch.children;
  assert.equal(meshes.length, 3);
  assert.equal(meshes.find(m => m.geometry.type === "CircleGeometry").count, MAX_DESTRUCTIONS);
  assert.equal(meshes.find(m => m.geometry.type === "OctahedronGeometry").count, MAX_DESTRUCTIONS * 24);
  const attr = meshes.map(m => m.instanceMatrix);
  for (const t of [1000, 1001, 1250, 1500, 2250, 3000, 4200, 5900]) {
    layer.draw(events, t, "3d", burst);
    assert.ok(meshes.every((m, i) => m.instanceMatrix === attr[i] && m.count <= attr[i].count));
    instances(meshes);
  }
  const disposed = [];
  function track(group) {
    for (const m of group.children) for (const obj of [m, m.geometry, m.material]) {
      obj.addEventListener("dispose", () => disposed.push(obj));
    }
  }
  track(batch);
  layer.draw([event], 1240, "3d");
  assert.equal(disposed.length, 9);
  assert.equal(batch.parent, null);
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0].name, "destruction:classic");
  track(parent.children[0]);
  layer.clear();
  layer.clear();
  assert.equal(disposed.length, 18);
  assert.equal(new Set(disposed).size, 18);
  assert.equal(parent.children.length, 0);
});
