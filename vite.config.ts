import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import { createUnitCatalog } from "./src/units.ts";
import { verifyCombat } from "./combat/binding.ts";
import { SITE_PROFILE, type SiteManifest } from "./src/environment.ts";
import type { MapEntry, MapInfo } from "./src/maps.ts";
import { DEFAULT_VISION_RULES } from "./src/vision-rules.ts";
import structures from "./src/scene-art/structures.json" with { type: "json" };
import { isMapArt } from "./src/map-revision.ts";
import { validateUnitData } from "./src/catalog-validation.ts";

const root = dirname(fileURLToPath(import.meta.url));
const dir = join(root, "public");
const revision = (content: string | Buffer) =>
  createHash("sha256").update(content).digest("hex").slice(0, 16);
const json = (file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));

// 按文件内容生成修订，构建与开发入口复用。单图修订包括地形、地物、占点和导航数据。
function siteData() {
  const versions: Record<string, string> = {};
  const files = ["units.json"];
  for (const folder of ["maps", "models", "game/labels"]) {
    if (folder === "game/labels" && !statSync(join(dir, folder, "index.json"), { throwIfNoEntry: false })?.isFile()) continue;
    for (const entry of readdirSync(join(dir, folder), { recursive: true, withFileTypes: true })) {
      const file = join(entry.parentPath, entry.name);
      if (entry.isFile() || (entry.isSymbolicLink() && statSync(file, { throwIfNoEntry: false })?.isFile())) {
        files.push(relative(dir, file).split(sep).join("/"));
      }
    }
  }
  for (const file of files.sort()) versions[file] = revision(readFileSync(join(dir, file)));
  const resources = (prefix: string) => files.filter(f => f.startsWith(prefix)).map(f => [f, versions[f]]);
  const implementation = (...src: string[]) => src.map(f => revision(readFileSync(join(root, "src", f))));
  const required = (file: string) => {
    if (!versions[file]) throw new Error(`缺少环境资源 ${file}`);
  };

  const scenic: Record<string, number[]> = {};
  for (const [slug, { hashes, blocks }] of Object.entries(structures)) {
    if (["map.json", "buildings.bin", "height.png"].every((file, i) => versions[`maps/${slug}/${file}`] === hashes[i]))
      scenic[slug] = blocks;
  }
  const units = validateUnitData(json("units.json"));
  if (units.gameVersion !== SITE_PROFILE.gameVersion) throw new Error("站点单位表没有对应的正式版规则");
  const mapRevisions: Record<string, string> = {};
  for (const entry of json("maps/index.json") as MapEntry[]) {
    const { slug } = entry;
    if (!/^[a-z0-9-]+$/.test(slug) || mapRevisions[slug]) throw new Error(`地图标识无效或重复 ${slug}`);
    const path = `maps/${slug}/`;
    const info: MapInfo = json(path + "map.json");
    if (slug !== info.slug || info.caps.length !== entry.caps || String(entry.size) !== String(info.size)) {
      throw new Error(`地图索引与内容不匹配 ${slug}`);
    }
    for (const file of ["height.png", "landcover.png", "roads.bin", "navigation.bin"]) required(path + file);
    if (info.tactical) required(path + "tactical.png");
    if (info.buildings?.count) required(path + "buildings.bin");
    if (info.trees?.count) required(path + "trees.bin");
    mapRevisions[slug] = revision(JSON.stringify(resources(path).filter(([file]) => !isMapArt(file))));
  }
  for (const model of Object.values(json("models/index.json") as Record<string, { file: string }>)) {
    required("models/" + model.file);
  }
  // 外部挂载标牌可选；清单只能记录随构建发布的文件与内置军标。
  const manifest: SiteManifest = {
    ...SITE_PROFILE,
    unitsRevision: versions["units.json"], mapIndexRevision: versions["maps/index.json"], mapRevisions,
    mapSetRevision: revision(JSON.stringify([versions["maps/index.json"], Object.entries(mapRevisions).sort()])),
    mapArtRevision: revision(JSON.stringify([resources("maps/").filter(([file]) => isMapArt(file)), scenic])),
    modelsRevision: revision(JSON.stringify(resources("models/"))),
    iconsRevision: revision(JSON.stringify([implementation("icons.ts", "milsym.ts", "label-mask.ts", "board/enamel.ts", "board/enamel-icons.ts"), resources("game/labels/")])),
    rules: DEFAULT_VISION_RULES,
    rulesRevision: revision(JSON.stringify(implementation(
      "vision-rules.ts", "detection.ts", "heightfield.ts", "helicopter.ts", "fog-scan.ts", "units.ts", "buildings.ts", "scene-inputs.ts", "planning-session.ts",
    ))),
    decoderRevision: revision(JSON.stringify(implementation(
      "replay-raw.ts", "replay.ts", "replay-crew.ts", "replay-sensors.ts", "zip.ts", "unit-status.ts", "replay-timeline.ts", "replay-binding.ts",
    ))),
  };
  return { __SCENIC_BLOCKS__: JSON.stringify(scenic), __DATA_VERSIONS__: JSON.stringify(versions), __SITE_ENVIRONMENT__: JSON.stringify(manifest) };
}

// base 用相对路径，GitHub Pages 子路径和自己的服务器都能直接放
export default defineConfig((env) => {
  const define = siteData();
  const enabled = env && (env.command === "serve" || loadEnv(env.mode, root, "VITE_").VITE_ENABLE_COMBAT === "1");
  return {
    define,
    plugins: enabled ? [{
      name: "check-combat-data",
      async buildStart() {
        const cardBytes = new Uint8Array(readFileSync(join(root, "combat/data/cards.json"))).buffer;
        await verifyCombat(JSON.parse(define.__SITE_ENVIRONMENT__), createUnitCatalog(json("units.json")), cardBytes);
      },
    }] : [],
    base: "./",
    build: { target: "es2022", chunkSizeWarningLimit: 1500 },
    // 开发时 /ws 转给本机的同步服务（cd server && npm start），同时支持 HTTP（/ws/lobby、/ws/replays）与 WebSocket
    server: { port: 5180, proxy: { "/ws": { target: "http://127.0.0.1:1234", ws: true } } },
  };
});
