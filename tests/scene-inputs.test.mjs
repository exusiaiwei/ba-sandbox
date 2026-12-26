import assert from "node:assert/strict";
import { test } from "node:test";
import { HeightField } from "../src/heightfield.ts";
import { createScenario } from "../src/scenario.ts";
import { planningInputs } from "../src/scene-inputs.ts";
import { decodeMapGrids } from "../src/maps.ts";

test("同一张底图上，规划标记和副本独立产生烟幕与废墟，撤销后清空", () => {
  const map = "test";
  const plan = createScenario({ id: "plan", map });
  const trial = plan.fork("trial");
  const buildings = { hasBuilding: id => id === 8, findBuilding: () => ({ idx: 9 }) };
  const read = scene => planningInputs(scene.observe().marks, buildings);
  const mark = { map, color: "neutral", at: 1, pts: [[30, 50]] };
  trial.execute({ type: "put", mark: { ...mark, id: "a", type: "smoke" } });
  trial.execute({ type: "put", mark: { ...mark, id: "b", type: "rubble", bldIdx: 8 } });
  plan.execute({ type: "put", mark: { ...mark, id: "c", type: "rubble" } });
  assert.deepEqual(read(plan), { smokes: [], rubbleIds: [9] });
  assert.deepEqual(read(trial), { smokes: [{ x: 30, y: 50, r: 45 }], rubbleIds: [8] });
  trial.execute({ type: "undo" });
  trial.execute({ type: "undo" });
  assert.deepEqual(read(trial), { smokes: [], rubbleIds: [] });
  assert.deepEqual(read(plan).rubbleIds, [9]);
  assert.throws(() => planningInputs(plan.observe().marks), /建筑索引/);
});

test("烟墙保留两端和转折点，按半径展开", () => {
  const { smokes } = planningInputs([{ type: "smoke", pts: [[0, 0], [20, 0], [20, 10]], r: 10 }]);
  assert.deepEqual(smokes.map(s => [s.x, s.y, s.r]), [[0,0,10], [10,0,10], [20,0,10], [20,10,10]]);
});

test("地形高度和建筑使用不同通道，地物允许独立分辨率", () => {
  const info = { height: { w: 2, h: 1, base: -1 }, landcover: { w: 1, h: 1 } };
  const hp = Uint8Array.of(0, 100, 8, 255, 1, 44, 0, 255);
  const lp = Uint8Array.of(2, 2, 2, 255);
  const data = decodeMapGrids(info, hp, lp);
  assert.deepEqual([...data.height], [0, 2]);
  assert.deepEqual([...data.building], [2, 0]);
  assert.deepEqual([...data.landcover], [2]);
  assert.throws(() => decodeMapGrids(info, lp, hp), /尺寸/);
});

test("共用建筑底图的两个高度场，仅拆楼场景变化，复原后可再次拆除", () => {
  const grid = { w: 80, h: 12, px: 1 };
  const n = grid.w * grid.h;
  const map = {
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  };
  map.building[6 * grid.w + 40] = 15;
  const a = new HeightField(map), b = new HeightField(map);
  const ruin = { wx: 40.5, wz: 6.5, hx: 1, hz: 1, s: 0, c: 1, shape: "box" };
  for (let i = 0; i < 2; i++) {
    a.setRubble([ruin], "ruin");
    assert.equal(a.isRubble(40, 6), true);
    assert.equal(a.building(40, 6), 1.5);
    assert.equal(b.isRubble(40, 6), false);
    assert.equal(b.building(40, 6), 15);
    a.setRubble([], "");
    assert.equal(a.building(40, 6), 15);
    assert.equal(a.isRubble(40, 6), false);
  }
});
