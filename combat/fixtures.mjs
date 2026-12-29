import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readCatalog } from "./catalog.ts";

const source=readFileSync(new URL("../public/units.json",import.meta.url));
export const pack=JSON.parse(readFileSync(new URL("./data/cards.json",import.meta.url)));
if(pack.sha256!==createHash("sha256").update(source).digest("hex"))
  throw Error("单位目录已变化，请同步预览配置表");
export const cards=readCatalog(pack);
export const units=JSON.parse(source).units.filter(u=>!u.hidden);
