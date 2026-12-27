import assert from "node:assert/strict";
import test from "node:test";
import { AIRY, ENAMEL_FINISHES, ENGRAVED, mapTabletopColor, normalizeHex, renderEnamelMaster } from "../src/board/enamel.ts";
import { resolveAppearance } from "../src/appearance.ts";

test("战棋色保留十个玩家的色差，暗绿避开草地，其他颜色原样保留", () => {
  const colors = ["#0023da", "#00ff66", "#008f0e", "#b9fa74", "#062b00",
    "#e52c23", "#ffb606", "#6a0400", "#dc7a76", "#fe5403"];
  assert.equal(new Set(colors.map(mapTabletopColor)).size, 10);
  assert.equal(mapTabletopColor("#062B00"), "#3b8f82");
  assert.equal(mapTabletopColor("#3b8bf6"), mapTabletopColor("#0023da"));
  assert.equal(mapTabletopColor("#ABC"), "#aabbcc");
  assert.equal(normalizeHex("bad-token"), "#4e88e0");
});

test("三通道母版的透明区、外边、釉面和骨线各自独立，换色不修改母版", () => {
  const src = new Uint8ClampedArray([0,0,0,255, 0,0,255,255, 0,255,0,255, 255,0,0,255]);
  const first = src.slice();
  const a = renderEnamelMaster(src, 4, 1, "#0023da");
  const b = renderEnamelMaster(src, 4, 1, "#0023da", AIRY);
  const c = renderEnamelMaster(src, 4, 1, "#0023da", ENGRAVED, false);
  assert.deepEqual(src, first);
  assert.equal(a[3], 0);
  assert.deepEqual([...a.slice(4, 8)], [6, 8, 7, 247]);
  assert.ok(a[11] > b[11] && b[11] > 0);
  assert.equal(a[15], 255);
  assert.notDeepEqual(a.slice(12), c.slice(12));
  assert.deepEqual(a.slice(0, 8), c.slice(0, 8));
});

test("各工艺共用 CV 母版，细孔、骨线和透明区不因上色丢失", () => {
  const src = new Uint8ClampedArray([0,0,0,255, 0,10,0,255, 255,0,0,255, 120,180,185,255,
    0,0,255,255, 0,11,0,255, 255,255,255,255, 0,255,0,255]);
  const first = src.slice();
  const draw = finish => renderEnamelMaster(src, 4, 2, "#0023da", finish);
  const pack = finish => resolveAppearance([{ schema: 1, revision: "1", id: "local", board: { finish } }]);
  const results = new Set();
  for (const f of ENAMEL_FINISHES) {
    const image = draw(pack(f).board.finish);
    assert.deepEqual(image.slice(0, 8), new Uint8ClampedArray(8));
    assert.equal(image[11], 255);
    assert.ok(image[19] > 0 && image[23] > 0);
    assert.equal(image[27], 255);
    assert.deepEqual(image, renderEnamelMaster(src, 4, 2, "#3b8bf6", f));
    results.add(image.join());
  }
  assert.equal(results.size, ENAMEL_FINISHES.length);
  assert.deepEqual(draw("engraved"), draw(ENGRAVED));
  assert.deepEqual(draw("airy"), draw(AIRY));
  assert.throws(() => pack("unknown"));
  assert.deepEqual(src, first);
});

test("三档罩釉逐步加深阵营色，保留精雕外缘、空隙和顶光", () => {
  const row = [0,0,120,255, 0,10,0,255, 0,110,255,255, 255,0,0,255];
  const src = new Uint8ClampedArray([...row, ...row]);
  const draw = (finish, color) => renderEnamelMaster(src, 4, 2, color, finish);
  for (const [color, channel] of [["#0023da", 2], ["#e52c23", 0], ["#008f0e", 1]]) {
    const base = draw("engraved", color);
    let prev = base;
    for (const f of ["glaze-thin", "glaze-medium", "glaze-rich"]) {
      const sample = draw(f, color);
      assert.deepEqual(sample.slice(0, 8), base.slice(0, 8));
      assert.ok(sample[8 + channel] > prev[8 + channel]);
      assert.ok(sample[8 + channel] > sample[24 + channel]);
      assert.ok(sample[12 + channel] > sample[8 + channel]);
      prev = sample;
    }
    assert.ok(draw("painted", color)[8 + channel] > prev[8 + channel]);
  }
});
