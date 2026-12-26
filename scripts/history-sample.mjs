// node --experimental-strip-types scripts/history-sample.mjs /tmp/ba-6c-history
// 私看时同时选择合成 .replay.zip 和 units.json。另用「导入」打开 plan.json，按提示选择原表。
// 只读本地 Git 对象。旧表没有游戏版本，不能据此认定历史规则或录像协议。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMapArt } from "../src/map-revision.ts";
import { validateUnitData } from "../src/catalog-validation.ts";
import { serializePlan } from "../src/plan-document.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const commit = "9d4672708061bce28ad6df9db2cdd62750e79215";
const slug = "black-coast";
const revision = data => createHash("sha256").update(data).digest("hex").slice(0, 16);
const git = (...args) => execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], {
  cwd: root, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
});

export function historySample() {
  const blob = path => git("cat-file", "blob", commit + ":public/" + path);
  const bytes = blob("units.json");
  const table = validateUnitData(JSON.parse(bytes));
  // 与 vite.config.ts 的单图修订一致。用旧提交的路径和内容计算，不能直接把站点修订填进旧档。
  const files = git("ls-tree", "-r", "-z", "--name-only", commit + ":public", "--", "maps/" + slug + "/")
    .toString().split("\0").filter(Boolean).sort();
  if (!files.includes("maps/" + slug + "/map.json")) throw new Error("缺少原始地图");
  const mapRevisions = { [slug]: revision(JSON.stringify(files.filter(file => !isMapArt(file)).map(file => [file, revision(blob(file))]))) };
  const unitsRevision = revision(bytes);
  const manifest = {
    commit, path: "public/units.json", unitsRevision, count: table.units.length,
    gameVersion: table.gameVersion ?? null, mapRevisions,
    capabilities: {
      unitLookup: true, migrationPreview: true, syntheticReplay: true,
      artillerySmoke: !!table.artillerySmoke, historicalRules: false, historicalDecoder: false, combat: false,
    },
  };
  const plan = {
    format: "ba-sandbox", version: 2, documentId: "sample-9d46727-black-coast-57", envId: null,
    title: "历史单位表 9d46727 · 合成部署", unitsRevision, mapRevisions,
    marks: [{ id: "squad", map: slug, type: "unit", unitId: 57, pts: [[4030, 3450]], at: 1, color: "own" }],
  };
  return { bytes, manifest, plan };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 || !process.argv[2]) throw new Error("请指定仓库外的新目录，例如 /tmp/ba-6c-history");
    const path = resolve(process.argv[2]);
    const dir = join(realpathSync(dirname(path)), basename(path));
    const repo = realpathSync(root);
    if (dir === repo || dir.startsWith(repo + sep)) throw new Error("样本请保存到仓库外，避免随站点发布");
    const { bytes, manifest, plan } = historySample();
    const text = serializePlan(plan);
    mkdirSync(dir, { mode: 0o700 });
    const write = (name, data) => writeFileSync(join(dir, name), data, { flag: "wx" });
    write("units.json", bytes);
    write("plan.json", text);
    write("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
    console.log("已导出 " + manifest.count + " 个单位至 " + dir + "。游戏版本未知，缺少历史规则与炮击烟幕。");
    console.log("私看时同时选择 tests/fixtures/black-coast.synthetic.replay.zip 与导出的 units.json。");
    console.log("迁移时导入 plan.json，再选择原单位表 units.json。");
  } catch (error) {
    console.error("导出失败，需本地提交 " + commit + " 和仓库外的新目录。", error.message);
    process.exitCode = 1;
  }
}
