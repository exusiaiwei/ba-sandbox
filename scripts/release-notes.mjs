// 与站内「更新日志」共用文案。由稳定版标签的 Release 草稿步骤调用。
import { readFileSync } from "node:fs";

const read = file => JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
const releases = read("src/releases.json");
const version = read("package.json").version;
const tag = process.argv[2] ?? "v" + version;
const release = releases[0];
if (tag !== "v" + version || version !== release?.version) {
  throw new Error("请同步标签、package.json 和 src/releases.json 的最新版本");
}
console.log("## " + release.title + "\n");
for (const { title, text, requires } of release.changes) {
  const hint = requires === "enamel" ? "（需站点提供珐琅剪影）" : "";
  console.log("- **" + title + "**　" + text + hint);
}
