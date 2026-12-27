import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sameLoadout, shiftedUnits } from "../src/unit-selection.ts";
import { createUnitCatalog } from "../src/units.ts";

const catalog = createUnitCatalog(JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))));
const mark = { type: "unit", color: "own", unitId: 129, pts: [[92, 3]], id: "a" };

test("双击选同型按阵营和实际改装区分，显式默认值等于未改装", () => {
  const slot = catalog.unitDef(129).mods[0];
  const matches = patch => sameLoadout(mark, { ...mark, ...patch }, catalog);
  assert.ok(matches({ mods: { [slot.id]: slot.def } }));
  assert.ok(!matches({ mods: { [slot.id]: slot.opts.find(o => o.id !== slot.def).id } }));
  assert.ok(!matches({ color: "enemy" }));
  assert.ok(!matches({ unitId: 235 }));
});

test("抵达图边时整组限位，复制时优先向空旷侧偏移，吸附独立计算", () => {
  const pair = [mark, { ...mark, id: "b", pts: [[62, 33]], unitId: 57 }];
  const move = (delta, copy = false) => shiftedUnits(pair, delta, [100, 100], copy,
    (id, p) => ({ p, roof: id === 57 ? 6 : undefined })).map(e => e.patch);
  assert.deepEqual(move([40, -40]), [
    { pts: [[100, 0]], roof: undefined }, { pts: [[70, 30]], roof: 6 },
  ]);
  assert.deepEqual(move([20, 20], true).map(p => p.pts[0]), [[72, 23], [42, 53]]);
});
