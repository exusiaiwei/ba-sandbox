import assert from "node:assert/strict";
import test from "node:test";
import { AIRY, ENGRAVED, mapTabletopColor, normalizeHex, renderEnamelMaster } from "../src/board/enamel.ts";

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
