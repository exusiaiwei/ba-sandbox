import { test } from "node:test";
import assert from "node:assert/strict";
import { PieceMotion } from "../src/board/piece-motion.ts";

const a = Object.freeze({ id: "a", type: "unit", pts: [[23, 10]] });
const b = Object.freeze({ id: "b", type: "unit", pts: [[35, 40]] });

test("编队同帧轻压、提起，保持时不空转，松手一次落定", () => {
  let draws = 0;
  const motion = new PieceMotion(() => draws++);
  motion.pick([a, b]);
  motion.advance(1000);
  motion.advance(1036);
  assert.ok(motion.lift("a") < 0);
  assert.equal(motion.lift("b"), motion.lift("a"));
  motion.advance(1150);
  const settled = draws;
  motion.advance(4000);
  assert.equal(draws, settled);
  assert.equal(motion.lift("a"), 1);
  motion.land([a, b]);
  motion.advance(4100);
  assert.equal(motion.lift("b"), 1);
  motion.advance(4200);
  assert.ok(motion.lift("a") < 0);
  motion.advance(4253);
  assert.ok(motion.lift("b") > 0 && motion.lift("b") < .2);
  motion.advance(4322);
  assert.equal(motion.lift("a"), 0);
  assert.equal(motion.active, false);
});

test("未提稳就松手，从当前高度落下。放新棋只演落下，撤销、删除、还原和换场都不重播", () => {
  const motion = new PieceMotion(() => {});
  motion.pick([a]);
  motion.advance(0);
  motion.advance(76);
  const height = motion.lift("a");
  assert.ok(height > 0 && height < 1);
  motion.land([a, b]);
  motion.advance(77);
  assert.equal(motion.lift("a"), height);
  assert.equal(motion.lift("b"), 1);
  motion.retain([{ ...a, color: "enemy" }, b]);
  assert.equal(motion.lift("a"), height);
  motion.retain([{ ...a, pts: [[12, 8]] }]);
  motion.retain([a, b]);
  assert.equal(motion.active, false);
  motion.pick([a, b]);
  motion.cancel([a]);
  motion.advance(110);
  motion.advance(310);
  assert.equal(motion.lift("a"), 0);
  assert.equal(motion.lift("b"), 1);
  motion.clear();
  assert.equal(motion.active, false);
});

test("开启减少动态效果会立即停下，关闭后只响应新的手势", () => {
  const motion = new PieceMotion(() => {});
  motion.land([a]);
  motion.reduce(true);
  motion.pick([b]);
  motion.land([b]);
  assert.equal(motion.active, false);
  motion.reduce(false);
  motion.advance(100);
  assert.equal(motion.active, false);
  motion.land([b]);
  assert.equal(motion.lift("b"), 1);
});
