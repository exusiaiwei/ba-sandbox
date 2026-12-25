import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Group } from "three";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { HeightField } = await vite.ssrLoadModule("/src/heightfield.ts");
const { TeamFog } = await vite.ssrLoadModule("/src/team-fog.ts");

function fixture(t) {
  const paths = [];
  class Shape {
    moveTo() {}
    lineTo() {}
    closePath() {}
  }
  const context = {
    clearRect() {}, fillRect() {}, drawImage() {},
    fill(path) { assert.ok(path instanceof Shape); paths.push(path); },
  };
  globalThis.Path2D = Shape;
  globalThis.document = { createElement: () => ({ getContext: () => ({ ...context }) }) };
  t.after(() => { delete globalThis.Path2D; delete globalThis.document; });

  const grid = { w: 240, h: 240, px: 1 }, n = grid.w * grid.h;
  const hf = new HeightField({
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  });
  const scans = t.mock.method(hf, "viewshed");
  const group = new Group();
  const fog = new TeamFog({ hf, mode: "3d", exag: 1 }, group);
  fog.build();
  t.after(() => fog.dispose());
  return { hf, fog, paths, scans: () => scans.mock.callCount(), mesh: () => group.children[0] };
}

const unit = x => ({ x, y: 120, eye: 2, optics: 90, inBuilding: false });

test("阵营迷雾分开绘制各个视点，静止时跳过重绘，移动时只重算变化的视点", t => {
  const { fog, paths, scans, mesh } = fixture(t);
  const a = unit(100), b = unit(120);
  fog.paint([a, b, { ...b }]);
  assert.equal(scans(), 2);
  assert.equal(new Set(paths).size, 4);
  const texture = mesh().material.map, version = texture.version;
  fog.paint([{ ...b }, { ...a }]);
  assert.equal(scans(), 2);
  assert.equal(texture.version, version);
  b.x += 0.01;
  fog.paint([a, b]);
  assert.equal(scans(), 3);
  assert.equal(paths.length, 8);
  assert.equal(paths[0], paths[4]);
  assert.notEqual(paths[2], paths[6]);
  fog.paint([a]);
  assert.equal(scans(), 3);
  assert.equal(paths.length, 10);
  fog.paint([a, b]);
  assert.equal(scans(), 4);
  fog.hide();
  assert.equal(mesh().visible, false);
  fog.paint([a, b]);
  assert.equal(mesh().visible, true);
  fog.build();
  fog.paint([a, b]);
  assert.equal(scans(), 6);
});

test("烟幕、废墟、楼层、观瞄和驻楼足迹变化会刷新迷雾，最后一个视点消失也会清空旧图", t => {
  const { hf, fog, scans, mesh } = fixture(t);
  const u = unit(110), smoke = [];
  const footprint = { wx: 110, wz: 120, hx: 5, hz: 8, c: 1, s: 0, shape: "box" };
  const paint = n => { fog.paint([u], smoke); assert.equal(scans(), n); };
  paint(1);
  smoke.push({ x: 130, y: 120, r: 9 });
  paint(2);
  smoke[0].r = 12;
  paint(3);
  smoke.pop();
  paint(4);
  hf.setSmokes([{ x: 100, y: 120, r: 8 }]);
  paint(5);
  hf.setRubble([footprint], "ruin");
  paint(6);
  hf.setRubble([footprint], "ruin");
  paint(6);
  u.inBuilding = true;
  u.footprints = [footprint];
  paint(7);
  footprint.hx = 10;
  paint(8);
  u.eye = 14;
  paint(9);
  u.optics = 60;
  paint(10);
  const texture = mesh().material.map, version = texture.version;
  hf.setSmokes([]);
  fog.paint([]);
  assert.ok(texture.version > version);
  paint(11);
});

test("烟幕变化只重算与它相交的视点，包含相切边界和半径变化", t => {
  const { hf, fog, scans, mesh } = fixture(t);
  const a = unit(20), b = unit(220);
  const smoke = { x: 120, y: 120, r: 9 };
  fog.paint([a, b]);
  hf.setSmokes([smoke]);
  fog.paint([a, b]);
  assert.equal(scans(), 2);
  smoke.x = 119;
  fog.paint([a, b]);
  assert.equal(scans(), 3);
  assert.deepEqual(hf.smokesInRange(a.x, a.y, a.optics), [smoke]);
  smoke.r = 12;
  fog.paint([a, b]);
  assert.equal(scans(), 5);
  hf.setSmokes([]);
  fog.paint([a, b], [smoke]);
  assert.equal(scans(), 5);
  fog.paint([a, b], []);
  assert.equal(scans(), 7);
  const texture = mesh().material.map, version = texture.version;
  hf.setRubble([], "changed");
  fog.paint([]);
  assert.ok(texture.version > version);
  assert.equal(scans(), 7);
  fog.paint([a, b]);
  assert.equal(scans(), 9);
});

test("视野采样保留回放和战斗烟幕，重叠处不会重复计费", t => {
  const { hf } = fixture(t);
  const local = { x: 62, y: 120, r: 1 }, remote = { x: 210, y: 100, r: 15 };
  const sample = extraSmokes => hf.viewshed([20, 120], 2, 150, {
    rays: 4, ringStep: 18, sampleStep: 6, extraSmokes,
  }).vis;
  const clear = sample([]);
  const blocked = sample([local, remote]);
  assert.equal(clear[5], 1);
  assert.equal(blocked[4], 1); // 穿过一个烟幕采样点，正东方向 72 米仍能看见
  assert.equal(blocked[5], 0); // 90 米已不可见
  hf.setSmokes([local]);
  assert.deepEqual(sample([]), blocked);
  assert.deepEqual(sample([local, remote]), blocked);
});
