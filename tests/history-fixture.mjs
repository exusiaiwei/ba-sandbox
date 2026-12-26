import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { historySample } from "../scripts/history-sample.mjs";

const root = new URL("../", import.meta.url);
export const clip = new URL("./fixtures/black-coast.synthetic.replay.zip", import.meta.url);
export const siteTable = JSON.parse(readFileSync(new URL("public/units.json", root)));

// 发布分支和 CI 通常只有浅克隆。仅测试可以改用合成数据，CLI 绝不把这份表当作历史版导出。
export function fixture(mapRevision) {
  const available = spawnSync("git", ["--no-lazy-fetch", "--no-replace-objects", "cat-file", "-e", "9d46727^{commit}"],
    { cwd: root, stdio: "ignore" });
  if (available.status === 0) return historySample();

  const units = structuredClone(siteTable.units.filter(u => u.id === 57 || u.id === 235));
  const squad = units.find(u => u.id === 57);
  squad.arm[0] = 35;
  squad.cost = 60;
  delete squad.mods;
  delete squad.men;
  const bytes = Buffer.from(JSON.stringify({ specs: siteTable.specs, units }));
  const unitsRevision = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const plan = {
    format: "ba-sandbox", version: 2, documentId: "synthetic-57", envId: null,
    mapRevisions: { "black-coast": mapRevision }, unitsRevision,
    marks: [{ id: "squad", map: "black-coast", type: "unit", pts: [[4030, 3450]], at: 1, unitId: 57, color: "own" }],
  };
  return { bytes, plan, manifest: { count: units.length, unitsRevision } };
}
