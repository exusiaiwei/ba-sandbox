// 构建产物是最终依据。正式站不应上传即使没有入口可达的战斗卡或对应界面。
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const [channel, root = "dist"] = process.argv.slice(2);
assert(["stable", "beta"].includes(channel), "用法：node scripts/check-channel.mjs stable|beta [目录]");
const enabled = channel === "beta";
const assets = join(root, "assets");
const files = readdirSync(assets);
const html = readFileSync(join(root, "index.html"), "utf8");
const sources = files.filter(path => path.endsWith(".js")).map(path => readFileSync(join(assets, path), "utf8"));
// 两个发布渠道都应能打开签名地图。成品地图与签发密钥不能随站点分发。
assert(html.includes('id="mapPackFile"') && sources.some(js => js.includes("Ed25519")), "缺少地图导入入口或验签模块");
assert(!readdirSync(root, { recursive: true }).some(path => /\.(bamap|pem|pk8|key)$/i.test(path)),
  "构建不应包含地图包或密钥文件");
const cards = files.filter(path => /^cards-.*\.json$/.test(path));
assert.equal(cards.length, Number(enabled), "战斗卡与发布渠道不一致");
assert.equal(sources.some(js => js.includes("combatEntry")), enabled, "战斗入口与发布渠道不一致");
assert.equal(sources.some(js => js.includes("battle-play")), enabled, "战斗控制与发布渠道不一致");
for (const id of ["roomDrillCreate", "drillControl", "drillInvite"]) {
  assert.equal(sources.some(js => js.includes(id)), enabled, id + " 与发布渠道不一致");
}
assert(!existsSync(join(root, "game")), "不能将宿主机挂载的标牌放进站点镜像");
if (enabled) {
  assert(readFileSync(join(assets, cards[0])).equals(readFileSync("combat/data/cards.json")), "战斗卡内容不符");
  assert(sources.some(js => js.includes(cards[0])), "没有战斗卡资源引用");
  assert(!html.includes(cards[0]), "进入战斗前不应预加载战斗卡");
}
console.log(channel + " · 已核对站点入口与战斗资源");
