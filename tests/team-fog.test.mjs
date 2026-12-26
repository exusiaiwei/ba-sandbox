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
  const view = { hf, mode: "3d", exag: 1, requestRender() {} };
  const fog = new TeamFog(view, group);
  fog.build();
  t.after(() => fog.dispose());
  return { view, hf, fog, paths, scans: () => scans.mock.callCount(), mesh: () => group.children[0] };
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

// Deliver replies explicitly so cancellation does not depend on thread timing.
function mockWorkers(t) {
  const workers = [];
  const original = globalThis.Worker;
  globalThis.Worker = class {
    sent = [];
    stopped = false;
    constructor() { workers.push(this); }
    postMessage(data, transfer = []) { this.sent.push(structuredClone(data, { transfer })); }
    terminate() { this.stopped = true; }
    reply(index) {
      const { observers } = this.sent[index];
      const data = observers.map(() => ({ vis: new Uint8Array(96 * 2), rings: 1, ringStep: 18 }));
      this.onmessage({ data });
    }
  };
  t.after(() => {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  });
  return workers;
}

const column = x => Array.from({ length: 16 }, (_, i) => unit(x + i));

test("首次静止部署不复制地形，机动后只发一次地图，积压时仅应用最新批次", t => {
  const workers = mockWorkers(t);
  const { hf, fog, scans, paths } = fixture(t);
  fog.paint(column(10));
  fog.paint(column(10));
  assert.equal(scans(), 16);
  assert.equal(workers.length, 0);
  fog.paint(column(30));
  const [worker] = workers;
  assert.equal(worker.sent.length, 2);
  assert.equal(worker.sent[0].height.length, hf.data.height.length);
  assert.ok(hf.data.height.byteLength > 0);
  assert.ok(hf.data.building.byteLength > 0);
  assert.ok(hf.data.landcover.byteLength > 0);
  const smoke = [{ x: 90, y: 120, r: 12 }];
  fog.paint(column(50));
  hf.setRubble([], "new");
  fog.paint(column(70), smoke);
  smoke[0].r = 18;
  worker.reply(1);
  assert.equal(paths.length, 32);
  assert.equal(worker.sent.length, 3);
  assert.equal(worker.sent[2].observers[0].x, 70);
  assert.equal(worker.sent[2].smoke[0].r, 12);
  assert.equal(worker.sent[2].rubble.sig, "new");
  worker.reply(2);
  assert.equal(paths.length, 64);
  fog.paint(column(70), smoke);
  assert.equal(worker.sent[3].rubble, undefined);
  worker.reply(3);
  assert.equal(paths.length, 96);
  assert.equal(scans(), 16);
  assert.equal(workers.length, 1);
});

test("跳转、清空阵营、退出和换图不会让旧线程重新点亮迷雾", t => {
  const workers = mockWorkers(t);
  const { fog, mesh, paths } = fixture(t);
  fog.paint(column(10));
  fog.paint(column(30));
  const [first] = workers;
  fog.invalidate();
  fog.paint(column(60));
  first.reply(1);
  assert.equal(paths.length, 32);
  fog.paint([]);
  const texture = mesh().material.map, version = texture.version;
  first.reply(2);
  assert.equal(texture.version, version);
  fog.paint(column(90));
  fog.hide();
  assert.ok(first.stopped);
  first.reply(3);
  assert.equal(mesh().visible, false);
  fog.paint(column(120));
  fog.paint(column(140));
  const second = workers[1];
  fog.build();
  assert.ok(second.stopped);
  second.reply(1);
  assert.equal(mesh().visible, false);
});

test("采样线程失败后同步完成最新请求，后续仍可正常计算", t => {
  const workers = mockWorkers(t);
  const { fog, scans } = fixture(t);
  fog.paint(column(10));
  fog.paint(column(30));
  fog.paint(column(50));
  workers[0].onerror();
  assert.ok(workers[0].stopped);
  assert.equal(scans(), 32);
  fog.paint(column(50));
  assert.equal(scans(), 32);
  fog.paint(column(80));
  assert.equal(scans(), 48);
  assert.equal(workers.length, 1);
});

test("同图换场景后清掉视点缓存，旧采样不能回写，线程失败只影响当场", t => {
  const workers = mockWorkers(t);
  const { fog, view, hf, mesh } = fixture(t);
  fog.paint(column(10));
  fog.paint(column(30));
  const [first] = workers;
  assert.deepEqual(first.sent[0].rules, hf.rules);

  // 同一底图、同一批观察点，仅视野参数改变。
  view.hf = new HeightField(hf.data, { ...hf.rules, forestHeight: 8 });
  const scans = t.mock.method(view.hf, "viewshed");
  fog.paint(column(10));
  assert.equal(scans.mock.callCount(), 16);
  assert.ok(first.stopped);
  const texture = mesh().material.map, version = texture.version;
  first.reply(1);
  assert.equal(texture.version, version);

  fog.paint(column(30));
  const second = workers[1];
  assert.equal(second.sent[0].rules.forestHeight, 8);
  second.onerror();
  assert.ok(second.stopped);
  assert.equal(scans.mock.callCount(), 32);

  view.hf = hf;
  fog.paint(column(30));
  fog.paint(column(50));
  assert.equal(workers.length, 3);
  assert.deepEqual(workers[2].sent[0].rules, hf.rules);
});
