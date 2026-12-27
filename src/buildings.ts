// 建筑实例、驻楼观察点和残骸足迹。地图数据只读共享，每个场景自行维护损毁状态。
import type { HeightField, RubbleFootprint } from "./heightfield.ts";
import type { MapInfo } from "./maps.ts";
import type { Mark } from "./scene-contract.ts";

export type BuildingShape = "box" | "cyl" | "sphere";

export interface BuildingType {
  name: string;
  cls: string;
  /** 体块：中心 xyz、半尺寸 xyz（预制体局部坐标，已换算到沙盘坐标系） */
  boxes: number[][];
  /** false 表示不可驻军的大型实心构筑物（油罐、气罐、集装箱、城墙等）；缺省为 true */
  enterable?: boolean;
  /** 几何体外形，缺省为 "box" */
  shape?: BuildingShape;
  /** 游戏实测完整态观察点高度（ShootPosition 或碰撞盒中点，预制体局部米） */
  eye?: number;
  /** 完整态步兵容量 */
  cap?: number;
  /** 建筑结构耐久 */
  dur?: number;
  /** 塌后真实残骸碰撞盒高度（预制体局部米） */
  ruinH?: number;
  /** 塌后残骸观察点高度（预制体局部米；0 = 不可进人废墟） */
  ruinEye?: number;
  /** 塌后残骸步兵容量 */
  ruinCap?: number;
  /** 塌后是否仍可进人（游戏内 82/91 种可进人，船/堡垒/飞机等 9 种不可进人） */
  ruinEnterable?: boolean;
}

export interface BuildingHit {
  idx: number;
  x: number;
  y: number;
  /** 完整态最高体块的世界顶高 */
  top: number;
  /** 完整态楼高（离地米） */
  intactH: number;
  /** 塌后真实残骸高度（离地米，供 LOS 遮挡） */
  ruinH: number;
  /** 当前状态下供兵模落脚的可视高度（离地米；不可进人时为 0） */
  standH: number;
  /** 当前真实视野眼高（离地米；不可进人时为 0） */
  eye: number;
  /** 完整态真实视野眼高（离地米） */
  intactEye: number;
  /** 塌后真实视野眼高（离地米；不可进人废墟为 0） */
  ruinEye: number;
  cap: number;
  intactCap: number;
  ruinCap: number;
  dur: number;
  dist: number;
  name: string;
  /** 完整态是否可进人 */
  enterable: boolean;
  /** 塌后是否仍可进人 */
  ruinEnterable: boolean;
  /** 当前状态是否可驻守 */
  canEnterNow: boolean;
  /** 游戏内是否带 RemainInitializer（可真实倒塌） */
  gameDestructible: boolean;
  destroyed: boolean;
  footprints: RubbleFootprint[];
}

export interface BuildingOptions {
  includeNonEnterable?: boolean;
  includeDestroyed?: boolean;
  exclude?: ReadonlySet<number>;
}

export interface BuildingData {
  readonly src: Float32Array;
  readonly types: readonly BuildingType[];
  readonly count: number;
}

// 同一张地图的渲染、规划和回放只校验一次。缓存不含高度场或损毁记录。
const views = new WeakMap<ArrayBuffer, BuildingData>();

/** 每个实例为 8 个 float32，直接在加载器的原始缓冲区上建立视图。 */
export function readBuildings(info: MapInfo, buffer: ArrayBuffer): BuildingData {
  const meta = info.buildings;
  if (!meta || buffer.byteLength !== meta.count * 32) throw new Error("buildings.bin 与地图清单不匹配");
  const cached = views.get(buffer);
  if (cached?.types === meta.types && cached.count === meta.count) return cached;
  const src = new Float32Array(buffer);
  for (let i = 0; i < src.length; i += 8) {
    if (!meta.types[src[i + 7]]?.boxes.length) throw new Error("buildings.bin 中存在无效建筑类型");
    for (let j = i; j < i + 7; j++) {
      if (!Number.isFinite(src[j])) throw new Error("buildings.bin 中存在无效建筑坐标或尺寸");
    }
  }
  const data = Object.freeze({ src, types: meta.types, count: meta.count });
  views.set(buffer, data);
  return data;
}

/** 旧版把废墟和驻楼步兵放在最高体块的中心。核对位置不必加载整张地图的高程和导航。 */
export function buildingTop(data: BuildingData, idx: number, nearest?: number[]) {
  const { src, types } = data;
  const i = idx * 8, t = types[src[i + 7]];
  const yaw = src[i + 3], c = Math.cos(yaw), s = Math.sin(yaw);
  const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
  let highest = nearest ?? t.boxes[0];
  for (const box of t.boxes) {
    if (box[1] + box[4] > highest[1] + highest[4]) highest = box;
  }
  const [cx, cy, cz, , hy] = highest;
  const top = src[i + 2] + sy * (cy + hy);
  const x = src[i] + c * sx * cx + s * sz * cz, y = src[i + 1] - s * sx * cx + c * sz * cz;
  return { x, y, top, type: t };
}

export class BuildingIndex {
  readonly data: BuildingData;
  private readonly hf: HeightField;
  private destroyed = new Set<number>();
  private destroyedSig = "";
  private destroyedFootprints: RubbleFootprint[] = [];

  constructor(data: BuildingData, hf: HeightField) {
    this.data = data;
    this.hf = hf;
  }

  hasBuilding(idx: number): boolean {
    return Number.isInteger(idx) && idx >= 0 && idx < this.data.count;
  }

  isDestroyed(idx: number) {
    return this.destroyed.has(idx);
  }

  setDestroyed(indices: Iterable<number>) {
    const valid = new Set<number>();
    for (const idx of indices) if (this.hasBuilding(idx)) valid.add(idx);
    const uniq = [...valid].sort((a, b) => a - b);
    const sig = uniq.join(",");
    const changed = sig !== this.destroyedSig;
    if (changed) {
      this.destroyed = valid;
      this.destroyedSig = sig;
      this.destroyedFootprints = uniq.flatMap(idx => this.footprintsOf(idx));
    }
    return { changed, footprints: this.destroyedFootprints, sig };
  }

  /** 计算某栋建筑完整态与塌后残骸态的真实高度、视野眼高与容量参数 */
  metricsOf(idx: number, refX?: number, refY?: number) {
    const { src, types } = this.data;
    const i = idx * 8;
    const t = types[src[i + 7]];
    const px = src[i], pz = src[i + 1], baseWorld = src[i + 2], sy = src[i + 5];
    const hf = this.hf;
    const g0 = hf.ground(refX ?? px, refY ?? pz);
    const baseOff = baseWorld - g0;
    let localTop = 0;
    for (const [, cy, , , hy] of t.boxes) {
      const top = cy + hy;
      if (top > localTop) localTop = top;
    }
    const intactH = Math.max(0, baseOff + sy * localTop);
    const enterable = t.enterable !== false;
    const gameDestructible = enterable && t.ruinH !== undefined;
    const intactEye = enterable
      ? (t.eye !== undefined ? Math.max(1.6, baseOff + sy * t.eye) : Math.max(1.6, intactH * 0.5))
      : 0;
    const ruinEnterable = enterable && (t.ruinEnterable ?? false);
    const rubbleHeight = hf.rules.rubbleHeight;
    const ruinH = gameDestructible
      ? Math.max(1.0, baseOff + sy * t.ruinH!)
      : rubbleHeight;
    const ruinEye = ruinEnterable
      ? (t.ruinEye !== undefined ? Math.max(1.6, baseOff + sy * t.ruinEye) : Math.max(1.6, ruinH * 0.5))
      : 0;
    const intactCap = enterable ? (t.cap ?? 0) : 0;
    const ruinCap = ruinEnterable ? (t.ruinCap ?? intactCap) : 0;
    const dur = enterable ? (t.dur ?? 0) : 0;
    const destroyed = this.destroyed.has(idx);
    const visualRuinH = ruinH <= rubbleHeight
      ? rubbleHeight
      : Math.max(rubbleHeight + 0.5, Math.min(ruinH, intactH * 0.88));
    const canEnterNow = enterable && (!destroyed || ruinEnterable);
    const standH = !destroyed ? intactH : ruinEnterable ? visualRuinH : 0;
    const eye = canEnterNow ? (destroyed ? ruinEye : intactEye) : 0;
    const cap = canEnterNow ? (destroyed ? ruinCap : intactCap) : 0;
    return {
      intactH, ruinH, visualRuinH, standH,
      eye, intactEye, ruinEye,
      cap, intactCap, ruinCap, dur,
      enterable, ruinEnterable, canEnterNow, gameDestructible, destroyed,
    };
  }

  /** 判断某坐标是否处于已摧毁建筑的废墟范围内 */
  isDestroyedAt(x: number, y: number): boolean {
    for (const f of this.destroyedFootprints) {
      const dx = x - f.wx, dz = y - f.wz;
      const lx = dx * f.c - dz * f.s, lz = dx * f.s + dz * f.c;
      if (Math.abs(lx) <= f.hx + 4 && Math.abs(lz) <= f.hz + 4) return true;
    }
    return false;
  }

  /** 查询某坐标上可供步兵驻守（或刚塌毁）的建筑状态，用于精确读取游戏 ShootPosition 观察高度 */
  garrisonAt(x: number, y: number): BuildingHit | null {
    return this.findBuilding(x, y, 10, { includeNonEnterable: false, includeDestroyed: true });
  }

  private footprintsOf(idx: number): RubbleFootprint[] {
    const { src, types } = this.data;
    const i = idx * 8;
    const t = types[src[i + 7]];
    const m = this.metricsOf(idx);
    const px = src[i], pz = src[i + 1], yaw = src[i + 3];
    const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const shape = t.shape ?? "box";
    const out: RubbleFootprint[] = [];
    for (const [cx, , cz, hx, hy, hz] of t.boxes) {
      if (hy * sy < 0.8) continue;
      out.push({
        wx: px + c * sx * cx + s * sz * cz,
        wz: pz - s * sx * cx + c * sz * cz,
        c, s,
        hx: hx * sx,
        hz: hz * sz,
        shape,
        ruinH: m.ruinH,
      });
    }
    return out;
  }

  /**
   * 找离 (x, y) 最近的建筑体块：点到体块轮廓（考虑朝向）的距离不超过 R 米就算。
   * 默认匹配“当前可进人”的建筑（完整可进人建筑 + 塌后仍可进人的残骸，供步兵吸附）；
   * 拆楼工具传入 includeNonEnterable / includeDestroyed。
   */
  findBuilding(
    x: number,
    y: number,
    R: number,
    opts?: BuildingOptions,
  ): BuildingHit | null {
    const { src, types } = this.data;
    const allowNonEnterable = opts?.includeNonEnterable ?? false;
    const allowDestroyed = opts?.includeDestroyed ?? false;
    const exclude = opts?.exclude;
    let hit = -1, dist = Infinity;
    let nearest: number[] | undefined;

    for (let i = 0; i < src.length; i += 8) {
      const px = src[i], pz = src[i + 1];
      if (Math.abs(px - x) > 300 || Math.abs(pz - y) > 300) continue;
      const t = types[src[i + 7]];
      if (!t) continue;
      const enterable = t.enterable !== false;
      if (!allowNonEnterable && !enterable) continue;
      const bIdx = i >> 3;
      if (exclude?.has(bIdx)) continue;
      const destroyed = this.destroyed.has(bIdx);
      const ruinEnterable = enterable && (t.ruinEnterable ?? false);
      if (!allowDestroyed && destroyed && !ruinEnterable) continue;

      const yaw = src[i + 3], c = Math.cos(yaw), s = Math.sin(yaw);
      const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
      const round = t.shape === "cyl" || t.shape === "sphere";
      for (const box of t.boxes) {
        const [cx, , cz, hx, hy, hz] = box;
        if (hy * sy < 1.5) continue;
        const wx = px + c * sx * cx + s * sz * cz, wz = pz - s * sx * cx + c * sz * cz;
        const dx = x - wx, dz = y - wz;
        const lx = dx * c - dz * s, lz = dx * s + dz * c;
        let d: number;
        if (round) {
          const rx = Math.max(hx * sx, 0.5), rz = Math.max(hz * sz, 0.5);
          const normR = Math.hypot(lx / rx, lz / rz);
          d = normR <= 1 ? 0 : (normR - 1) * Math.min(rx, rz);
        } else {
          d = Math.hypot(Math.max(Math.abs(lx) - hx * sx, 0), Math.max(Math.abs(lz) - hz * sz, 0));
        }
        if (d <= R && d < dist) {
          dist = d;
          hit = bIdx;
          nearest = box;
        }
      }
    }
    return this.describe(hit, dist, nearest);
  }

  building(idx: number): BuildingHit | null {
    return this.describe(idx, 0);
  }

  /** 多体块建筑取最高楼顶，等高时沿用命中体块。 */
  private describe(idx: number, dist: number, nearest?: number[]): BuildingHit | null {
    if (!this.hasBuilding(idx)) return null;
    const { x, y, top, type: t } = buildingTop(this.data, idx, nearest);
    const m = this.metricsOf(idx, x, y);
    return {
      idx, x, y, top, dist, name: t.name,
      intactH: m.intactH,
      ruinH: m.ruinH,
      standH: m.standH,
      eye: m.eye,
      intactEye: m.intactEye,
      ruinEye: m.ruinEye,
      cap: m.cap,
      intactCap: m.intactCap,
      ruinCap: m.ruinCap,
      dur: m.dur,
      enterable: m.enterable,
      ruinEnterable: m.ruinEnterable,
      canEnterNow: m.canEnterNow,
      gameDestructible: m.gameDestructible,
      destroyed: m.destroyed,
      footprints: this.footprintsOf(idx),
    };
  }
}

/** 模型高度与视野眼高分开。兼容旧方案中只记录屋顶高度的步兵。 */
export function garrisonHeights(index: BuildingIndex | undefined, mark: Pick<Mark, "pts" | "roof">) {
  const p = mark.pts[0];
  const hit = index?.garrisonAt(...p);
  if (hit) return {
    eye: hit.eye, standH: hit.canEnterNow ? hit.standH : 0,
    footprints: hit.canEnterNow ? hit.footprints : undefined,
  };
  const roof = index?.isDestroyedAt(...p) ? 0 : mark.roof ?? 0;
  return { eye: roof > 2 ? roof : 0, standH: Math.max(0, roof) };
}
