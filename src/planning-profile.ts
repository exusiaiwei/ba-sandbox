// 构建者提供审核过的数据声明。外部文件只能提供匹配的单位表，不加载脚本、远程资源或协议。
import { validateUnitData } from "./catalog-validation.ts";
import { createUnitCatalog } from "./units.ts";
import { createVisionRules, type VisionRules } from "./vision-rules.ts";
import type { PlanningEnvironment } from "./planning-session.ts";
import type { SiteManifest } from "./environment.ts";

export interface PlanningProfile {
  readonly name: string;
  readonly version: string;
  readonly gameVersion: string;
  readonly sha256: string;
  readonly rulesId: string;
  readonly nations: readonly string[];
  readonly rules: Partial<VisionRules>;
}

const fields = new Set(["name", "version", "gameVersion", "sha256", "rulesId", "nations", "rules"]);

async function digest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}

/** 仅提供部署和静态通视。调用者仍须指定底图及其修订，不能冒充站点或共享复盘环境。 */
export async function bindPlanningProfile(
  base: Pick<SiteManifest, "rulesId" | "rulesRevision" | "rules">, profile: PlanningProfile, data: ArrayBuffer,
) {
  const { rulesId, rulesRevision } = base;
  if (rulesId !== "ba-vision/1" || profile?.rulesId !== rulesId || !rulesRevision) {
    throw new Error("缺少该目录需要的视野规则");
  }
  if (Object.keys(profile).some(key => !fields.has(key))) {
    throw new Error("规划清单存在不支持的字段，额外算法或事件流需要独立适配");
  }
  // 先确定身份再异步校验，避免期间换声明或换表。
  const { name, version, gameVersion, sha256, nations, rules: overrides } = profile;
  if (![name, version, gameVersion].every(s => typeof s === "string" && s.trim()) ||
      !Array.isArray(nations) || !nations.length || !nations.every(n => typeof n === "string" && /^[a-z][a-z0-9_-]{0,23}$/.test(n)) ||
      !overrides || Object.getPrototypeOf(overrides) !== Object.prototype) {
    throw new Error("扩展清单必须声明版本、阵营和视野参数");
  }
  const allowed = [...nations];
  const rules = createVisionRules({ ...base.rules, ...overrides });
  const bytes = data.slice(0);
  const pkg = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (pkg?.modName !== name || pkg.modVersion !== version || pkg.gameVersion !== gameVersion) {
    throw new Error("扩展名称、版本或游戏构建不匹配");
  }
  const unitsRevision = await digest(bytes);
  if (unitsRevision !== sha256) throw new Error("扩展单位表与已登记内容不符");
  if (!Array.isArray(pkg.units)) throw new Error("缺少扩展单位表");
  // 不可摆放的脚本实体可能缺少可用观瞄/机动属性，保留排除数量，不为其编造属性。
  const units = pkg.units.filter((u: unknown) => (u as { hidden?: boolean })?.hidden !== true);
  const catalog = createUnitCatalog(validateUnitData({ ...pkg, units }, allowed));
  const signature = [name, version, gameVersion, unitsRevision, rulesId,
    Object.entries(rules).sort()];
  const id = "planning-" + await digest(new TextEncoder().encode(JSON.stringify(signature)).buffer);
  const environment: PlanningEnvironment = Object.freeze({ id, catalog, rules, rulesRevision });
  return Object.freeze({
    environment, excluded: pkg.units.length - units.length, unitsRevision, rulesRevision,
    capabilities: Object.freeze({ planning: true, replay: false, combat: false }),
  });
}
