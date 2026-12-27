import test from "node:test";
import assert from "node:assert/strict";
import { classicGeometry, sideGeometry } from "../src/board/piece-geometry.ts";

test("默认棋子保留规划、回放、远景三种行列占位", () => {
  const metrics = { mode: "plan", maxWidth: 96, name: "Very long unit name", iconHeight: 28 };
  assert.deepEqual(classicGeometry(metrics, false).layout, { left: 48, right: 48, top: 48, bottom: 0 });
  const replay = { ...metrics, mode: "replay", iconHeight: 23 };
  assert.deepEqual(classicGeometry(replay, false).layout, { left: 44, right: 44, top: 42, bottom: 0 });
  assert.equal(classicGeometry(replay, true).layout.left, 27);
});

test("侧注棋子的主点击区域、框选点不随名称或缩略状态漂移", () => {
  for (const mode of ["plan", "replay"]) {
    for (const maxWidth of [80, 96, 154, 200]) {
      const m = { maxWidth, mode, name: "海军陆战队突击步兵班", iconHeight: 28 };
      const long = sideGeometry(m, false);
      const short = sideGeometry({ ...m, name: "马润" }, false);
      const compact = sideGeometry(m, true);
      assert.notEqual(long.layout.left, long.layout.right);
      assert.equal(long.layout.top + long.layout.bottom, 62);
      assert.ok(long.layout.right >= short.layout.right);
      assert.ok(short.layout.right > compact.layout.right);
      assert.equal(compact.hits.length, 1);
      for (const item of [long, short, compact]) {
        assert.deepEqual(item.selectionPoint, long.selectionPoint);
        assert.deepEqual(item.hits[0], long.hits[0]);
        assert.ok(item.layout.left + item.layout.right <= maxWidth);
        for (const rect of item.hits) {
          assert.ok(rect.x >= -item.layout.left && rect.x + rect.width <= item.layout.right);
          assert.ok(rect.y >= -item.layout.top && rect.y + rect.height <= item.layout.bottom);
        }
      }
    }
  }
});

test("独立长名称避让保留完整宽度，驻楼排版仍使用受限的占位", () => {
  const metrics = { mode: "replay", iconHeight: 23, maxWidth: 96, name: "Green Berets Punishers" };
  const full = classicGeometry(metrics, false);
  assert.equal(full.layout.left + full.layout.right, 88);
  assert.ok(full.nameBounds.width > 123);
  assert.equal(classicGeometry(metrics, true).nameBounds, undefined);
  const side = sideGeometry(metrics, false);
  assert.deepEqual(side.nameBounds, side.hits[1]);
});
