// 从即将构建的源码和 public/ 清单读取，不连接运行中的站点或房间。
import config from "../vite.config.ts";
import { environmentIds } from "../src/environment.ts";

const manifest = JSON.parse(config().define.__SITE_ENVIRONMENT__);
const { gameVersion, channel, rulesRevision, decoderRevision } = manifest;
console.log(JSON.stringify({
  gameVersion, channel, ...await environmentIds(manifest), rulesRevision, decoderRevision,
}, null, 2));
