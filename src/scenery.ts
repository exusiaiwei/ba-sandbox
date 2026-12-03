// 实景层：建筑体块（含油罐/气罐/冷却塔/集装箱等不可进人构筑物与可交互废墟）和低多边形树。
// 数据来自游戏的摆放表，外形只用包围盒和简单几何体，不用游戏模型。
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RUBBLE_HEIGHT, type HeightField, type RubbleFootprint } from "./heightfield";
import { DATA_VER, type MapInfo } from "./maps";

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

export interface TreeType {
  name: string;
  height: number;
  radius: number;
  kind: "broadleaf" | "birch" | "conifer" | "bush";
  fall: boolean;
}

/** 楼体颜色（sRGB）：墙、屋顶 */
const BUILDING_COLORS: Record<string, [string, string]> = {
  brick: ["#a8705a", "#5d4a43"],
  panel: ["#c9c4b8", "#6d6d6a"],
  commercial: ["#d6cdb8", "#77736b"],
  industrial: ["#9a9d9b", "#5b6266"],
  silo: ["#cfd5da", "#939ca3"],
  container: ["#5c768a", "#43596b"],
  military: ["#8f957d", "#555a4c"],
  farm: ["#9e6f4c", "#6b4f3e"],
  village: ["#d9c9a4", "#8a4a3a"],
  church: ["#e6e1d6", "#5f7a72"],
  misc: ["#b6afa2", "#6a6660"],
};

const RUBBLE_WALL = new THREE.Color("#49423c");
const RUBBLE_ROOF = new THREE.Color("#332e29");
const RUIN_WALL = new THREE.Color("#5a534c");
const RUIN_ROOF = new THREE.Color("#38332e");

const TREE_COLORS: Record<string, string> = {
  broadleaf: "#4f6f33",
  birch: "#7c9a45",
  conifer: "#2f4c2c",
  bush: "#5b7a3a",
};
const FALL_COLORS = ["#b5752c", "#c79a35", "#8f5a2a", "#a3842f"];

/** 区块边长（米）：每块每种树一个 InstancedMesh，视锥剔除按块进行 */
const CHUNK = 1500;

function rand(i: number) {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function shapeGeometry(shape: BuildingShape): THREE.BufferGeometry {
  if (shape === "cyl") return new THREE.CylinderGeometry(0.5, 0.5, 1, 18);
  if (shape === "sphere") return new THREE.SphereGeometry(0.5, 16, 12);
  return new THREE.BoxGeometry(1, 1, 1);
}

function treeGeometry(kind: TreeType["kind"]): THREE.BufferGeometry {
  const paint = (g: THREE.BufferGeometry, c: THREE.Color) => {
    const n = g.getAttribute("position").count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(a, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(a, 3));
    return g.index ? g.toNonIndexed() : g;
  };
  const crownC = new THREE.Color(1, 1, 1), trunkC = new THREE.Color(0.35, 0.3, 0.26);
  const trunk = (h: number, r: number) => paint(new THREE.CylinderGeometry(r * 0.7, r, h, 5, 1).translate(0, h / 2, 0), trunkC);
  let crown: THREE.BufferGeometry;
  switch (kind) {
    case "conifer":
      crown = new THREE.ConeGeometry(1, 0.85, 7, 1).translate(0, 0.15 + 0.425, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.2, 0.08)])!;
    case "birch":
      crown = new THREE.IcosahedronGeometry(1, 0).scale(0.75, 0.38, 0.75).translate(0, 0.6, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.35, 0.06)])!;
    case "bush":
      crown = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.5, 1).translate(0, 0.45, 0);
      return paint(crown, crownC);
    default:
      crown = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.4, 1).translate(0, 0.6, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.3, 0.09)])!;
  }
}

function buildingMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
  // 朝上的面用屋顶色：屋顶色放在实例属性 roofColor 里
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 roofColor;\nvarying vec3 vRoof;\nvarying float vUp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRoof = roofColor;\nvUp = objectNormal.y;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRoof;\nvarying float vUp;")
      .replace("#include <color_fragment>", "#include <color_fragment>\nif (vUp > 0.5) diffuseColor.rgb = vRoof;");
  };
  return m;
}

interface ShapeBucket {
  shape: BuildingShape;
  mesh: THREE.InstancedMesh;
  baseWall: Float32Array;
  baseRoof: Float32Array;
  wallAttr: THREE.InstancedBufferAttribute;
  roofAttr: THREE.InstancedBufferAttribute;
  bIdx: Int32Array;
  boxIdx: Uint16Array;
}

export class Scenery {
  readonly group = new THREE.Group();
  private buildings: { buckets: ShapeBucket[]; src: Float32Array; types: BuildingType[]; count: number } | null = null;
  private trees: { meshes: THREE.InstancedMesh[]; slots: { mesh: THREE.InstancedMesh; idx: Int32Array }[] } | null = null;
  private treeData: { x: Float32Array; y: Float32Array; w: Float32Array; h: Float32Array; t: Uint8Array; types: TreeType[] } | null = null;
  private destroyed = new Set<number>();
  private destroyedSig = "";
  private destroyedFootprints: RubbleFootprint[] = [];
  private hf: HeightField | null = null;
  private exag = 1;
  private showBuildings = true;
  private showTrees = true;
  private castShadows = true;

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    this.group.clear();
    this.buildings = null;
    this.trees = null;
    this.treeData = null;
    this.destroyed.clear();
    this.destroyedSig = "";
    this.destroyedFootprints = [];
  }

  async load(info: MapInfo, hf: HeightField, base: string, exag: number) {
    this.dispose();
    this.hf = hf;
    this.exag = exag;
    const jobs: Promise<void>[] = [];
    const q = `?v=${DATA_VER}`;
    if (info.buildings?.count)
      jobs.push(fetch(`${base}buildings.bin${q}`).then((r) => r.arrayBuffer()).then((b) => this.makeBuildings(new Float32Array(b), info.buildings!.types)));
    if (info.trees?.count)
      jobs.push(fetch(`${base}trees.bin${q}`).then((r) => r.arrayBuffer()).then((b) => this.makeTrees(b, info, info.trees!.types)));
    await Promise.all(jobs);
  }

  setVisible(buildings: boolean, trees: boolean) {
    this.showBuildings = buildings;
    if (this.buildings) for (const b of this.buildings.buckets) b.mesh.visible = buildings;
    this.showTrees = trees;
    if (this.trees) for (const m of this.trees.meshes) m.visible = trees;
  }

  /** 按距离剔除树木区块：3D 看离相机的距离，2D 看缩放程度（每像素多少米） */
  update(cam: THREE.Vector3, mode: "2d" | "3d", mpp: number) {
    if (!this.trees) return;
    for (const m of this.trees.meshes) {
      if (!this.showTrees) { m.visible = false; continue; }
      const bush = m.userData.kind === "bush";
      if (mode === "2d") m.visible = mpp < (bush ? 2.5 : 9);
      else {
        const s = m.boundingSphere!;
        const d = s.center.distanceTo(cam) - s.radius;
        m.visible = d < (bush ? 2500 : 9000);
      }
    }
  }

  setShadows(on: boolean) {
    this.castShadows = on;
    if (this.buildings) {
      for (const b of this.buildings.buckets) {
        b.mesh.castShadow = on;
        b.mesh.receiveShadow = on;
      }
    }
    if (this.trees) for (const m of this.trees.meshes) m.castShadow = on;
  }

  setExag(v: number) {
    this.exag = v;
    if (this.buildings) this.layoutBuildings();
    if (this.trees) this.layoutTrees();
  }

  hasBuilding(idx: number): boolean {
    return !!this.buildings && idx >= 0 && idx < this.buildings.count;
  }

  /** 同步被摧毁的建筑集合：坍塌为低矮焦黑废墟并返回足迹供 HeightField 抹平障碍高度 */
  setDestroyed(indices: Iterable<number>): { changed: boolean; footprints: RubbleFootprint[]; sig: string } {
    const valid: number[] = [];
    const count = this.buildings?.count ?? 0;
    for (const idx of indices) {
      if (Number.isInteger(idx) && idx >= 0 && idx < count) valid.push(idx);
    }
    valid.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const idx of valid) if (uniq.length === 0 || uniq[uniq.length - 1] !== idx) uniq.push(idx);
    const sig = uniq.join(",");
    if (sig === this.destroyedSig) return { changed: false, footprints: this.destroyedFootprints, sig };

    this.destroyed = new Set(uniq);
    this.destroyedSig = sig;
    this.destroyedFootprints = [];
    for (const idx of uniq) this.destroyedFootprints.push(...this.footprintsOf(idx));
    if (this.buildings) this.layoutBuildings();
    return { changed: true, footprints: this.destroyedFootprints, sig };
  }

  /** 计算某栋建筑完整态与塌后残骸态的真实高度、视野眼高与容量参数 */
  private metricsOf(idx: number, refX?: number, refY?: number) {
    const { src, types } = this.buildings!;
    const i = idx * 8;
    const t = types[src[i + 7]];
    const px = src[i], pz = src[i + 1], baseWorld = src[i + 2], sy = src[i + 5];
    const g0 = this.hf ? this.hf.ground(refX ?? px, refY ?? pz) : baseWorld;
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
    const ruinH = gameDestructible
      ? Math.max(1.0, baseOff + sy * t.ruinH!)
      : RUBBLE_HEIGHT;
    const ruinEye = ruinEnterable
      ? (t.ruinEye !== undefined ? Math.max(1.6, baseOff + sy * t.ruinEye) : Math.max(1.6, ruinH * 0.5))
      : 0;
    const intactCap = enterable ? (t.cap ?? 0) : 0;
    const ruinCap = ruinEnterable ? (t.ruinCap ?? intactCap) : 0;
    const dur = enterable ? (t.dur ?? 0) : 0;
    const destroyed = this.destroyed.has(idx);
    const visualRuinH = ruinH <= RUBBLE_HEIGHT
      ? RUBBLE_HEIGHT
      : Math.max(RUBBLE_HEIGHT + 0.5, Math.min(ruinH, intactH * 0.88));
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
    if (!this.buildings || idx < 0 || idx >= this.buildings.count) return [];
    const { src, types } = this.buildings;
    const i = idx * 8;
    const t = types[src[i + 7]];
    if (!t) return [];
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
    opts?: { includeNonEnterable?: boolean; includeDestroyed?: boolean; exclude?: ReadonlySet<number> },
  ): BuildingHit | null {
    if (!this.buildings) return null;
    const { src, types } = this.buildings;
    const allowNonEnterable = opts?.includeNonEnterable ?? false;
    const allowDestroyed = opts?.includeDestroyed ?? false;
    const exclude = opts?.exclude;
    let best: { idx: number; x: number; y: number; top: number; dist: number; name: string } | null = null;
    let hit = -1;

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
      for (const [cx, cy, cz, hx, hy, hz] of t.boxes) {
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
        if (d <= R && (!best || d < best.dist)) {
          best = { idx: bIdx, x: wx, y: wz, top: src[i + 2] + sy * (cy + hy), dist: d, name: t.name };
          hit = i;
        }
      }
    }
    if (!best || hit < 0) return null;
    // 一栋楼由多个体块组成（裙楼 + 塔楼），取该栋楼最高那块的中心和顶高
    const t = types[src[hit + 7]], yaw = src[hit + 3], c = Math.cos(yaw), s = Math.sin(yaw);
    const sx = src[hit + 4], sy = src[hit + 5], sz = src[hit + 6];
    for (const [cx, cy, cz, , hy] of t.boxes) {
      const top = src[hit + 2] + sy * (cy + hy);
      if (top > best.top) {
        best = { ...best, top, x: src[hit] + c * sx * cx + s * sz * cz, y: src[hit + 1] - s * sx * cx + c * sz * cz };
      }
    }
    const m = this.metricsOf(best.idx, best.x, best.y);
    return {
      ...best,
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
      footprints: this.footprintsOf(best.idx),
    };
  }

  // ---------- 建筑 ----------

  private makeBuildings(src: Float32Array, types: BuildingType[]) {
    const count = src.length >> 3;
    const byShape: Record<BuildingShape, { bIdx: number[]; boxIdx: number[] }> = {
      box: { bIdx: [], boxIdx: [] },
      cyl: { bIdx: [], boxIdx: [] },
      sphere: { bIdx: [], boxIdx: [] },
    };
    for (let bIdx = 0; bIdx < count; bIdx++) {
      const t = types[src[bIdx * 8 + 7]];
      if (!t) continue;
      const sh: BuildingShape = t.shape ?? "box";
      const list = byShape[sh];
      for (let b = 0; b < t.boxes.length; b++) {
        list.bIdx.push(bIdx);
        list.boxIdx.push(b);
      }
    }

    const buckets: ShapeBucket[] = [];
    const c = new THREE.Color();
    for (const shape of ["box", "cyl", "sphere"] as BuildingShape[]) {
      const list = byShape[shape];
      const n = list.bIdx.length;
      if (n === 0) continue;
      const geo = shapeGeometry(shape);
      const baseWall = new Float32Array(n * 3), baseRoof = new Float32Array(n * 3);
      const wall = new Float32Array(n * 3), roof = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        const bIdx = list.bIdx[k];
        const t = types[src[bIdx * 8 + 7]];
        const [wHex, rHex] = BUILDING_COLORS[t.cls] ?? BUILDING_COLORS.misc;
        const j = rand(bIdx * 8) * 0.16 - 0.08;
        c.set(wHex).offsetHSL(0, 0, j);
        c.toArray(baseWall, k * 3);
        c.toArray(wall, k * 3);
        c.set(rHex).offsetHSL(0, 0, j * 0.6);
        c.toArray(baseRoof, k * 3);
        c.toArray(roof, k * 3);
      }
      const roofAttr = new THREE.InstancedBufferAttribute(roof, 3);
      const wallAttr = new THREE.InstancedBufferAttribute(wall, 3);
      geo.setAttribute("roofColor", roofAttr);
      const mesh = new THREE.InstancedMesh(geo, buildingMaterial(), n);
      mesh.instanceColor = wallAttr;
      mesh.castShadow = mesh.receiveShadow = this.castShadows;
      mesh.visible = this.showBuildings;
      this.group.add(mesh);
      buckets.push({
        shape, mesh, baseWall, baseRoof, wallAttr, roofAttr,
        bIdx: Int32Array.from(list.bIdx),
        boxIdx: Uint16Array.from(list.boxIdx),
      });
    }

    this.buildings = { buckets, src, types, count };
    this.layoutBuildings();
  }

  private layoutBuildings() {
    const { buckets, src, types } = this.buildings!;
    const e = this.exag;
    const hf = this.hf;

    for (const bucket of buckets) {
      const { mesh, baseWall, baseRoof, wallAttr, roofAttr, bIdx, boxIdx } = bucket;
      const a = mesh.instanceMatrix.array as Float32Array;
      const wall = wallAttr.array as Float32Array;
      const roof = roofAttr.array as Float32Array;

      for (let k = 0; k < bIdx.length; k++) {
        const bi = bIdx[k];
        const i = bi * 8;
        const t = types[src[i + 7]];
        const [cx, cy, cz, hx, hy, hz] = t.boxes[boxIdx[k]];
        const x = src[i], z = src[i + 1], yaw = src[i + 3];
        const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const wx = x + c * sx * cx + s * sz * cz;
        const wz = z - s * sx * cx + c * sz * cz;
        const o = k * 16;

        if (this.destroyed.has(bi)) {
          const m = this.metricsOf(bi);
          if (m.ruinH <= RUBBLE_HEIGHT) {
            const g = hf ? hf.ground(wx, wz) : src[i + 2];
            const ax = sx * 2 * hx * 1.04, az = sz * 2 * hz * 1.04;
            const ay = RUBBLE_HEIGHT + 0.6;
            a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
            a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
            a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
            a[o + 12] = wx;
            a[o + 13] = g * e + RUBBLE_HEIGHT - ay * 0.5;
            a[o + 14] = wz;
            a[o + 15] = 1;
            RUBBLE_WALL.toArray(wall, k * 3);
            RUBBLE_ROOF.toArray(roof, k * 3);
          } else {
            // 可进人残骸：按真实 _D 预制体残骸高度塌陷并熏黑，保留较矮壳体以真实体现残骸遮挡与观察点下降
            const g0 = hf ? hf.ground(x, z) : src[i + 2];
            const baseY = g0 * e + (src[i + 2] - g0) - 0.5;
            const vr = Math.max(0.15, Math.min(m.visualRuinH / Math.max(m.intactH, 1), 0.88));
            const ax = sx * 2 * hx * 1.02, ay = Math.max(1.2, sy * 2 * hy * vr), az = sz * 2 * hz * 1.02;
            a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
            a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
            a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
            a[o + 12] = wx;
            a[o + 13] = baseY + sy * cy * vr;
            a[o + 14] = wz;
            a[o + 15] = 1;
            RUIN_WALL.toArray(wall, k * 3);
            RUIN_ROOF.toArray(roof, k * 3);
          }
        } else {
          // 地面随垂直夸张抬升，建筑底部相对地面的偏移（如半埋油罐、楼顶烟囱）与楼高本身不拉伸
          const g0 = hf ? hf.ground(x, z) : src[i + 2];
          const baseY = g0 * e + (src[i + 2] - g0) - 0.5;
          const ax = sx * 2 * hx, ay = sy * 2 * hy, az = sz * 2 * hz;
          a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
          a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
          a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
          a[o + 12] = wx;
          a[o + 13] = baseY + sy * cy;
          a[o + 14] = wz;
          a[o + 15] = 1;
          wall[k * 3] = baseWall[k * 3]; wall[k * 3 + 1] = baseWall[k * 3 + 1]; wall[k * 3 + 2] = baseWall[k * 3 + 2];
          roof[k * 3] = baseRoof[k * 3]; roof[k * 3 + 1] = baseRoof[k * 3 + 1]; roof[k * 3 + 2] = baseRoof[k * 3 + 2];
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
      wallAttr.needsUpdate = true;
      roofAttr.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
    }
  }

  // ---------- 树 ----------

  private makeTrees(buf: ArrayBuffer, info: MapInfo, types: TreeType[]) {
    const n = buf.byteLength / 8;
    const u16 = new Uint16Array(buf), u8 = new Uint8Array(buf);
    const [W, H] = info.size;
    const x = new Float32Array(n), y = new Float32Array(n), w = new Float32Array(n), h = new Float32Array(n), t = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = (u16[i * 4] / 65535) * W;
      y[i] = (u16[i * 4 + 1] / 65535) * H;
      w[i] = u8[i * 8 + 4] / 100;
      h[i] = u8[i * 8 + 5] / 100;
      t[i] = u8[i * 8 + 6];
    }
    this.treeData = { x, y, w, h, t, types };

    const geos = new Map<string, THREE.BufferGeometry>();
    const groups = new Map<string, number[]>();
    const cw = Math.ceil(W / CHUNK);
    for (let i = 0; i < n; i++) {
      const kind = types[t[i]]?.kind ?? "broadleaf";
      const ck = Math.floor(Math.max(0, x[i]) / CHUNK) + Math.floor(Math.max(0, y[i]) / CHUNK) * cw;
      const key = `${ck}:${kind}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(i);
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, flatShading: true });
    const meshes: THREE.InstancedMesh[] = [], slots: { mesh: THREE.InstancedMesh; idx: Int32Array }[] = [];
    const c = new THREE.Color();
    for (const [key, list] of groups) {
      const kind = key.split(":")[1] as TreeType["kind"];
      if (!geos.has(kind)) geos.set(kind, treeGeometry(kind));
      const mesh = new THREE.InstancedMesh(geos.get(kind)!, mat, list.length);
      mesh.userData.kind = kind;
      const col = new Float32Array(list.length * 3);
      list.forEach((i, k) => {
        const tt = types[t[i]];
        if (tt?.fall && rand(i * 7) < 0.4) c.set(FALL_COLORS[Math.floor(rand(i * 3) * FALL_COLORS.length)]);
        else c.set(TREE_COLORS[kind]);
        c.offsetHSL((rand(i) - 0.5) * 0.04, (rand(i * 5) - 0.5) * 0.15, (rand(i * 11) - 0.5) * 0.12);
        c.toArray(col, k * 3);
      });
      mesh.instanceColor = new THREE.InstancedBufferAttribute(col, 3);
      mesh.castShadow = this.castShadows;
      mesh.receiveShadow = false;
      mesh.visible = this.showTrees;
      meshes.push(mesh);
      slots.push({ mesh, idx: Int32Array.from(list) });
      this.group.add(mesh);
    }
    this.trees = { meshes, slots };
    this.layoutTrees();
  }

  private layoutTrees() {
    const d = this.treeData!, hf = this.hf!, e = this.exag;
    for (const { mesh, idx } of this.trees!.slots) {
      const a = mesh.instanceMatrix.array as Float32Array;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k], tt = d.types[d.t[i]];
        const r = (tt?.radius ?? 5) * d.w[i], hh = (tt?.height ?? 15) * d.h[i];
        const yaw = rand(i * 13) * Math.PI * 2, c = Math.cos(yaw), s = Math.sin(yaw);
        const o = k * 16;
        a[o] = c * r; a[o + 1] = 0; a[o + 2] = -s * r; a[o + 3] = 0;
        a[o + 4] = 0; a[o + 5] = hh; a[o + 6] = 0; a[o + 7] = 0;
        a[o + 8] = s * r; a[o + 9] = 0; a[o + 10] = c * r; a[o + 11] = 0;
        a[o + 12] = d.x[i]; a[o + 13] = hf.meshHeight(d.x[i], d.y[i]) * e - 0.3; a[o + 14] = d.y[i]; a[o + 15] = 1;
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
    }
  }
}
