// 从旧服务的离线备份提取标绘，按旧版导出格式进入现有迁移预览。
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as Y from "yjs";
import { parsePlan } from "../src/plan-document.ts";

export function exportLegacyRoom(input, output) {
  if (!input || !output || !/^[a-f0-9]{32}\.ydoc$/.test(basename(input)) || !output.endsWith(".json")) {
    throw new Error("请指定旧房间备份 <roomId>.ydoc 和新建的方案文件 <name>.json");
  }
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, readFileSync(input));
    const marks = [...doc.getMap("marks").values()];
    if (!marks.length) throw new Error("旧房间没有可导出的标绘");
    const text = JSON.stringify({ format: "ba-sandbox", version: 1, marks }, null, 2);
    parsePlan(text);
    writeFileSync(output, text, { flag: "wx", mode: 0o600 });
    return marks.length;
  } finally { doc.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const count = exportLegacyRoom(process.argv[2], process.argv[3]);
  console.log(`已提取 ${count} 条标绘。请在本机方案中核对单位表和坐标后另存副本。`);
}
