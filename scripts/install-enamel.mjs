// node scripts/install-enamel.mjs <208×108 RGB 母版目录> [挂载目录/game/enamel]
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const [, , source, target] = process.argv;
if (!source) throw new Error("请指定母版目录");
const out = target ? resolve(target) : fileURLToPath(new URL("../public/game/enamel/", import.meta.url));
const files = readdirSync(source).filter(name => name.endsWith("-label.png")).sort();
if (!files.length) throw new Error("未找到标牌母版");
const hash = createHash("sha256");
const images = files.map(name => {
  const bytes = readFileSync(join(source, name));
  if (bytes.length < 33 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
      bytes.readUInt32BE(16) !== 208 || bytes.readUInt32BE(20) !== 108 ||
      bytes[24] !== 8 || bytes[25] !== 2) throw new Error("需要 208×108 RGB 母版：" + name);
  hash.update(name).update(bytes);
  return { name, bytes };
});
// 母版与索引分开安装，最后切换清单，旧页面仍可按原修订取图。
const revision = hash.digest("hex").slice(0, 16);
mkdirSync(join(out, revision), { recursive: true });
for (const { name, bytes } of images) writeFileSync(join(out, revision, name), bytes);
const data = { format: "enamel-3ch", revision, labels: files.map(f => f.slice(0, -4)) };
const tmp = join(out, "index-" + process.pid + ".tmp");
writeFileSync(tmp, JSON.stringify(data) + "\n");
renameSync(tmp, join(out, "index.json"));
console.log("已安装 " + files.length + " 张珐琅母版 · " + revision);
