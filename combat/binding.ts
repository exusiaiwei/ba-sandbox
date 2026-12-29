import type { Environment } from "../src/environment.ts";
import type { UnitCatalog } from "../src/units.ts";
import { DEFAULT_VISION_RULES, type VisionRules } from "../src/vision-rules.ts";
import { catalogSnapshot, readCatalog } from "./catalog.ts";
import source from "./data/cards-source.json" with { type: "json" };

type Profile = Pick<Environment, "schema" | "channel" | "gameVersion" | "unitsRevision" | "rulesId" | "rulesRevision" | "rules">;

async function sha256(bytes: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) throw Error("校验战斗卡需要 HTTPS 或 localhost");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function checkRules(rules: VisionRules) {
  const keys = Object.keys(DEFAULT_VISION_RULES) as (keyof VisionRules)[];
  if (!rules || Object.keys(rules).length !== keys.length || keys.some(k => rules[k] !== DEFAULT_VISION_RULES[k]))
    throw Error("视野参数与战斗卡不匹配");
}

// The preview bundles a reviewed source record separately from the fetched
// pack. Neither the pack's own sha256 nor the site's short cache key suffices.
export async function verifyCombat(profile: Profile, catalog: UnitCatalog, data: ArrayBuffer) {
  if (source.schema !== 1 || profile.schema !== source.schema || profile.channel !== source.channel ||
      profile.gameVersion !== source.gameVersion || catalog.gameVersion !== source.gameVersion)
    throw Error("当前游戏版本没有匹配的战斗卡");
  if (profile.rulesId !== source.rulesId || profile.rulesRevision !== source.rulesRevision)
    throw Error("视野规则修订与战斗卡不匹配");
  checkRules(profile.rules);
  if (profile.unitsRevision !== source.unitsSha256.slice(0, 16) ||
      await sha256(new TextEncoder().encode(catalogSnapshot(catalog)).buffer) !== source.catalogSha256)
    throw Error("当前单位表或改装与战斗卡来源不匹配");
  const bytes = data.slice(0);
  if (await sha256(bytes) !== source.cardsSha256) throw Error("战斗卡内容与来源清单不匹配");
  const pack = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (pack.sha256 !== source.unitsSha256) throw Error("战斗卡声明的单位表来源不匹配");
  return readCatalog(pack, catalog);
}

export async function bindCombat(base: Environment, data: ArrayBuffer, terrainRules: VisionRules) {
  if (base.source !== "site") throw Error("本机单位表没有匹配的战斗卡");
  checkRules(terrainRules);
  const cards = await verifyCombat(base, base.catalog, data);
  const capabilities = Object.freeze({ ...base.capabilities, combat: true });
  const environment = Object.freeze({ ...base, capabilities });
  return { environment, cards };
}
