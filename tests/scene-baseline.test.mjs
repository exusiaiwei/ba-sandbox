import assert from "node:assert/strict";
import { test } from "node:test";
import { createUnitCatalog } from "../src/units.ts";
import { HeightField } from "../src/heightfield.ts";
import { sampleUnitAt, computeTeamSpotted, trackDefinitions } from "../src/replay.ts";

test("回放基线：同一次交错采样，阵营、距离、烟幕各自生效", () => {
  const units = [1, 0.8].map((stealth, i) => ({
    id: i + 1, type: "Vehicle", stealth, h: 2, vision: [700, 0, 0],
  }));
  const catalog = createUnitCatalog({ units, specs: [] });
  const grid = { w: 600, h: 8, px: 1 };
  const n = grid.w * grid.h;
  const hf = new HeightField({
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  });
  const tracks = [[10, 10], [550, 590]].map((x, team) => ({
    ...trackDefinitions(catalog, team + 1), team, unitId: team + 1, netId: team + 1, spawnMs: 0, despawnMs: 4000,
    t: [0, 4000], x, y: [4, 4], elev: [0, 0], yaw: [0, 0], garrison: [],
  }));
  const observe = (ms, team) => {
    const frame = {
      units: tracks.map(track => ({ track, ...sampleUnitAt(track, ms) })),
      supplies: [],
    };
    return [...computeTeamSpotted(frame, team, hf, { garrisonAt: () => null }).spottedUnits];
  };
  assert.deepEqual(observe(1000, 0), [2]); // 1100 m
  assert.deepEqual(observe(3000, 0), []);  // 1140 m
  assert.deepEqual(observe(3000, 1), [1]);
  hf.setSmokes([{ x: 200, y: 4, r: 45 }]);
  assert.deepEqual(observe(1000, 0), []);
  hf.setSmokes([]);
  assert.deepEqual(observe(1000, 0), [2]);
});
