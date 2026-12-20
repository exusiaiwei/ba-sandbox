import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

// 用浏览器同一套 TS 模块和固定的单位属性，不依赖玩家回放或当前版本的配平。
const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const { HeightField, FOREST, forestTotalCost } = await vite.ssrLoadModule("/src/heightfield.ts");
const { computeTeamSpotted } = await vite.ssrLoadModule("/src/replay.ts");
const { loadUnits } = await vite.ssrLoadModule("/src/units.ts");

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

test("回放的敌军和补给堆共用穿林判定，近距不能只看平面投影", async (t) => {
  const units = [500, 10].map((optics, i) => ({
    id: i + 1, type: "Vehicle", stealth: 1, h: 2, vision: [optics, 0, 0],
  }));
  t.mock.method(globalThis, "fetch", async () => Response.json({ units, specs: [] }));
  await loadUnits();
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
