// 可移除的离线验收。目录由命令行显式指定，无联网、站点登记、地图下载或文档写入。
import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import config from "../vite.config.ts";
import { bindPlanningProfile } from "../src/planning-profile.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { createUnitCatalog } from "../src/units.ts";
import { validateUnitData } from "../src/catalog-validation.ts";

const [, , declaration, file] = process.argv;
if (!declaration || !file) throw new Error("需要本地实验清单和匹配单位表的路径");
const read = path => JSON.parse(readFileSync(path, "utf8"));
const manifest = JSON.parse(config().define.__SITE_ENVIRONMENT__);
const site = { id: manifest.unitsRevision, rules: manifest.rules,
  catalog: createUnitCatalog(validateUnitData(read(new URL("../public/units.json", import.meta.url)))) };
const profile = read(declaration);
const { environment, excluded, capabilities } = await bindPlanningProfile(manifest, profile, Uint8Array.from(readFileSync(file)).buffer);
const shape = { w: 600, h: 12, px: 1 }, n = shape.w * shape.h;
const map = { info: { size: [600, 12], slug: "strip", height: shape, landcover: shape },
  height: new Float32Array(n), landcover: new Uint8Array(n), building: new Float32Array(n) };
map.landcover[6 * shape.w + 180] = 2;
const unit = (id, unitId, x) => ({ id, unitId, type: "unit", pts: [[x, 6]], map: "strip",
  color: id === "observer" ? "own" : "enemy", at: 1 });
const scene = (id, environment) => createPlanningSession({ id, environment, map, mapRevision: "strip-1",
  marks: [unit("observer", 235, 30), unit("target", 57, 180)] });
const query = { type: "visibility", from: "observer", to: "target" };
const a = scene("site", site), original = a.observe(), before = a.query(query);
const b = scene("experiment", environment), other = b.query(query);
const extra = environment.catalog.units.find(u => !site.catalog.unitDef(u.id) && u.type === "Infantry");
if (extra) {
  b.execute({ type: "put", mark: unit("extra", extra.id, 330) });
  assert.equal(b.query({ type: "unit", id: "extra" }).name, extra.name);
  b.execute({ type: "undo" });
}
assert.equal(a.observe(), original);
assert.deepEqual(a.query(query), before);
console.log(profile.name, profile.version, { units: environment.catalog.units.length, excluded, extra: extra?.name, capabilities });
console.table([["站点", before], ["实验", other], ["返回站点", a.query(query)]]
  .map(([name, v]) => ({ name, distance: v.distance, range: v.range, detected: v.detected })));
