import test from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { miniature } from "../src/appearance.ts";
import { EffectsLayer, MAX_DESTRUCTIONS, DESTRUCTION_MS } from "../src/effects/layer.ts";

const classic = { ...miniature.effects, destruction: "classic" };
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

test("经典击毁去掉金环，保持火簇高度和烟柱转角", () => {
  const parent = new Group(), layer = new EffectsLayer(parent);
  layer.draw([event], event.atMs + 700, "3d", classic);
  const meshes = parent.children[0].children;
  assert.equal(meshes.length, 2);
  assert.ok(meshes.every(m => m.geometry.type !== "RingGeometry"));
  const [fire, plume] = meshes.map(m => m.instanceMatrix.array);
  const close = (lhs, rhs) => assert.ok(Math.abs(lhs - rhs) < .00001);
  const age = .14;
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

test("密集击毁只用两个批次，有容量上限，换肤和退出各释放一次", () => {
  const parent = new Group(), layer = new EffectsLayer(parent);
  const events = Array.from({ length: MAX_DESTRUCTIONS + 100 }, (_, seed) => ({ ...event, seed }));
  layer.draw(events, 1240, "3d", burst);
  const batch = parent.children[0];
  const meshes = batch.children;
  assert.deepEqual(meshes.map(m => m.geometry.type), ["DodecahedronGeometry", "OctahedronGeometry"]);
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
  layer.draw([event], 1240, "3d", classic);
  assert.equal(disposed.length, 6);
  assert.equal(batch.parent, null);
  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0].name, "destruction:classic");
  track(parent.children[0]);
  layer.clear();
  layer.clear();
  assert.equal(disposed.length, 12);
  assert.equal(new Set(disposed).size, 12);
  assert.equal(parent.children.length, 0);
});

test("枪炮按弹药分组，同帧回拖、饱和和清理不残留实例", async () => {
  const { FireLayer, gunForAmmo } = await import("../src/effects/fire.ts");
  assert.deepEqual([19, 563, 68, 0].map(gunForAmmo), ["light", "cannon", "heavy", undefined]);
  const parent = new Group(), fire = new FireLayer(parent);
  const meshes = parent.children[0].children;
  const draw = age => {
    fire.begin();
    fire.gun("light", age, 11, 50, 20, 0, 130, 25, 100);
    fire.gun("heavy", age, 3, 0, 10, 0, 75, 12, 0);
    fire.flare(age, 2, 45, 50, 4, .5, 0);
    fire.collapse(age, 5, 50, 10, 5);
    fire.end();
    return instances(meshes);
  };
  const at = draw(60);
  assert.ok(meshes.every(m => m.count > 0));
  draw(900);
  draw(2600);
  assert.ok(meshes.every(m => !m.count));
  assert.deepEqual(draw(60), at);
  fire.begin();
  for (let i = 0; i < 1000; i++) fire.missile(1, 120, i, 50, 80, i - 30);
  fire.end();
  assert.ok(meshes.every(m => m.count === m.instanceMatrix.count));
  instances(meshes);
  fire.begin();
  fire.missile(1, 4, 6, 1, 4, 6);
  fire.end();
  assert.ok(meshes.every(m => !m.count));
  fire.dispose();
  assert.equal(parent.children.length, 0);
});
