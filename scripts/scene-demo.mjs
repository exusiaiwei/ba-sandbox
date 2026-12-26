// npm run demo:scene   在沙盘自带的黑色海岸地图上跑一个本地规划实验。
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { decodeMapGrids } from "../src/maps.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { createUnitCatalog } from "../src/units.ts";
import { DEFAULT_VISION_RULES } from "../src/vision-rules.ts";

const slug = "black-coast";
const load = name => readFile(new URL("../public/" + name, import.meta.url));
const [units, metadata, heights, cover, buildings] = await Promise.all([
  load("units.json"), ...["map.json", "height.png", "landcover.png", "buildings.bin"].map(f => load(`maps/${slug}/${f}`)),
]);
const info = JSON.parse(metadata);
const rgba = data => sharp(data).toColourspace("srgb").ensureAlpha().raw().toBuffer();
const [hp, lp] = await Promise.all([rgba(heights), rgba(cover)]);
const map = {
  info, ...decodeMapGrids(info, hp, lp),
  roadPatches: new Uint32Array(), tactical: null,
};
const catalog = createUnitCatalog(JSON.parse(units));
function revision(...parts) {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex").slice(0, 16);
}
const plan = createPlanningSession({
  id: "original", map, mapRevision: revision(metadata, heights, cover, buildings),
  buildingData: buildings.buffer.slice(buildings.byteOffset, buildings.byteOffset + buildings.byteLength),
  environment: { id: revision(units, JSON.stringify(DEFAULT_VISION_RULES)), catalog },
});

function put(session, id, type, x, color, unitId) {
  session.execute({ type: "put", mark: {
    id, map: slug, type, color, unitId, pts: [[x, 3450]], at: session.observe().revision,
  } });
}
put(plan, "observer", "unit", 3750, "own", 235);
put(plan, "target", "unit", 4030, "enemy", 57);
const trial = plan.fork("smoke");
const query = { type: "visibility", from: "observer", to: "target" };
const describe = note => {
  const { distance, range, detected, los } = note;
  // 界面距离为内部坐标距离的两倍。
  return { 间距米: Math.round(distance * 2), 名义发现距离米: Math.round(range * 2),
    遮挡: los.blockedBy ?? "无", 点亮: detected ? "是" : "否" };
};
const name = id => plan.query({ type: "unit", id }).name;
console.log(`${info.nameZh} · ${catalog.gameVersion} · ${name("observer")} → ${name("target")}`);
const rows = { 原方案: describe(plan.query(query)) };
put(trial, "screen", "smoke", 3890, "neutral");
rows.副本放烟 = describe(trial.query(query));
rows.回看原方案 = describe(plan.query(query));
trial.execute({ type: "undo" });
rows.副本撤销 = describe(trial.query(query));
console.table(rows);

// 黑色海岸住宅区。高楼完整时可越过前排建筑，塌后仍可驻守，观察点随之降低。
const block = plan.fork("block");
block.execute({ type: "update", id: "observer", patch: { pts: [[3370, 3530]] } });
block.execute({ type: "garrison", unitId: "target", buildingId: 1368 });
const point = block.observe().marks.find(m => m.id === "target").pts[0];
const residential = { 目标驻楼: describe(block.query(query)) };
block.execute({ type: "toggleRubble", point, id: "ruin", at: block.observe().revision });
residential.目标留在残骸 = describe(block.query(query));
block.execute({ type: "undo" });
residential.撤销拆楼 = describe(block.query(query));
console.table(residential);
