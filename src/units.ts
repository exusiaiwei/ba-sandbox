// 单位库、改装解析与射程。数据见 scripts/build_units.py；距离都是引擎单位（和地图坐标一致），显示时乘 UI_SCALE。
import type { AirLaunch } from "./cruise.ts";
import type { FlightAmmo } from "./flight.ts";
import type { HeightField } from "./heightfield.ts";
import { assetUrl } from "./assets.ts";
import { HELICOPTER_ALTITUDE, helicopterEye } from "./helicopter.ts";

export interface Weapon {
  n: string;
  a: string;
  /** 对地、低空、高空射程 */
  r: [number, number, number];
  min: number;
  pen: number;
  g: boolean;
  at: boolean;
}

export interface UnitModOpt {
  id: number;
  /** 选项显示名 */
  n: string;
  /** 选项自身点数费用（总费用 = baseCost + Σ activeOpt.c） */
  c: number;
  /** 拼接在单位名后的改型后缀（如 "M Epokha", " Trophy"） */
  sfx?: string;
  /** 替换整个单位名（如 "9K317M Buk-M3", "M1296 Dragoon"） */
  rn?: string;
  /** 标牌覆盖文件名 */
  lbl?: string;
  /** 覆盖视野 [对地, 低空, 高空] */
  vis?: [number, number, number];
  /** 覆盖机动 [公路, 越野] */
  spd?: [number, number];
  /** 覆盖隐蔽 */
  stl?: number;
  /** 覆盖生命与正面装甲 [HP, 正面动能, 正面破甲] */
  arm?: [number, number, number];
  /** 步兵改型覆盖班组编制人数 */
  men?: number;
  /** 该选项赋予的能力标签（如 APS×4 / 激光照射 / ECM 30% / 烟幕×2） */
  ab?: string[];
  /** 该改装槽位贡献的武器（空数组表示空挂架） */
  w?: Weapon[];
  /** 若为 true（ReplaceUnitId 改型），直接替换整车/整班武器与能力 */
  rep?: boolean;
}

export interface UnitMod {
  id: number;
  slot: string;
  def: number;
  opts: UnitModOpt[];
}

export interface UnitDef {
  flight?: FlightAmmo[];
  airLaunch?: AirLaunch;
  id: number;
  name: string;
  /** 未叠加默认改型名时的原始底盘 HUDName（仅当默认配置改名时存在） */
  baseName?: string;
  nation: "ru" | "us";
  cat: "Recon" | "Infantry" | "Combat" | "Support" | "Helicopters" | "Air";
  role: string;
  type: "Vehicle" | "Infantry" | "Helicopter" | "Plane";
  /** 默认改装状态下的总点数 */
  cost: number;
  stealth: number;
  h: number;
  /** 车长、车宽（米，引擎单位） */
  len: number;
  wid: number;
  vision: [number, number, number];
  speed: [number, number];
  /** 生命与正面装甲 [HP, 正面动能, 正面破甲] */
  arm?: [number, number, number];
  /** 步兵班组满编人数（来自 SquadMembers） */
  men?: number;
  /** 默认能力标签 */
  ab?: string[];
  /** 默认配置下的武器列表 */
  weapons: Weapon[];
  /** 不受改装槽位替换的固定武器（机炮等） */
  baseW?: Weapon[];
  /** 不受改装槽位替换的固定能力 */
  baseAb?: string[];
  /** 可用的武器/装备改装槽位 */
  mods?: UnitMod[];
  /** 可用的专精 id */
  specs: number[];
  /** 游戏标牌名（见 icons.ts） */
  label?: string;
  /** 未叠加默认标牌覆盖时的原始底盘标牌名 */
  baseLabel?: string;
  /** 改装子单位或无可选专精的记录，保留供旧方案和回放按 ID 查询。 */
  hidden?: boolean;
}

export interface Spec {
  id: number;
  nation: "ru" | "us";
  name: string;
  nameZh: string;
  shortZh: string;
}

/** 规范化兵种名称与固定展示顺序 */
export const CAT_ORDER: UnitDef["cat"][] = ["Recon", "Infantry", "Combat", "Support", "Helicopters", "Air"];
export const CAT_ZH: Record<UnitDef["cat"], string> = {
  Recon: "侦查",
  Infantry: "步兵",
  Combat: "装甲",
  Support: "支援",
  Helicopters: "直升机",
  Air: "固定翼",
};
/** 兵种符号（简化的北约符号意象） */
export const CAT_GLYPH: Record<UnitDef["cat"], string> = {
  Recon: "◇", Infantry: "✕", Combat: "◼", Support: "◎", Helicopters: "⌖", Air: "✈",
};
export const NATION_ZH = { ru: "俄", us: "美" };

/** 规范化全部 12 个专精简写（俄：近坦/机步/摩步/国近/VDV/海步；美：装甲/斯崔克/特种/空降/马润/波罗的海） */
export const SPEC_SHORT: Record<number, string> = {
  // 俄联邦
  8: "近坦",
  15: "机步",
  9: "摩步",
  12: "国近",
  7: "VDV",
  10: "海步",
  // 美国
  4: "装甲",
  6: "斯崔克",
  13: "特种",
  5: "空降",
  3: "马润",
  16: "波罗的海",
};

const SPEC_FULL_FALLBACK: Record<number, string> = {
  8: "近卫坦克旅",
  15: "机械化步兵",
  9: "摩托化部队",
  12: "国民近卫军",
  7: "VDV旅",
  10: "海岸部队",
  4: "装甲旅",
  6: "斯崔克骑兵团",
  13: "特种作战部队",
  5: "空降部队",
  3: "美国海军陆战队",
  16: "波罗的海营",
};

export type SmokeAmmo = Record<number, { r: number; durMs: number; speed: number }>;

export interface UnitCatalogData {
  gameVersion?: string;
  units: readonly UnitDef[];
  specs: readonly Spec[];
  artillerySmoke?: SmokeAmmo;
}

export interface UnitCatalog {
  /** 早期导出表没有版本字段，空字符串表示未知。 */
  readonly gameVersion: string;
  readonly units: readonly UnitDef[];
  readonly specs: readonly Spec[];
  unitDef(id: number | undefined): UnitDef | undefined;
  resolve(id: number, mods?: Record<number, number>): UnitDef | undefined;
  replaySmokeAmmo(clientVersion?: string): SmokeAmmo;
}

/** 单位、挂载和弹药均来自 JSON。只在构建目录时冻结，共享查询结果无需反复复制。 */
function freezeData<T>(data: T): T {
  if (data && typeof data === "object" && !Object.isFrozen(data)) {
    Object.freeze(data);
    for (const value of Object.values(data)) freezeData(value);
  }
  return data;
}

/** 1.3 正式服炮击烟幕统一持续 60 秒，1.5 起按弹种计时。 */
function smokeForReplay(clientVersion: string | undefined, current: SmokeAmmo): SmokeAmmo {
  if (!/^1\.3\.0(?:\.\d+)?$/.test(clientVersion ?? "")) return current;
  return Object.fromEntries(Object.entries(current).map(([id, a]) => [id, { ...a, durMs: 60000 }]));
}

function indexCatalog(data: UnitCatalogData): UnitCatalog {
  if (!Array.isArray(data?.units) || !Array.isArray(data.specs)) throw new Error("单位数据缺少单位表或专精表");
  const { units, specs, gameVersion = "", artillerySmoke = {} } = data;
  freezeData(artillerySmoke);
  const defs = new Map<number, UnitDef>();
  for (const unit of units) {
    if (!Number.isInteger(unit.id) || defs.has(unit.id)) throw new Error(`无效或重复的单位 ID：${unit.id}`);
    defs.set(unit.id, unit);
  }
  return Object.freeze({
    gameVersion,
    units: freezeData(units),
    specs: freezeData(specs),
    unitDef(id: number | undefined) {
      return id === undefined ? undefined : defs.get(id);
    },
    resolve(id: number, mods?: Record<number, number>) {
      const base = defs.get(id);
      return base && resolveUnit(base, mods);
    },
    replaySmokeAmmo(clientVersion?: string) {
      return smokeForReplay(clientVersion, artillerySmoke);
    },
  });
}

/** 从调用方持有的表创建独立快照。 */
export function createUnitCatalog(data: UnitCatalogData): UnitCatalog {
  return indexCatalog(structuredClone(data));
}

/** 加载指定数据，不发布到默认单位库。响应体已经是独立副本。 */
export async function loadUnitCatalog(url: string | URL, signal?: AbortSignal): Promise<UnitCatalog> {
  signal?.throwIfAborted();
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`单位数据加载失败：${r.status}`);
  const data = await r.json();
  signal?.throwIfAborted();
  return indexCatalog(data);
}

// 旧接口仅给未传入目录的调用方使用。并发调用共享一次请求，失败后可重试。
let defaultCatalog: UnitCatalog | undefined;
let defaultLoad: Promise<UnitDef[]> | undefined;
export let SPECS: Spec[] = [];
export let unitGameVersion = "";

export function replaySmokeAmmo(clientVersion?: string, current?: SmokeAmmo): SmokeAmmo {
  return current ? smokeForReplay(clientVersion, current) : defaultCatalog?.replaySmokeAmmo(clientVersion) ?? {};
}

export function loadUnits(): Promise<UnitDef[]> {
  return defaultLoad ??= loadUnitCatalog(assetUrl("units.json")).then(catalog => {
    SPECS = catalog.specs.map((s) => ({
      ...s,
      nameZh: s.id === 12 ? "国民近卫军" : s.nameZh,
      shortZh: SPEC_SHORT[s.id] ?? s.shortZh ?? s.nameZh.slice(0, 2),
    }));
    defaultCatalog = catalog;
    unitGameVersion = catalog.gameVersion;
    return [...catalog.units];
  }).catch(error => {
    defaultLoad = undefined;
    throw error;
  });
}

/** 专精全称（例如「国民近卫军」「近卫坦克旅」「美国海军陆战队」） */
export function specName(id: number, specs: readonly Spec[] = SPECS): string {
  if (id === 12) return "国民近卫军";
  return specs.find((s) => s.id === id)?.nameZh ?? SPEC_FULL_FALLBACK[id] ?? String(id);
}

/** 专精简写（例如「国近」「近坦」「马润」） */
export function specShort(id: number): string {
  return SPEC_SHORT[id] ?? SPECS.find((s) => s.id === id)?.shortZh ?? specName(id);
}

export function unitDef(id: number | undefined): UnitDef | undefined {
  return defaultCatalog?.unitDef(id);
}

/** 判断某单位是否存在非默认改装 */
export function hasCustomMods(u: UnitDef, mods?: Record<number, number>): boolean {
  if (!u.mods?.length || !mods) return false;
  return u.mods.some((m) => {
    const sel = mods[m.id];
    return sel !== undefined && sel !== m.def && m.opts.some((o) => o.id === sel);
  });
}

/** 将回放里记录的原始 Option.Id 列表（来自 Details.UnitInfos.Options 或 0xd2 cdata）映射成 mods 覆盖表 */
export function optionIdsToMods(u: UnitDef, optionIds?: readonly number[]): Record<number, number> | undefined {
  if (!u.mods?.length || !optionIds?.length) return undefined;
  const set = new Set(optionIds);
  let out: Record<number, number> | undefined;
  for (const m of u.mods) {
    for (const o of m.opts) {
      if (set.has(o.id)) {
        if (o.id !== m.def) {
          if (!out) out = {};
          out[m.id] = o.id;
        }
        break;
      }
    }
  }
  return out;
}

/** 提取单位当前已选的非默认改装摘要（用于回放单位卡和出勤明细展示） */
export function unitModSummary(u: UnitDef, mods?: Record<number, number>): { slot: string; name: string }[] {
  if (!u.mods?.length || !mods) return [];
  const res: { slot: string; name: string }[] = [];
  for (const m of u.mods) {
    const sel = mods[m.id];
    if (sel === undefined || sel === m.def) continue;
    const o = m.opts.find((x) => x.id === sel);
    if (o) res.push({ slot: m.slot, name: o.n });
  }
  return res;
}

function dedupWeapons(ws: Weapon[]): Weapon[] {
  const out: Weapon[] = [];
  const seen = new Map<string, number>();
  for (const w of ws) {
    const key = `${w.n}|${w.r[0]},${w.r[1]},${w.r[2]}|${w.g ? 1 : 0}`;
    const prev = seen.get(key);
    if (prev !== undefined) {
      if (w.pen > out[prev].pen) out[prev] = w;
      continue;
    }
    seen.set(key, out.length);
    out.push(w);
  }
  return out;
}

/** 按当前选定的武器/装备改装槽位动态合成有效单位属性（费用、改型名、标牌、武器、视野、机动、装甲、隐蔽、能力） */
export function resolveUnit(u: UnitDef, mods?: Record<number, number>): UnitDef {
  if (!hasCustomMods(u, mods)) return u;
  const slotList = u.mods!;
  let defOptSum = 0;
  let activeOptSum = 0;
  let name = u.baseName ?? u.name;
  let label = u.baseLabel ?? u.label;
  let vision: [number, number, number] = [...u.vision];
  let speed: [number, number] = [...u.speed];
  let stealth = u.stealth;
  let arm: [number, number, number] | undefined = u.arm ? [...u.arm] : undefined;
  let men = u.men;
  const suffixes: string[] = [];
  let repOpt: UnitModOpt | null = null;
  const activeOpts: UnitModOpt[] = [];

  for (const m of slotList) {
    const defOpt = m.opts.find((o) => o.id === m.def) ?? m.opts[0];
    const selId = mods?.[m.id];
    const opt = (selId !== undefined ? m.opts.find((o) => o.id === selId) : undefined) ?? defOpt;
    defOptSum += defOpt.c;
    activeOptSum += opt.c;
    activeOpts.push(opt);

    if (opt.rep) repOpt = opt;
    if (opt.rn) name = opt.rn;
    if (opt.sfx) suffixes.push(opt.sfx);
    if (opt.lbl) label = opt.lbl;
    if (opt.vis) vision = [...opt.vis];
    if (opt.spd) speed = [...opt.spd];
    if (opt.stl !== undefined) stealth = opt.stl;
    if (opt.arm) arm = [...opt.arm];
    if (opt.men !== undefined) men = opt.men;
  }

  for (const sfx of suffixes) {
    if (!name.endsWith(sfx)) name += sfx;
  }

  let weapons: Weapon[];
  let ab: string[];
  if (repOpt) {
    weapons = repOpt.w ? [...repOpt.w] : [];
    ab = repOpt.ab ? [...repOpt.ab] : [];
  } else {
    const accW: Weapon[] = u.baseW ? [...u.baseW] : [];
    const accAb: string[] = u.baseAb ? [...u.baseAb] : [];
    let anySlotHasWeapons = false;
    for (const opt of activeOpts) {
      if (opt.w !== undefined) {
        anySlotHasWeapons = true;
        accW.push(...opt.w);
      }
      if (opt.ab) {
        for (const t of opt.ab) if (!accAb.includes(t)) accAb.push(t);
      }
    }
    weapons = anySlotHasWeapons || u.baseW ? dedupWeapons(accW) : u.weapons;
    ab = accAb;
  }

  const baseCost = Math.max(0, u.cost - defOptSum);
  return {
    ...u,
    name,
    label,
    cost: baseCost + activeOptSum,
    vision,
    speed,
    stealth,
    arm,
    men,
    ab: ab.length ? ab : undefined,
    weapons,
  };
}

export interface Ring {
  r: number;
  label: string;
  kind: "weapon" | "at" | "air" | "vision";
}

export const RING_COLORS: Record<Ring["kind"], string> = {
  weapon: "#ffb347",
  at: "#ff6b6b",
  air: "#5ad1ff",
  vision: "#f4f4f4",
};

/** 射程圈：对地武器按半径合并，制导/攻顶反坦克单独一类；有对空能力时加对空圈；最后是对地视野 */
export function unitRings(u: UnitDef): Ring[] {
  const by = new Map<string, { r: number; names: string[]; kind: Ring["kind"] }>();
  const add = (r: number, kind: Ring["kind"], name: string) => {
    if (r <= 0) return;
    const key = `${kind}:${r}`;
    const e = by.get(key) ?? { r, names: [], kind };
    if (!e.names.includes(name)) e.names.push(name);
    by.set(key, e);
  };
  for (const w of u.weapons) {
    const kind: Ring["kind"] = w.g && w.pen >= 200 ? "at" : "weapon";
    // 导弹和炮共用发射器名（如 2A46M-5-01），制导武器标弹药名更好认
    const name = w.g && w.a ? w.a : w.n;
    add(w.r[0], kind, name);
    add(Math.max(w.r[1], w.r[2]), "air", name);
  }
  const rings = [...by.values()].map((e) => ({ r: e.r, kind: e.kind, label: e.names.slice(0, 2).join(" / ") }));
  if (u.vision[0] > 0) rings.push({ r: u.vision[0], kind: "vision", label: "视野" });
  return rings.sort((a, b) => a.r - b.r);
}

/**
 * 观察者离地高度：
 * - 驻楼步兵直接使用游戏实测的 BuildingSegmentComponent.ShootPosition（高层楼配显式高层观察点，中低楼及残骸退回碰撞盒中点）
 * - 游戏中无“高楼视野倍率加成”，高楼视野优势纯粹来自 3D 观察高度越过 15 m 树冠与周围低矮建筑
 */
export function observer(
  u: UnitDef,
  hf: HeightField,
  p: [number, number],
  garrison = true,
  alt?: number,
  garrisonEye?: number,
): { eye: number; inBuilding: boolean } | null {
  const base = u.type === "Helicopter"
    ? helicopterEye(alt ?? hf.helicopterAltitude(...p, "low"), u.h)
    : alt ?? eyeHeight(u);
  if (base === null) return null;
  if (u.type === "Infantry" && garrison && garrisonEye !== undefined && garrisonEye > 0) {
    return { eye: Math.max(base, garrisonEye), inBuilding: true };
  }
  return { eye: base, inBuilding: false };
}

/** 视野计算用的眼高（米）：直升机按悬停高度算，飞机不算 */
export function eyeHeight(u: UnitDef): number | null {
  if (u.type === "Plane") return null;
  if (u.type === "Helicopter") return helicopterEye(HELICOPTER_ALTITUDE.low, u.h);
  return Math.max(1.6, u.h || 2);
}
