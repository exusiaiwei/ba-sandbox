// 构建只注册已验证的正式版组合。临时单位表沿用站点地图和规则，不能指定脚本、URL 或解码器。
import { assetUrl } from "./assets.ts";
import { validateUnitData } from "./catalog-validation.ts";
import type { MapEntry } from "./maps.ts";
import { createUnitCatalog, type UnitCatalog } from "./units.ts";
import { createVisionRules, DEFAULT_VISION_RULES, type VisionRules } from "./vision-rules.ts";

/** 只有经确认的游戏构建、规则实现和解码器组合才能成为站点默认值。 */
export const SITE_PROFILE = Object.freeze({
  schema: 1, channel: "release", gameVersion: "1.5.0.1",
  rulesId: "ba-vision/1", decoderId: "ba-replay/1",
} as const);

export type SiteManifest = typeof SITE_PROFILE & {
  readonly unitsRevision: string;
  readonly mapIndexRevision: string;
  readonly mapRevisions: Readonly<Record<string, string>>;
  readonly mapSetRevision: string;
  readonly mapArtRevision: string;
  readonly modelsRevision: string;
  readonly iconsRevision: string;
  readonly rulesRevision: string;
  readonly rules: VisionRules;
  readonly decoderRevision: string;
};

declare const __SITE_ENVIRONMENT__: SiteManifest;

export interface Environment extends Omit<SiteManifest, "channel" | "gameVersion"> {
  readonly gameVersion: string;
  /** 方案与规划房间的兼容身份。修正算法实现时保留同一套部署。 */
  readonly envId: string;
  /** 共享复盘需同时锁定规则实现和解码器。 */
  readonly replayEnvId: string;
  /** 随构建发布的显示资源，单独用于追溯和刷新。 */
  readonly displayRevision: string;
  readonly source: "site" | "local";
  readonly channel: "release" | "local";
  readonly catalog: UnitCatalog;
  readonly maps: readonly MapEntry[];
  readonly capabilities: Readonly<{ planning: boolean; replay: boolean; combat: boolean }>;
}

const capabilities = Object.freeze({ planning: true, replay: true, combat: false });
const revisionPattern = /^[0-9a-f]{16}$/;

async function revision(bytes: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) throw new Error("校验环境资源需要 HTTPS 或 localhost");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest, 0, 8), b => b.toString(16).padStart(2, "0")).join("");
}

function decode(bytes: ArrayBuffer, label: string) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`${label}需要有效的 UTF-8 JSON`);
  }
}

async function siteFile(path: string, expected: string, signal?: AbortSignal) {
  const response = await fetch(assetUrl(path), { signal });
  if (!response.ok) throw new Error(`加载 ${path} 失败（HTTP ${response.status}）`);
  const data = await response.arrayBuffer();
  signal?.throwIfAborted();
  const actual = await revision(data);
  signal?.throwIfAborted();
  if (actual !== expected) throw new Error(`${path} 内容与环境修订不匹配`);
  return decode(data, path);
}

type Binding = Omit<Environment, "envId" | "replayEnvId" | "displayRevision">;

/** 站点构建、房间部署检查和运行时共用的身份算法。 */
export async function environmentIds(e: Omit<Binding, "maps" | "source" | "catalog" | "capabilities">) {
  const hash = (fields: unknown[]) => revision(new TextEncoder().encode(JSON.stringify(fields)).buffer);
  // 规则语义或参数变化必须换环境。实现修正只使旧的计算结果失效。
  const plan = [e.schema, e.channel, e.gameVersion, e.unitsRevision, e.mapSetRevision,
    e.rulesId, Object.entries(e.rules).sort()];
  const [planning, replay, displayRevision] = await Promise.all([
    hash(["plan", ...plan]),
    hash(["replay", ...plan, e.rulesRevision, e.decoderId, e.decoderRevision]),
    hash([e.iconsRevision, e.modelsRevision, e.mapArtRevision]),
  ]);
  return { envId: "ba-" + planning, replayEnvId: "ba-" + replay, displayRevision };
}

async function assemble(binding: Binding, signal?: AbortSignal): Promise<Environment> {
  const ids = await environmentIds(binding);
  signal?.throwIfAborted();
  return Object.freeze({ ...binding, ...ids });
}

export async function loadSiteEnvironment(signal?: AbortSignal): Promise<Environment> {
  signal?.throwIfAborted();
  if (typeof __SITE_ENVIRONMENT__ === "undefined") throw new Error("缺少站点环境清单");
  const m = __SITE_ENVIRONMENT__;
  if (m.schema !== SITE_PROFILE.schema || m.channel !== SITE_PROFILE.channel || m.gameVersion !== SITE_PROFILE.gameVersion) {
    throw new Error("不支持的站点环境版本");
  }
  if (m.rulesId !== SITE_PROFILE.rulesId) throw new Error("未知视野规则");
  if (m.decoderId !== SITE_PROFILE.decoderId) throw new Error("未知回放协议");
  if (!m.rules || Object.keys(DEFAULT_VISION_RULES).some(key => !Object.hasOwn(m.rules, key))) {
    throw new Error("站点环境缺少视野参数");
  }
  if (![m.unitsRevision, m.mapIndexRevision, m.mapSetRevision, m.mapArtRevision, m.modelsRevision, m.iconsRevision,
    m.rulesRevision, m.decoderRevision].every(v => revisionPattern.test(v))) throw new Error("站点环境缺少有效的资源修订");
  const rules = createVisionRules(m.rules);
  const [table, index] = await Promise.all([
    siteFile("units.json", m.unitsRevision, signal), siteFile("maps/index.json", m.mapIndexRevision, signal),
  ]);
  const catalog = createUnitCatalog(validateUnitData(table));
  if (catalog.gameVersion !== m.gameVersion) throw new Error("单位表与环境版本不匹配");
  const maps: MapEntry[] = index;
  if (!Array.isArray(maps) || !maps.length || !m.mapRevisions || maps.length !== Object.keys(m.mapRevisions).length
    || maps.some(map => !revisionPattern.test(m.mapRevisions[map.slug]))) {
    throw new Error("地图清单与环境修订不匹配");
  }
  const mapSet = JSON.stringify([m.mapIndexRevision, Object.entries(m.mapRevisions).sort()]);
  if (await revision(new TextEncoder().encode(mapSet).buffer) !== m.mapSetRevision) {
    throw new Error("地图清单与环境修订不匹配");
  }
  for (const map of maps) {
    Object.freeze(map.size);
    Object.freeze(map);
  }
  return assemble({
    ...m, source: "site", rules, catalog, maps: Object.freeze(maps),
    mapRevisions: Object.freeze({ ...m.mapRevisions }), capabilities,
  }, signal);
}

export async function bindLocalUnits(base: Environment, data: ArrayBuffer, signal?: AbortSignal): Promise<Environment> {
  signal?.throwIfAborted();
  const input = decode(data, "本机单位表");
  if (input && ["modName", "modVersion", "mechanics"].some(k => Object.hasOwn(input, k))) {
    throw new Error("此表声明了独立扩展或机制，需要匹配的环境，不能沿用站点规则");
  }
  const table = validateUnitData(input);
  const catalog = createUnitCatalog(table);
  const unitsRevision = await revision(data);
  signal?.throwIfAborted();
  return assemble({
    ...base, source: "local", channel: "local", catalog, gameVersion: catalog.gameVersion, unitsRevision,
    capabilities: Object.freeze({ ...base.capabilities, combat: false }),
  }, signal);
}
