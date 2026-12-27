// 从本仓库的地图数据离线拟合外观。节点坐标使用与体块相同的 x/z/地面/yaw/sx/sy/sz，最后一列为形状。
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { decodeMapGrids } from "../src/maps.ts";
import { HeightField } from "../src/heightfield.ts";
import { readBuildings } from "../src/buildings.ts";
import { fitStructures } from "./fit_structures.ts";

const output = [];
let count = 0;
for (const { slug } of JSON.parse(readFileSync("public/maps/index.json"))) {
  const read = name => readFileSync("public/maps/" + slug + "/" + name);
  const info = JSON.parse(read("map.json"));
  if (!info.buildings?.count) continue;
  const rgba = name => sharp(read(name)).toColourspace("srgb").ensureAlpha().raw().toBuffer();
  const data = readBuildings(info, Uint8Array.from(read("buildings.bin")).buffer);
  const hf = new HeightField({ info, ...decodeMapGrids(info, await rgba("height.png"), await rgba("landcover.png")) });
  const blocks = fitStructures(data, hf);
  if (!blocks.length) continue;
  const hashes = ["map.json", "buildings.bin", "height.png"].map(f =>
    createHash("sha256").update(read(f)).digest("hex").slice(0, 16));
  output.push("  " + JSON.stringify(slug) + ": " + JSON.stringify({ hashes, blocks }));
  count += blocks.length / 8;
}
writeFileSync("src/scene-art/structures.json", "{\n" + output.join(",\n") + "\n}\n");
console.log(output.length, "张地图", count, "个装饰体块");
