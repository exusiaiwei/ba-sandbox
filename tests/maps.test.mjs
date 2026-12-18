import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../public/maps/", import.meta.url);
const read = file => JSON.parse(readFileSync(new URL(file, root), "utf8"));
const index = read("index.json");

test("地图清单与场景、地形及实例文件一致", () => {
  assert.equal(new Set(index.map(m => m.slug)).size, index.length);
  assert.equal(new Set(index.map(m => m.scene)).size, index.length);
  for (const {slug, size, caps} of index) {
    const map = read(`${slug}/map.json`);
    assert.equal(map.slug, slug);
    assert.deepEqual(map.size, size, slug);
    assert.equal(map.caps.length, caps, slug);
    for (const layer of ["height", "landcover"]) {
      const {w, h, px} = map[layer];
      assert.deepEqual([w * px, h * px], size, slug);
      const png = readFileSync(new URL(`${slug}/${layer}.png`, root));
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [w, h], slug);
    }
    if (map.tactical) assert.ok(statSync(new URL(`${slug}/tactical.png`, root)).size, slug);
    for (const [layer, stride] of [["buildings", 32], ["trees", 8]]) {
      const bytes = statSync(new URL(`${slug}/${layer}.bin`, root)).size;
      assert.ok(bytes > 0, slug);
      assert.equal(bytes, map[layer].count * stride, slug);
    }
  }
});

test("1.5 的两张联机地图有双边部署点，战役图不套用对战点位", () => {
  for (const [scene, slug, online] of [
    ["Tallinn Fortress", "tallinn-fortress", true],
    ["NuclearLenin", "nuclear-lenin", true],
    ["Vyborg", "vyborg", false],
    ["Kronstadt", "kronstadt", false],
  ]) {
    assert.equal(index.find(m => m.scene === scene)?.slug, slug);
    const map = read(`${slug}/map.json`);
    assert.equal(map.tactical, true);
    assert.equal(map.caps.length, online ? 9 : 0);
    assert.equal(map.spawns.length, online ? 14 : 0);
    if (online) for (const team of [0, 1]) {
      const units = map.spawns.filter(s => s.team === team).map(s => s.unit);
      assert.deepEqual(new Set(units), new Set(["ground", "helicopter", "aircraft"]));
    }
  }
});
