import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createVisionRules, DEFAULT_VISION_RULES, FOREST, forestTotalCost, HeightField, smokeTotalCost,
} from "../src/heightfield.ts";
import { groundScan } from "../src/fog-scan.ts";

function map() {
  const grid = { w: 240, h: 32, px: 1 };
  const n = grid.w * grid.h;
  return {
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(n),
    building: new Float32Array(n),
    landcover: Uint8Array.from({ length: n }, (_, i) =>
      i % grid.w >= 20 && i % grid.w < 55 ? FOREST : 0),
  };
}

test("同一底图绑定独立的视野规则，原参数和序列化副本都不能改变场上判定", () => {
  const data = map();
  const a = new HeightField(data);
  const params = JSON.parse(JSON.stringify(createVisionRules({
    forestHeight: 10, maxShootableForest: 34, minDetectDist: 60, smokeHeight: 8,
  })));
  const b = new HeightField(data, params);
  params.forestHeight = 99;
  assert.ok(Object.isFrozen(b.rules));
  assert.equal(b.rules.forestHeight, 10);
  assert.equal(a.rules, DEFAULT_VISION_RULES);
  assert.throws(() => createVisionRules({ smokeHeight: NaN }), /smokeHeight/);
  assert.throws(() => createVisionRules({ forestCover: 0 }), /倍率/);
  const from = [10.5, 12.5], to = [70.5, 12.5];
  assert.equal(a.lineOfSight(from, to, 12, 12).forestMeters, 35);
  assert.equal(b.lineOfSight(from, to, 12, 12).forestMeters, 0);
  assert.equal(a.lineOfSight(from, to).shootableWhenSpotted, true);
  assert.equal(b.lineOfSight(from, to).shootableWhenSpotted, false);
  assert.equal(a.lineOfSight(from, to).forestExtraCost, 75.25);
  assert.equal(b.lineOfSight(from, to).forestExtraCost, 0);
  const smoke = [{ x: 65, y: 12.5, r: 3 }];
  a.setSmokes(smoke);
  b.setSmokes(smoke);
  assert.equal(a.lineOfSight(from, to, 12, 12).blockedBy, "烟幕");
  assert.equal(b.lineOfSight(from, to, 12, 12).blockedBy, null);
  const opts = { rays: 4, ringStep: 1, targetH: 12 };
  assert.equal(a.viewshed(from, 12, 80, opts).vis[60], 0);
  assert.equal(b.viewshed(from, 12, 80, opts).vis[60], 1);
});

test("林地和烟幕不同系数按逐米累加计算，林地斜率可设为零", () => {
  for (const [base, slope] of [[-5, 0.5], [2, 0.125], [0, 0], [1.25, 0]]) {
    const rules = createVisionRules({
      forestOpacity: base, forestMultiplay: slope, smokeOpacity: 2, smokeMultiplay: slope,
    });
    let forest = 0, smoke = 0;
    for (let n = 1; n <= 120; n++) {
      forest += Math.max(1, base + slope * n);
      smoke += 2 + slope * n;
      assert.equal(forestTotalCost(n, rules), forest);
      assert.equal(smokeTotalCost(n, rules), smoke);
    }
    const field = new HeightField(map(), rules);
    const los = field.lineOfSight([10.5, 12.5], [110.5, 12.5]);
    assert.equal(los.requiredOptics, 101 + forestTotalCost(35, rules) - 35);
  }
});

test("迷雾 Worker 消息处理与同步计算的视域逐字节一致", async t => {
  // 直接调用 Worker 入口，模拟消息克隆与返回缓冲区的移交。
  let reply;
  globalThis.self = {
    postMessage(data, options) { reply = structuredClone(data, options); },
  };
  t.after(() => { delete globalThis.self; });
  await import("../src/fog-worker.ts");
  const send = data => self.onmessage({ data: structuredClone(data) });
  const data = map();
  const observers = [{ x: 10.5, y: 12.5, eye: 2, optics: 120, inBuilding: false }];
  const smoke = [{ x: 70, y: 12.5, r: 8 }];
  const short = createVisionRules({ forestHeight: 1, smokeHeight: 1, minDetectDist: 20 });
  const results = [];
  for (const rules of [DEFAULT_VISION_RULES, short, DEFAULT_VISION_RULES]) {
    const field = new HeightField(data, rules);
    field.setSmokes(smoke);
    send({ ...data, rules });
    send({ observers, smoke });
    assert.deepEqual(reply, observers.map(u => groundScan(field, u)));
    results.push(reply[0].vis);
  }
  assert.notDeepEqual(results[0], results[1]);
  assert.deepEqual(results[0], results[2]);
});
