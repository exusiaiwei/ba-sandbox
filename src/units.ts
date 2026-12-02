// 单位库与射程。数据见 scripts/build_units.py；距离都是引擎单位（和地图坐标一致），显示时乘 UI_SCALE。
import type { HeightField } from "./heightfield";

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

export interface UnitDef {
  id: number;
  name: string;
  nation: "ru" | "us";
  cat: "Recon" | "Infantry" | "Combat" | "Support" | "Helicopters" | "Air";
  role: string;
  type: "Vehicle" | "Infantry" | "Helicopter" | "Plane";
  cost: number;
  stealth: number;
  h: number;
  /** 车长、车宽（米，引擎单位） */
  len: number;
  wid: number;
  vision: [number, number, number];
  speed: [number, number];
  weapons: Weapon[];
  /** 可用的专精 id */
  specs: number[];
  /** 游戏标牌名（见 icons.ts） */
  label?: string;
}

export interface Spec {
  id: number;
  nation: "ru" | "us";
  name: string;
  nameZh: string;
}

export const CAT_ZH: Record<UnitDef["cat"], string> = {
  Recon: "侦察", Infantry: "步兵", Combat: "战斗", Support: "支援", Helicopters: "直升机", Air: "空中",
};
/** 兵种符号（简化的北约符号意象） */
export const CAT_GLYPH: Record<UnitDef["cat"], string> = {
  Recon: "◇", Infantry: "✕", Combat: "◼", Support: "◎", Helicopters: "⌖", Air: "✈",
};
export const NATION_ZH = { ru: "俄", us: "美" };

let defs: Map<number, UnitDef> | null = null;
let list: UnitDef[] = [];
export let SPECS: Spec[] = [];

export async function loadUnits(): Promise<UnitDef[]> {
  if (defs) return list;
  const r = await fetch(`${import.meta.env.BASE_URL}units.json`);
  if (!r.ok) throw new Error(`单位数据加载失败：${r.status}`);
  const d: { specs: Spec[]; units: UnitDef[] } = await r.json();
  list = d.units;
  SPECS = d.specs;
  defs = new Map(list.map((u) => [u.id, u]));
  return list;
}

export function specName(id: number) {
  return SPECS.find((s) => s.id === id)?.nameZh ?? String(id);
}

export function unitDef(id: number | undefined): UnitDef | undefined {
  return id === undefined ? undefined : defs?.get(id);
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
  _hf: HeightField,
  _p: [number, number],
  garrison = true,
  alt?: number,
  garrisonEye?: number,
): { eye: number; inBuilding: boolean } | null {
  const base = alt ?? eyeHeight(u);
  if (base === null) return null;
  if (u.type === "Infantry" && garrison && garrisonEye !== undefined && garrisonEye > 0) {
    return { eye: Math.max(base, garrisonEye), inBuilding: true };
  }
  return { eye: base, inBuilding: false };
}

/** 视野计算用的眼高（米）：直升机按悬停高度算，飞机不算 */
export function eyeHeight(u: UnitDef): number | null {
  if (u.type === "Plane") return null;
  if (u.type === "Helicopter") return 40;
  return Math.max(1.6, u.h || 2);
}
