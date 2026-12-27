import assert from "node:assert/strict";
import test from "node:test";
import { appearanceController, getAppearance, getFieldPalette } from "../src/appearance.ts";
import { FIELD_PALETTES, fieldPalettes, objectiveRim, ORIGINAL_MARKS } from "../src/board/field-palette.ts";
import { mapTabletopColor } from "../src/board/enamel.ts";
import { ReplayColors, LABEL_COLORS } from "../src/replay-colors.ts";
import { COLORS } from "../src/mark-colors.ts";

const roster = Array.from({ length: 10 }, (_, id) => ({ id, team: id % 2, slotIdx: Math.floor(id / 2) }));
const pack = fieldPalette => [{ schema: 1, id: "field", revision: "1", board: { fieldPalette } }];

test("十人色槽、本人和阵营切换独立于配色，战棋珐琅保留原来的剪影色", () => {
  for (const own of [0, 1]) {
    const self = 4 + own;
    const base = new ReplayColors(roster, own, self);
    for (const key of FIELD_PALETTES) {
      const field = fieldPalettes[key];
      const view = new ReplayColors([...roster].reverse(), own, self, field.labels);
      assert.equal(view.player(self, own), view.team(own));
      assert.equal(view.team(1 - own), field.labels.enemies[0]);
      assert.equal(new Set(roster.map(p => view.player(p.id, p.team))).size, 10);
      for (const p of roster) {
        const hex = view.player(p.id, p.team);
        assert.equal(field.original(hex), base.player(p.id, p.team));
        if (key === "enamel") assert.equal(hex, mapTabletopColor(base.player(p.id, p.team)));
        if (!field.classic) assert.equal(mapTabletopColor(hex), hex);
      }
    }
  }
});

test("只切换本机外观时标注跟随战场配色，现版保留旧色", async () => {
  const control = appearanceController(() => {});
  assert.equal(getAppearance().board.fieldPalette, "bright");
  assert.equal(getAppearance().board.finish, "glaze-medium");
  for (const key of [...FIELD_PALETTES, "classic"]) {
    assert.ok(await control.switchTo(async () => pack(key)));
    const f = getFieldPalette();
    assert.equal(f, fieldPalettes[key]);
    for (const k of Object.keys(COLORS)) {
      assert.equal(COLORS[k].hex, f.marks[k]);
      if (f.classic) assert.equal(COLORS[k].hex, ORIGINAL_MARKS[k]);
    }
    if (f.classic) assert.equal(f.labels, LABEL_COLORS);
    else {
      assert.equal(COLORS.own.hex, f.labels.player);
      assert.equal(COLORS.enemy.hex, f.labels.enemies[0]);
      assert.equal(COLORS.route.hex, f.labels.allies[0]);
      assert.equal(COLORS.warn.hex, f.labels.enemies[1]);
    }
  }
});

test("占点收角只改绘制几何，短边限幅，退化或非矩形点沿用原边界", () => {
  const poly = [[10, 0], [110, 0], [110, 20], [10, 20]];
  const before = structuredClone(poly);
  const rim = objectiveRim(poly);
  assert.deepEqual(poly, before);
  assert.equal(rim.length, 20);
  assert.deepEqual(rim[0], [10, 1.2]);
  assert.ok(rim.every(([x, y]) => x >= 10 && x <= 110 && y >= 0 && y <= 20));
  assert.equal(objectiveRim([[1, 0], [1, 0], [1, 1], [0, 1]]).length, 4);
  const other = poly.slice(1);
  assert.equal(objectiveRim(other), other);
});
