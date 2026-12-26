import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createServer } from "vite";

// 用浏览器同一套 TS 模块和固定的单位属性，不依赖玩家回放或当前版本的配平。
const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}", "document.baseURI": JSON.stringify("http://localhost/") },
});
after(() => vite.close());
const { HeightField, FOREST, forestTotalCost } = await vite.ssrLoadModule("/src/heightfield.ts");
const { computeTeamSpotted } = await vite.ssrLoadModule("/src/replay.ts");
const { loadUnits, observer } = await vite.ssrLoadModule("/src/units.ts");

const A = [10.5, 4.5], B = [310.5, 4.5];
function field(strips, wall = -1) {
  const grid = { w: 400, h: 8, px: 1 };
  const n = grid.w * grid.h;
  return new HeightField({
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(n),
    building: Float32Array.from({ length: n }, (_, i) => i % grid.w === wall ? 10 : 0),
    landcover: Uint8Array.from({ length: n }, (_, i) =>
      strips.some(([x, width]) => i % grid.w >= x && i % grid.w < x + width) ? FOREST : 0),
  });
}

function ring(hf, from, to, optics, options = {}) {
  const { vis, ringStep, rings } = hf.viewshed(from, 2, optics, { rays: 4, ringStep: 1, ...options });
  const ray = to[0] > from[0] ? 0 : 2;
  const k = Math.abs(to[0] - from[0]) / ringStep;
  assert.ok(Number.isInteger(k) && k <= rings);
  return vis[ray * (rings + 1) + k];
}

test("林带靠任一端、居中或切成多段，逐米累加的消耗一致", () => {
  let total = 0;
  for (let n = 1; n <= 300; n++) {
    total += Math.max(1, -15 + 0.75 * n);
    assert.equal(forestTotalCost(n), total);
  }
  for (const strips of [[[20, 50]], [[135, 50]], [[251, 50]], [[20, 15], [110, 15], [270, 20]]]) {
    const hf = field(strips);
    for (const [a, b] of [[A, B], [B, A]]) {
      const los = hf.lineOfSight(a, b);
      assert.equal(los.forestMeters, 50);
      assert.equal(los.forestExtraCost, 319);
      assert.equal(los.requiredOptics, 301 + 319); // 第 0 到 300 步
      assert.equal(los.shootableWhenSpotted, false);
      assert.equal(ring(hf, a, b, 400, { ringStep: 6 }), 0);
      assert.equal(ring(hf, a, b, 620, { ringStep: 6, innerMul: 3 }), 1);
    }
  }
});

test("90 m 近距豁免只看两点三维距离，远环仍记得近环穿过的林段", () => {
  const hf = field([[15, 35]]);
  const edge = [55.5, 4.5], far = [56.5, 4.5];
  const close = hf.lineOfSight(A, edge);
  assert.equal(close.forestMeters, 35);
  assert.equal(close.forestExtraCost, 0);
  assert.equal(close.requiredOptics, 45);
  assert.equal(hf.lineOfSight(A, far).forestExtraCost, 75.25);
  assert.equal(hf.lineOfSight(A, edge, 2, 4).forestExtraCost, 75.25);
  assert.equal(ring(hf, A, edge, 100, { innerMul: 3 }), 2);
  assert.equal(ring(hf, A, far, 100, { innerMul: 3 }), 0);
  assert.equal(ring(hf, A, edge, 100, { targetH: 4 }), 0);
  assert.equal(ring(hf, A, [64.5, 4.5], 100, { ringStep: 18, sampleStep: 6 }), 0);
});

test("起点计入林厚，隐蔽衰减与借视野射击的 45 步阈值各自独立", () => {
  const hf = field([[10, 45]]);
  const los = hf.lineOfSight(A, B);
  assert.equal(los.forestMeters, 45);
  assert.ok(los.forestExtraCost > 0);
  assert.equal(los.shootableWhenSpotted, true);
  assert.equal(field([[10, 46]]).lineOfSight(A, B).shootableWhenSpotted, false);
  assert.equal(hf.lineOfSight(A, B, 15, 15).forestMeters, 45);
  assert.equal(hf.lineOfSight(A, B, 16, 16).forestMeters, 0);
  assert.equal(hf.lineOfSight(A, B, 2, 2, { ignoreForest: true }).forestMeters, 0);
  assert.equal(ring(hf, A, B, 400, { ringStep: 6, ignoreForest: true }), 1);
});

test("近距规则不穿墙，烟幕和林厚各自累计", () => {
  const near = [50.5, 4.5], wall = field([], 30);
  assert.equal(wall.lineOfSight(A, near).blockedBy, "建筑");
  assert.equal(ring(wall, A, near, 100), 0);
  const hf = field([[20, 30]]);
  hf.setSmokes([{ x: 30.5, y: 4.5, r: 5 }]);
  assert.equal(hf.lineOfSight(A, near).visible, true);
  assert.equal(hf.lineOfSight(A, near).shootableWhenSpotted, false);
  const los = hf.lineOfSight(A, B);
  assert.equal(los.forestMeters, 30);
  assert.equal(los.blockedBy, "烟幕");
  assert.equal(los.requiredOptics, hf.lineOfSight(B, A).requiredOptics);
});

test("斜穿单格楼角时，林地步进不改变建筑遮挡", () => {
  const data = field([]).data;
  data.building[2 * data.info.height.w + 37] = 8;
  const hf = new HeightField(data);
  const b = [50, 0.8];
  for (const [from, to] of [[A, b], [b, A]]) {
    const los = hf.lineOfSight(from, to);
    assert.equal(los.blockedBy, "建筑");
    assert.equal(los.requiredOptics, Infinity);
  }
});

async function fixtures(t) {
  const units = [500, 10].map((optics, i) => ({
    id: i + 1, type: "Vehicle", stealth: 1, h: 2, vision: [optics, 0, 0],
  }));
  units.push(
    { id: 3, type: "Helicopter", stealth: 1, h: 5.2, vision: [400, 400, 0] },
    { id: 4, type: "Plane", stealth: 1, h: 3, vision: [400, 400, 400] },
    { id: 5, type: "Vehicle", stealth: 1, h: 2, vision: [100, 400, 800] },
  );
  t.mock.method(globalThis, "fetch", async () => Response.json({ units, specs: [] }));
  return loadUnits();
}

test("回放的敌军和补给堆共用穿林判定，近距不能只看平面投影", async (t) => {
  await fixtures(t);
  function observe(hf, a, b, unitId = 1) {
    const frame = {
      units: [a, b].map(([x, y], team) => ({ x, y, elev: 0, track: { team, netId: team + 1, unitId } })),
      supplies: [{ supply: { team: 1, netId: 3, x: b[0], y: b[1] } }],
    };
    const seen = computeTeamSpotted(frame, 0, hf, {});
    return [seen.spottedUnits.has(2), seen.spottedSupplies.has(3)];
  }
  const hf = field([[20, 50]]);
  assert.deepEqual(observe(hf, A, B), [false, false]);
  assert.deepEqual(observe(hf, B, A), [false, false]);
  assert.deepEqual(observe(field([]), A, B), [true, true]);
  const edge = [55.5, 4.5];
  assert.deepEqual(observe(hf, A, edge, 2), [true, false]); // 补给堆低 0.2 m
  hf.data.height[4 * hf.w + 55] = 2;
  assert.deepEqual(observe(hf, A, edge, 2), [false, false]);
});

test("FA 首次发现、已点亮、脱离、锁定、静默和补给堆走当前局规则", async t => {
  const defs = await fixtures(t);
  const fa = JSON.parse(readFileSync(new URL("../public/fa/units.json", import.meta.url), "utf8")).mechanics;
  const original = defs[0].vision[0];
  t.after(() => { defs[0].vision[0] = original; });
  defs[0].vision[0] = 250;
  const hf = field([]);
  const enemy = { x: 245.5, y: 4.5, elev: 0, track: { team: 1, netId: 2, unitId: 1, fa: { shots: [], locks: [], lowAltitude: [] } } };
  const frame = {
    fa, tMs: 10_000, units: [{ x: 10.5, y: 4.5, elev: 0, track: { team: 0, netId: 1, unitId: 1 } }, enemy],
    supplies: [{ supply: { team: 1, netId: 3, x: 115.5, y: 4.5 } }],
  };
  const seen = previous => computeTeamSpotted(frame, 0, hf, {}, previous);
  const first = seen();
  assert.ok(first.spottedUnits.has(2));
  assert.ok(!first.spottedSupplies.has(3));
  enemy.x = 285.5;
  assert.ok(!seen().spottedUnits.has(2));
  assert.ok(seen(first).spottedUnits.has(2));
  enemy.x = 340.5;
  const lost = seen(first);
  assert.ok(!lost.spottedUnits.has(2));
  enemy.track.fa.shots.push({ t: 1, flash: 1.1 });
  assert.ok(!seen(lost).spottedUnits.has(2));
  enemy.track.fa.locks.push({ t: 5000, end: 12000 });
  assert.ok(seen().spottedUnits.has(2));
  frame.tMs = 10001;
  assert.ok(!seen().spottedUnits.has(2));
  enemy.x = 285.5;
  frame.tMs = 12000;
  assert.ok(!seen().spottedUnits.has(2));
  const ba = computeTeamSpotted({ ...frame, fa: undefined }, 0, hf, {}, first);
  assert.ok(!ba.spottedUnits.has(2));
  assert.ok(ba.spottedSupplies.has(3));
});

test("摆放直升机按档位避障，降高越林时抬到 30 m，拆楼后回落", async (t) => {
  const { altitudeOf } = await vite.ssrLoadModule("/src/minis.ts");
  const heli = (await fixtures(t))[2];
  const hf = field([[200, 30]], 110);
  const mark = (x, alt) => ({ pts: [[x, 4.5]], alt });
  const flight = (x, alt) => altitudeOf(heli, mark(x, alt), hf);
  assert.equal(flight(10), 8);
  assert.equal(flight(10, "high"), 40);
  assert.equal(flight(210), 30);
  assert.equal(flight(210, "high"), 40);
  assert.equal(observer(heli, hf, [210, 4.5]).eye, 32.6);
  assert.equal(observer(heli, hf, A, false, flight(10, "high")).eye, 42.6);
  assert.equal(flight(110), 15);
  hf.setRubble([{ wx: 110.5, wz: 4.5, hx: 1, hz: 1, c: 1, s: 0, shape: "box" }], "ruin");
  assert.equal(flight(110), 8);
});

test("两档直升机目标共用低空观瞄，楼后和林后可藏，升高仍要看近端林线", async (t) => {
  const { Overlay } = await vite.ssrLoadModule("/src/overlay.ts");
  const ground = (await fixtures(t))[4];
  const visible = (hf, mode) => {
    const { optics, opts } = Overlay.prototype.viewshedParams.call({}, ground, mode, false, false);
    assert.equal(optics, 400);
    return ring(hf, A, B, optics, { ...opts, rays: 4, ringStep: 6 });
  };
  for (const hf of [field([], 150), field([[180, 50]])]) {
    assert.equal(visible(hf, "heli"), 0);
    assert.equal(visible(hf, "heli_high"), 1);
  }
  assert.equal(visible(field([[20, 50]]), "heli_high"), 0);
  // 林区正上方的目标已抬升，林外的低飞机在同一片林后仍可藏身。
  assert.equal(visible(field([[240, 80]]), "heli"), 1);
  // 在斜线穿出树冠处切开，只计算树冠内约 20 米。
  const edge = field([[90, 60]]);
  assert.ok(edge.lineOfSight(A, B, 2, 41.5).forestMeters <= 21);
  assert.equal(visible(edge, "heli_high"), 1);
});

test("回放两端使用实录机高加机身半高，不重复避障，升降中也不保底", async (t) => {
  await fixtures(t);
  const { ReplayPlayer } = await vite.ssrLoadModule("/src/replay-view.ts");
  const ground = { x: A[0], y: A[1], elev: 0, track: { team: 0, netId: 1, unitId: 5 } };
  const air = (elev, unitId = 3) => ({ x: B[0], y: B[1], elev, track: { team: 1, netId: 2, unitId } });
  function spotted(hf, e, team = 0, g = ground) {
    return computeTeamSpotted({ units: [g, e], supplies: [] }, team, hf, {}).spottedUnits.has(team ? 1 : 2);
  }
  for (const hf of [field([], 150), field([[180, 50]])]) {
    for (const team of [0, 1]) {
      assert.equal(spotted(hf, air(8), team), false);
      assert.equal(spotted(hf, air(40), team), true);
    }
  }
  const hf = field([[20, 50], [300, 20]]);
  assert.equal(spotted(hf, air(40)), false);
  assert.equal(spotted(hf, air(80, 4)), true);
  assert.equal(spotted(field([]), air(8), 0, { ...ground, track: { ...ground.track, unitId: 1 } }), false);
  const u = air(2.5);
  hf.data.height.fill(100);
  u.elev += 100;
  const ui = ReplayPlayer.prototype.resolveUnitEye.call({ view: { hf } }, u);
  assert.equal(ui.eye, 5.1);
  const ray = t.mock.method(hf, "lineOfSight");
  spotted(hf, u);
  spotted(hf, u, 1);
  assert.equal(ray.mock.calls[0].arguments[3], ui.eye);
  assert.equal(ray.mock.calls[1].arguments[2], ui.eye);
});
