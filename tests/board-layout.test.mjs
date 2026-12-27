import test from "node:test";
import assert from "node:assert/strict";
import { layoutRoof, roofNames } from "../src/board/layout.ts";
import { classicGeometry, sideGeometry } from "../src/board/piece-geometry.ts";

const piece = (name, mode = "plan") => ({ name, mode, maxWidth: 158, iconHeight: 28 });
const classic = (mode = "plan") => classicGeometry(piece("马润", mode), false);
const side = name => sideGeometry(piece(name), false);

test("默认标牌维持规划与回放的行距", () => {
  for (const [mode, step] of [["plan", 54], ["replay", 48]]) {
    const { slots } = layoutRoof(Array(4).fill(classic(mode)), 1, false, 6);
    assert.deepEqual(slots.map(s => s.y), [-26, -26, -26 - step, -26 - step]);
    assert.equal(slots[1].index, 1);
    assert.equal(slots[0].x, -slots[1].x);
  }
});

test("四班非对称标牌同楼，底排居中，上下两排各按最大外扩量计算", () => {
  const members = [side("马润"), side("海军陆战队突击步兵班"), classic(), side("山地步兵")];
  const { slots, span, height } = layoutRoof(members, 1, false, 6);
  const boxes = slots.map(({ index, x, y }) => {
    const { left, right, top, bottom } = members[index].layout;
    return { left: x - left, right: x + right, top: y - top, bottom: y + bottom };
  });
  assert.equal(boxes[0].left, -boxes[1].right);
  assert.equal(boxes[1].right - boxes[0].left - span, 12);
  for (const [a, b] of [[0, 1], [2, 3]]) assert.equal(boxes[b].left - boxes[a].right, 6);
  assert.equal(Math.min(boxes[0].top, boxes[1].top) - Math.max(boxes[2].bottom, boxes[3].bottom), 6);
  assert.equal(height, -Math.min(...boxes.map(b => b.top)));
  const varied = [...members];
  varied[2] = { ...members[2], layout: { ...members[2].layout, top: 20, bottom: 36 } };
  const raised = layoutRoof(varied, 1, false, 6);
  assert.equal(raised.slots[2].y, slots[2].y - 36);
  assert.equal(raised.height, height + 36);
});

test("折叠保留全部班，背面偏移由棋子指定", () => {
  const geometry = side("山地步兵");
  const { slots } = layoutRoof(Array(4).fill(geometry), 2, true, 6);
  assert.equal(slots[0].index, 2);
  assert.deepEqual(slots.map(s => s.stack), [0, 1, 2, 3]);
  assert.equal(slots[1].x - slots[0].x, geometry.stackOffset.x);
  assert.equal(slots[1].y - slots[0].y, geometry.stackOffset.y);
});

test("同楼并排使用四字母名的固定间距，长名、隐藏名称和选择不改变列宽", () => {
  for (const measure of [classicGeometry, sideGeometry]) {
    for (const mode of ["plan", "replay"]) {
      const metrics = name => ({ ...piece(name, mode), maxWidth: measure === classicGeometry ? 96 : 144 });
      const kord = measure(metrics("Kord"), false);
      const ref = layoutRoof([kord, kord], 0, false, 6);
      const pitch = ref.slots[1].x - ref.slots[0].x;
      if (measure === classicGeometry) assert.equal(pitch, mode === "plan" ? 64 : 60);
      for (const compact of [false, true]) {
        const members = ["Gornostrelki", "Marines", "海军陆战队突击步兵班", "甲"].map((name, i) =>
          measure(metrics(name), compact && i !== 1, true));
        const layout = layoutRoof(members, 1, false, 6);
        assert.equal(layout.span, ref.span);
        assert.deepEqual(layout.slots.map(s => s.x), [...ref.slots, ...ref.slots].map(s => s.x));
        const three = layoutRoof(members.slice(0, 3), 2, false, 6);
        assert.equal(three.slots[2].x - three.slots[1].x, pitch);
        assert.equal(three.slots[1].x - three.slots[0].x, pitch);
        for (const { layout, nameBounds } of members) {
          if (!nameBounds) continue;
          assert.ok(nameBounds.x >= -layout.left && nameBounds.x + nameBounds.width <= layout.right);
        }
      }
    }
  }
});

test("同名注记只合并相邻同排的班，叠放背面不重复显名", () => {
  const members = Array(4).fill(classic());
  const rows = layoutRoof(members, 0, false, 6);
  assert.deepEqual([...roofNames(rows.slots, Array(4).fill("Kord"))], [[1, 64], [2, 64]]);
  const folded = layoutRoof(members, 0, true, 6);
  assert.deepEqual([...roofNames(folded.slots, Array(4).fill("Kord"))], [[0, 0]]);
  const mixed = layoutRoof(members.slice(0, 3), 1, false, 6);
  assert.deepEqual([...roofNames(mixed.slots, ["Kord", "PTRK Kornet", "Kord"])], [[0, 0], [1, 0], [2, 0]]);
});
