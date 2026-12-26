// 叠加层：标注、占领点、部署区、测距/通视线、烟幕、拆楼预览与双圈视野范围。线条按渲染网格贴地，文字是 HTML 标签。
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { FOREST, type HeightField, type LosResult, type RubbleFootprint, type SmokePuff, type ViewshedOptions } from "./heightfield";
import { faOptics, faWeaponRange, type FreedomArrowRules } from "./replay-mechanics";
import type { Cap, MapInfo } from "./maps";
import type { BuildingHit } from "./scenery";
import { coversMap, estimateRoute, routeTime } from "./route";
import { COLORS, type Mark } from "./store";
import { observer, resolveUnit, RING_COLORS, unitDef, unitRings, type UnitDef } from "./units";
import { teamColor, type Team } from "./replay-colors";
import { unitIcon } from "./icons";
import { altitudeOf } from "./minis";
import { buildPlateInnerHtml, ensurePlateDefs, layoutRoofSquads, MAN_ICON_SVG, renderFlankIconsHtml } from "./plate-hud";
import "./plate-hud.css";
import { smokeRingTexture } from "./smoke-tex";
import {
  dioramaSmokeGeometry,
  dioramaSupplyBeaconGeometry,
  dioramaSupplyGeometry,
  makeDioramaSmokeMaterial,
  makeDioramaSupplyMaterial,
} from "./diorama-fx";
import { orderIconSvg } from "./game-icons";
import type { View } from "./view";

/** 3D 下线条离地高度（米），避免和地面抢深度 */
const LIFT = 3;
// 避开正上方单位名牌，按右上/右下/左上/左下错开，同半径双圈也互不遮挡
const RING_LABEL_ANGLES = [-0.52, 0.52, -2.58, 2.58, -1.05, 1.05];
const UNIT_GLYPH: Record<string, string> = { ground: "地", helicopter: "直", aircraft: "空" };

/** 默认单团烟幕半径（引擎 m，界面直径 180 m） */
export const DEFAULT_SMOKE_R = 45;
/** 默认补给点半径（引擎 m，对应游戏 database.json ResupplyRadius = 50 m，界面 100 m） */
export const DEFAULT_SUPPLY_R = 50;

export type ViewshedPreset = "dual" | "veh_open" | "inf_open" | "inf_cover" | "recon_cover" | "firing" | "heli" | "heli_high";

export const VIEWSHED_PRESETS: { id: ViewshedPreset; label: string; desc: string }[] = [
  { id: "dual", label: "双圈（载具 / 隐蔽3）", desc: "外圈=隐蔽1开阔载具，内圈(偏绿)=隐蔽3侦察/狙击（同游戏 ALT 视野工具）" },
  { id: "veh_open", label: "开阔载具（隐蔽 1）", desc: "探测开阔地装甲/载具（隐蔽 1，无掩体）" },
  { id: "inf_open", label: "开阔步兵（隐蔽 1.75）", desc: "探测开阔地移动步兵（隐蔽 1.75）" },
  { id: "inf_cover", label: "林/楼步兵（×3.5）", desc: "探测树林或楼内步兵（隐蔽 1.75 × 掩体 2）" },
  { id: "recon_cover", label: "林/楼侦察（×6）", desc: "探测树林或楼内狙击/侦察（隐蔽 3 × 掩体 2）" },
  { id: "firing", label: "开火暴露（×1.5 上限）", desc: "目标开火暴露（反隐蔽倍率上限 ×1.5）" },
  { id: "heli", label: "直升机 · 降高", desc: "按低空视野观察降高直升机。空地离地 8 m，飞到林区或楼顶上方会抬升。按 3 m 机身中心估算，视线穿林会衰减" },
  { id: "heli_high", label: "直升机 · 升高", desc: "升高直升机离地 40 m，仍使用低空视野。按 3 m 机身中心估算，视线越过树冠的部分不计林厚" },
];

/** FA 初次发现参考目标。林地与建筑分别使用对应的掩体倍率。 */
export const FA_VIEWSHED_PRESETS = VIEWSHED_PRESETS.map(p => {
  switch (p.id) {
    case "dual": return { ...p, label: "双圈（载具 / 步兵）", desc: "外圈为开阔载具，内圈为隐蔽 2 的步兵" };
    case "inf_open": return { ...p, label: "开阔步兵（隐蔽 2）", desc: "初次发现，AntiVisible 为 0.5" };
    case "inf_cover": return { ...p, label: "林中步兵（隐蔽 6）", desc: "步兵隐蔽 2，林中 ×3" };
    case "recon_cover": return { ...p, label: "楼内侦察（隐蔽 10.5）", desc: "侦察隐蔽 3，楼内 ×3.5" };
    default: return p;
  }
});

export interface DemolishPreview {
  x: number;
  y: number;
  intactH: number;
  ruinH: number;
  intactEye: number;
  ruinEye: number;
  intactCap: number;
  ruinCap: number;
  dur: number;
  name: string;
  enterable: boolean;
  ruinEnterable: boolean;
  gameDestructible: boolean;
  destroyed: boolean;
  footprints: RubbleFootprint[];
}

interface Label {
  el: HTMLElement;
  x: number;
  y: number;
  /** 离地高度（米，不含垂直夸张）；默认 LIFT */
  lift?: () => number;
  /** 规划单位标牌元信息（用于驻楼多队归组排版） */
  unitMark?: Mark;
  unitDef?: UnitDef;
  nameLen?: number;
}

interface ArrowHead {
  geo: THREE.BufferGeometry;
  tip: [number, number];
  ux: number;
  uy: number;
  len: number;
}

/**
 * 游戏界面显示的距离约为数据/地图坐标（引擎单位）的 2 倍，例如 Derivatsiya 低空射程数据 950，界面显示 1900 m。
 * 沙盘内部一律用引擎单位计算，只在显示距离时乘这个系数，这样数字和游戏里看到的一致。
 */
export const UI_SCALE = 2;

/** 引擎单位的距离 → 界面显示文字 */
export function formatDist(m: number): string {
  const v = m * UI_SCALE;
  return v >= 1000 ? `${(v / 1000).toFixed(2)} km` : `${Math.round(v)} m`;
}

export function pathLength(pts: [number, number][]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

export function circlePts(c: [number, number], r: number, n = 96): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

/** 把烟幕标注（单点或拖拽烟墙线段）展开成若干重叠烟团 */
export function smokePuffs(pts: [number, number][], r = DEFAULT_SMOKE_R): SmokePuff[] {
  if (!pts.length) return [];
  if (pts.length === 1) return [{ x: pts[0][0], y: pts[0][1], r }];
  const out: SmokePuff[] = [];
  const step = Math.max(r * 0.85, 10);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(len / step));
    const start = i === 1 ? 0 : 1;
    for (let k = start; k <= n; k++) {
      const t = k / n;
      out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, r });
    }
  }
  return out;
}

function footprintOutline(f: RubbleFootprint): [number, number][] {
  if (f.shape === "cyl" || f.shape === "sphere") {
    const out: [number, number][] = [];
    const n = 28;
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const lx = Math.cos(a) * (f.hx + 1.5), lz = Math.sin(a) * (f.hz + 1.5);
      out.push([f.wx + f.c * lx + f.s * lz, f.wz - f.s * lx + f.c * lz]);
    }
    return out;
  }
  const hx = f.hx + 1.5, hz = f.hz + 1.5;
  const corners: [number, number][] = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz], [-hx, -hz]];
  return corners.map(([lx, lz]) => [f.wx + f.c * lx + f.s * lz, f.wz - f.s * lx + f.c * lz]);
}

export class Overlay {
  private hf: HeightField | null = null;
  private info: MapInfo | null = null;
  private groups = {
    objectives: new THREE.Group(), marks: new THREE.Group(), draft: new THREE.Group(), preview: new THREE.Group(),
    measure: new THREE.Group(), selection: new THREE.Group(), remote: new THREE.Group(),
  };
  private labels: Record<keyof Overlay["groups"], Label[]> = {
    objectives: [], marks: [], draft: [], preview: [], measure: [], selection: [], remote: [],
  };
  private arrows: Record<keyof Overlay["groups"], ArrowHead[]> = {
    objectives: [], marks: [], draft: [], preview: [], measure: [], selection: [], remote: [],
  };
  private lastArrowMpp = -1;
  private hasPreview = false;
  /** 本地草稿变化时回调（房间里用来广播"正在画的线"） */
  onDraft: ((m: Mark | null) => void) | null = null;
  /** 选中的单位：显示射程圈、视野范围 */
  private selected: { id: string; rings: boolean; viewshed: boolean; preset: ViewshedPreset; dragging?: boolean } | null = null;
  private materials = new Set<LineMaterial>();
  showObjectives = true;
  /** 兵模顶部高度（由 Minis 提供），单位名牌放在兵模上方 */
  unitTop: ((m: Mark) => number) | null = null;
  /** 驻楼真实观察点高度（ShootPosition / 碰撞盒中点；建筑彻底塌毁或未驻楼返回 0） */
  garrisonEye: ((m: Mark) => number) | null = null;
  /** 驻楼所在建筑完整信息（用于传递精确足迹，彻底消除大型/高层建筑自身屋顶遮挡） */
  garrisonInfo: ((m: Mark) => BuildingHit | null) | null = null;
  private lastMarks: Mark[] = [];
  private capOwners: (-1 | 0 | 1)[] | null = null;
  private capOwnerSig = "";
  private roofNodes = new Map<string, { el: HTMLElement; pill: HTMLElement; isStack: boolean; sig: string }>();
  private pinnedRoofs = new Set<string>();
  private hoveredRoof: string | null = null;
  private roofCloseTimer: number | undefined;

  constructor(private view: View, private labelRoot: HTMLElement) {
    ensurePlateDefs();
    for (const g of Object.values(this.groups)) view.overlay.add(g);
    view.onBeforeRender(() => this.syncArrows());
    view.onFrame(() => this.placeLabels());
    view.onResize((w, h) => {
      for (const m of this.materials) m.resolution.set(w, h);
    });
    // 规划沙盘驻楼 ≥3 队叠牌点击固定/收起与悬停展开（全委托，不干扰单位拖拽）
    this.labelRoot.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button.roof-pill");
      if (!btn) return;
      const key = btn.closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey;
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.pinnedRoofs.has(key)) this.pinnedRoofs.delete(key);
      else this.pinnedRoofs.add(key);
      this.placeLabels();
    });
    this.labelRoot.addEventListener("pointerover", (e) => {
      const key = (e.target as HTMLElement).closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey ?? null;
      if (!key) return;
      if (this.roofCloseTimer !== undefined) {
        clearTimeout(this.roofCloseTimer);
        this.roofCloseTimer = undefined;
      }
      if (this.hoveredRoof !== key) {
        this.hoveredRoof = key;
        this.placeLabels();
      }
    });
    this.labelRoot.addEventListener("pointerout", (e) => {
      if (!this.hoveredRoof) return;
      const key = this.hoveredRoof;
      const nextKey = (e.relatedTarget as HTMLElement | null)?.closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey ?? null;
      if (nextKey === key) return;
      if (this.roofCloseTimer !== undefined) clearTimeout(this.roofCloseTimer);
      this.roofCloseTimer = window.setTimeout(() => {
        this.roofCloseTimer = undefined;
        if (this.hoveredRoof === key) {
          this.hoveredRoof = null;
          this.placeLabels();
        }
      }, 220);
    });
  }

  get caps(): Cap[] {
    return this.info?.caps ?? [];
  }

  private ownTeam: Team = 0;

  setOwnTeam(team: Team) {
    if (team === this.ownTeam) return;
    this.ownTeam = team;
    this.rebuildObjectives();
  }

  /** -1 中立、0 Alpha、1 Bravo */
  setCapOwners(owners: readonly (-1 | 0 | 1)[] | null) {
    const sig = owners ? owners.join(",") : "";
    if (sig === this.capOwnerSig) return;
    this.capOwnerSig = sig;
    this.capOwners = owners ? [...owners] : null;
    this.rebuildObjectives();
  }

  setMap(hf: HeightField, info: MapInfo) {
    this.hf = hf;
    this.info = info;
    this.capOwners = null;
    this.capOwnerSig = "";
    this.lastArrowMpp = -1;
    this.rebuildObjectives();
    this.setMarks([]);
    this.setDraft(null);
    this.setPreview(null);
    this.setMeasure(null);
    this.selected = null;
    this.clear("selection");
    for (const r of this.roofNodes.values()) r.el.remove();
    this.roofNodes.clear();
    this.pinnedRoofs.clear();
    this.hoveredRoof = null;
    if (this.roofCloseTimer !== undefined) {
      clearTimeout(this.roofCloseTimer);
      this.roofCloseTimer = undefined;
    }
  }

  /** 2D/3D 切换后深度测试不同，全部重建 */
  refresh() {
    this.rebuildObjectives();
    this.setMarks(this.lastMarks);
  }

  get selectedId() {
    return this.selected?.id ?? null;
  }

  select(
    id: string | null,
    opts: { rings: boolean; viewshed: boolean; preset?: ViewshedPreset; dragging?: boolean } = { rings: true, viewshed: false },
  ) {
    this.selected = id ? { id, rings: opts.rings, viewshed: opts.viewshed, preset: opts.preset ?? "dual", dragging: opts.dragging } : null;
    this.rebuildSelection();
  }

  /** 选中回放中的任意单位：直接复用沙盘精确双圈视野和射程圈渲染 */
  showReplayUnit(
    u: NonNullable<ReturnType<typeof unitDef>>,
    pos: [number, number],
    eye: number,
    inBuilding: boolean,
    colorHex: string,
    opts: {
      rings: boolean;
      viewshed: boolean;
      preset: ViewshedPreset;
      fast?: boolean;
      fa?: FreedomArrowRules;
      radar?: FreedomArrowRules["radar"][number];
      ignoreFootprints?: readonly RubbleFootprint[];
    },
  ) {
    this.selected = null;
    this.clear("selection");
    const hf = this.hf;
    if (!hf) return this.view.requestRender();
    const { fa, radar } = opts;
    const heli = opts.preset === "heli" || opts.preset === "heli_high";
    if (opts.viewshed) {
      const vs = this.viewshedParams(u, opts.preset, inBuilding, opts.fast ?? false, opts.ignoreFootprints);
      if (fa) {
        const profile = fa.detection;
        vs.opts.mechanics = profile;
        if (heli) vs.optics = faOptics(fa, u, radar).heli;
        else vs.opts.maxDistanceCap = profile.groundOpticsCaps[u.vision[0]];
        switch (opts.preset) {
          case "dual": vs.opts.innerMul = 2; break;
          case "inf_open": vs.opts.outerMul = 2; break;
          case "inf_cover": vs.opts.outerMul = 2 * profile.forestCover; break;
          case "recon_cover": vs.opts.outerMul = 3 * profile.buildingCover; break;
        }
      }
      if (vs.optics > 0) this.viewshedMesh(pos, eye, vs.optics, vs.opts, colorHex);
    }
    if (opts.rings) {
      const rings = unitRings(u, fa && {
        groundVision: Math.min(u.vision[0], fa.detection.groundOpticsCaps[u.vision[0]] ?? Infinity),
        airRange: w => {
          const range = faWeaponRange(fa, w, radar);
          return heli ? range.heli : Math.max(range.low, range.high);
        },
      });
      rings.forEach((r, i) => {
        const col = RING_COLORS[r.kind];
        this.line("selection", circlePts(pos, r.r, 160), col, r.kind === "vision" ? 1.8 : 2.2, 0.95, r.kind === "vision" || r.kind === "air");
        const a = RING_LABEL_ANGLES[i % RING_LABEL_ANGLES.length];
        this.label("selection", pos[0] + Math.cos(a) * r.r, pos[1] + Math.sin(a) * r.r,
          `${formatDist(r.r)}<small>${escapeHtml(r.label)}</small>`, "ringlbl", col);
      });
    }
    this.view.requestRender();
  }

  clearSelection() {
    this.selected = null;
    this.clear("selection");
    this.view.requestRender();
  }

  setObjectivesVisible(on: boolean) {
    this.showObjectives = on;
    this.rebuildObjectives();
  }

  // ---------- 基础图元 ----------

  private clear(key: keyof Overlay["groups"]) {
    const g = this.groups[key];
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && !m.geometry.userData?.shared) m.geometry.dispose();
      const mat = m.material as THREE.Material | undefined;
      if (mat) {
        if (mat instanceof LineMaterial) this.materials.delete(mat);
        mat.dispose();
      }
    });
    g.clear();
    for (const l of this.labels[key]) l.el.remove();
    this.labels[key] = [];
    this.arrows[key] = [];
  }

  private drape(pts: [number, number][]): number[] {
    const hf = this.hf!;
    const step = hf.meshStep / 2;
    const out: number[] = [];
    const push = (x: number, y: number) => out.push(x, hf.meshHeight(x, y) + LIFT, y);
    for (let i = 0; i < pts.length; i++) {
      if (i === 0) {
        push(pts[0][0], pts[0][1]);
        continue;
      }
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
      for (let k = 1; k <= n; k++) push(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n);
    }
    return out;
  }

  private line(key: keyof Overlay["groups"], pts: [number, number][], color: string, width: number, opacity = 1, dashed = false) {
    if (pts.length < 2) return;
    const geo = new LineGeometry();
    geo.setPositions(this.drape(pts));
    const mat = new LineMaterial({
      color: new THREE.Color(color).getHex(),
      linewidth: width,
      transparent: opacity < 1,
      opacity,
      dashed,
      dashSize: this.view.metersPerPixel() * 10,
      gapSize: this.view.metersPerPixel() * 7,
      depthTest: this.view.mode === "3d",
    });
    mat.resolution.set(this.view.canvas.clientWidth, this.view.canvas.clientHeight);
    this.materials.add(mat);
    const l = new Line2(geo, mat);
    if (dashed) l.computeLineDistances();
    l.renderOrder = 10;
    this.groups[key].add(l);
  }

  /** 贴地圆盘填充 */
  private disc(key: keyof Overlay["groups"], c: [number, number], r: number, color: string, opacity: number, liftMul = 0.6) {
    const hf = this.hf!;
    const rings = Math.max(3, Math.min(32, Math.ceil(r / (hf.meshStep * 2)))), segs = 48;
    const pos: number[] = [c[0], hf.meshHeight(c[0], c[1]) + LIFT * liftMul, c[1]];
    for (let i = 1; i <= rings; i++)
      for (let j = 0; j < segs; j++) {
        const a = (j / segs) * Math.PI * 2, rr = (r * i) / rings;
        const x = c[0] + Math.cos(a) * rr, y = c[1] + Math.sin(a) * rr;
        pos.push(x, hf.meshHeight(x, y) + LIFT * liftMul, y);
      }
    const idx: number[] = [];
    for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j);
    for (let i = 1; i < rings; i++)
      for (let j = 0; j < segs; j++) {
        const a = 1 + (i - 1) * segs + j, b = 1 + (i - 1) * segs + ((j + 1) % segs);
        const cc = a + segs, d = b + segs;
        idx.push(a, b, cc, b, d, cc);
      }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, depthTest: this.view.mode === "3d",
    });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 5;
    this.groups[key].add(m);
  }

  /** 箭头头部：贴地三角形。屏幕尺寸随缩放保持约 18 px（不随路径长度无限膨胀），并按上限封顶 */
  private arrowHead(key: keyof Overlay["groups"], pts: [number, number][], color: string) {
    const len = pathLength(pts);
    if (len < 1e-3) return;
    const tip = pts[pts.length - 1];
    const lookback = Math.min(Math.max(len * 0.08, 12), 80, len * 0.5);
    let back = pts[0], acc = 0;
    for (let i = pts.length - 1; i > 0; i--) {
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (acc + d >= lookback && d > 0) {
        const t = (lookback - acc) / d;
        back = [pts[i][0] + (pts[i - 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i - 1][1] - pts[i][1]) * t];
        break;
      }
      acc += d;
    }
    const dx = tip[0] - back[0], dy = tip[1] - back[1], dl = Math.hypot(dx, dy) || 1;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
    const entry: ArrowHead = { geo, tip: [tip[0], tip[1]], ux: dx / dl, uy: dy / dl, len };
    this.layoutArrow(entry, this.view.metersPerPixel());
    this.arrows[key].push(entry);
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, depthTest: this.view.mode === "3d" });
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.renderOrder = 11;
    this.groups[key].add(m);
  }

  private layoutArrow(a: ArrowHead, mpp: number) {
    const hf = this.hf!;
    const head = Math.min(Math.max(18 * mpp, 6), a.len * 0.45, 220);
    const w = head * 0.48;
    const [tx, ty] = a.tip;
    const bx = tx - a.ux * head, by = ty - a.uy * head;
    const p1x = bx - a.uy * w, p1y = by + a.ux * w;
    const p2x = bx + a.uy * w, p2y = by - a.ux * w;
    const pos = a.geo.getAttribute("position") as THREE.BufferAttribute;
    pos.setXYZ(0, tx, hf.meshHeight(tx, ty) + LIFT * 1.2, ty);
    pos.setXYZ(1, p1x, hf.meshHeight(p1x, p1y) + LIFT * 1.2, p1y);
    pos.setXYZ(2, p2x, hf.meshHeight(p2x, p2y) + LIFT * 1.2, p2y);
    pos.needsUpdate = true;
    a.geo.computeBoundingSphere();
  }

  /** 缩放变化时同步更新箭头头部尺寸，保持和 4 px 箭身视觉比例一致 */
  private syncArrows() {
    if (!this.hf) return;
    const mpp = this.view.metersPerPixel();
    if (this.lastArrowMpp > 0 && Math.abs(mpp - this.lastArrowMpp) / this.lastArrowMpp < 0.01) return;
    this.lastArrowMpp = mpp;
    for (const list of Object.values(this.arrows)) for (const a of list) this.layoutArrow(a, mpp);
  }

  private label(key: keyof Overlay["groups"], x: number, y: number, html: string, cls: string, color?: string) {
    const el = document.createElement("div");
    el.className = `lbl ${cls}`;
    el.innerHTML = html;
    if (color) el.style.setProperty("--c", color);
    this.labelRoot.appendChild(el);
    this.labels[key].push({ el, x, y });
    return el;
  }

  private placeLabels() {
    const w = this.view.canvas.clientWidth, h = this.view.canvas.clientHeight;
    const roofBuckets = new Map<string, { b: BuildingHit; color: Mark["color"]; items: Label[] }>();
    const roofLabels = new Set<Label>();

    for (const l of this.labels.marks) {
      const m = l.unitMark;
      const u = l.unitDef;
      if (!m || !u || u.type !== "Infantry" || m.garrison === false) continue;
      const b = this.garrisonInfo?.(m);
      if (!b?.canEnterNow) continue;
      const key = `${b.idx}:${m.color}`;
      let bucket = roofBuckets.get(key);
      if (!bucket) {
        bucket = { b, color: m.color, items: [] };
        roofBuckets.set(key, bucket);
      }
      bucket.items.push(l);
    }

    const multiColorByBld = new Map<number, string[]>();
    for (const [key, bucket] of roofBuckets) {
      if (bucket.items.length < 2) {
        roofBuckets.delete(key);
        continue;
      }
      for (const l of bucket.items) roofLabels.add(l);
      const list = multiColorByBld.get(bucket.b.idx) ?? [];
      list.push(key);
      multiColorByBld.set(bucket.b.idx, list);
    }

    for (const list of Object.values(this.labels)) {
      for (const l of list) {
        if (roofLabels.has(l)) continue;
        const p = this.view.project(l.x, l.y, l.lift ? l.lift() / this.view.exag : LIFT);
        const on = p.visible && p.x > -50 && p.y > -50 && p.x < w + 50 && p.y < h + 50;
        l.el.style.display = on ? "" : "none";
        if (on && l.el.classList.contains("routeEta")) {
          // 终点贴近顶栏或右边框时，把时间牌放到另一侧。
          l.el.style.translate = (p.x > w - 225 ? "calc(-100% - 12px)" : "12px")
            + (p.y < 115 ? " 8px" : " calc(-100% - 6px)");
        }
        if (on) {
          l.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
          if (l.unitMark) {
            l.el.classList.remove("roof-member", "roof-lead", "roof-stacked");
            delete l.el.dataset.roofKey;
            l.el.style.removeProperty("--stack-idx");
          }
        }
      }
    }

    const visibleRoofs = new Set<string>();
    for (const [key, bucket] of roofBuckets) {
      const { b, color, items } = bucket;
      let leadIdx = 0;
      let anySel = false;
      let totalMen = 0;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.unitMark?.id === this.selected?.id) {
          leadIdx = i;
          anySel = true;
        }
        if (it.unitDef?.men) totalMen += it.unitDef.men;
      }
      const leadLift = items[leadIdx].lift ? items[leadIdx].lift!() : (b.standH + LIFT);
      const p = this.view.project(b.x, b.y, leadLift / this.view.exag);
      const on = p.visible && p.x > -90 && p.y > -90 && p.x < w + 90 && p.y < h + 90;
      if (!on) {
        for (const it of items) it.el.style.display = "none";
        continue;
      }
      const sibKeys = multiColorByBld.get(b.idx) ?? [key];
      const tierLift = Math.max(0, sibKeys.indexOf(key)) * 54;
      const rx = p.x;
      const ry = p.y - tierLift;
      const isStack = items.length >= 3;
      const expanded = !isStack || this.pinnedRoofs.has(key) || this.hoveredRoof === key;
      let roofSpan = 84;

      if (!isStack || expanded) {
        const widths = items.map((it) => Math.max(58, Math.min(96, (it.nameLen ?? 6) * 6.5 + 12)));
        const layout = layoutRoofSquads(widths, leadIdx, 6, 54);
        roofSpan = layout.span;
        for (const slot of layout.slots) {
          const it = items[slot.idx];
          it.el.style.display = "";
          it.el.style.transform = `translate(${(rx + slot.x).toFixed(1)}px, ${(ry - 26 - slot.rise).toFixed(1)}px)`;
          it.el.classList.add("roof-member");
          it.el.classList.toggle("roof-lead", slot.idx === leadIdx);
          it.el.classList.remove("roof-stacked");
          it.el.style.removeProperty("--stack-idx");
          if (isStack) it.el.dataset.roofKey = key;
          else delete it.el.dataset.roofKey;
        }
      } else {
        const lead = items[leadIdx];
        lead.el.style.display = "";
        lead.el.style.transform = `translate(${rx.toFixed(1)}px, ${(ry - 26).toFixed(1)}px)`;
        lead.el.classList.add("roof-member", "roof-lead");
        lead.el.classList.remove("roof-stacked");
        lead.el.dataset.roofKey = key;
        lead.el.style.removeProperty("--stack-idx");

        let stackSlot = 0;
        for (let i = 0; i < items.length; i++) {
          if (i === leadIdx) continue;
          stackSlot++;
          const it = items[i];
          if (stackSlot > 2) {
            it.el.style.display = "none";
            continue;
          }
          it.el.style.display = "";
          it.el.style.transform = `translate(${(rx + stackSlot * 6).toFixed(1)}px, ${(ry - 26 - stackSlot * 3.5).toFixed(1)}px)`;
          it.el.classList.add("roof-member", "roof-stacked");
          it.el.classList.remove("roof-lead");
          delete it.el.dataset.roofKey;
          it.el.style.setProperty("--stack-idx", String(stackSlot));
        }
      }

      visibleRoofs.add(key);
      let rNode = this.roofNodes.get(key);
      if (!rNode) {
        const el = document.createElement("div");
        el.className = "rroof";
        const pill = document.createElement(isStack ? "button" : "span");
        if (isStack) (pill as HTMLButtonElement).type = "button";
        pill.className = "roof-pill";
        el.appendChild(pill);
        this.labelRoot.appendChild(el);
        rNode = { el, pill, isStack, sig: "" };
        this.roofNodes.set(key, rNode);
      } else if (rNode.isStack !== isStack) {
        const pill = document.createElement(isStack ? "button" : "span");
        if (isStack) (pill as HTMLButtonElement).type = "button";
        pill.className = "roof-pill";
        rNode.pill.replaceWith(pill);
        rNode.pill = pill;
        rNode.isStack = isStack;
        rNode.sig = "";
      }
      rNode.el.style.display = "";
      rNode.el.style.setProperty("--c", COLORS[color]?.hex ?? "#f0c786");
      rNode.el.style.setProperty("--roof-span", `${Math.round(roofSpan)}px`);
      rNode.el.style.transform = `translate(${rx.toFixed(1)}px, ${ry.toFixed(1)}px)`;
      if (isStack) rNode.el.dataset.roofKey = key;
      else delete rNode.el.dataset.roofKey;
      rNode.el.classList.toggle("sel", anySel);
      rNode.el.classList.toggle("expanded", isStack && expanded);
      const sig = `${isStack ? 1 : 0}|${items.length}|${totalMen}`;
      if (sig !== rNode.sig) {
        rNode.sig = sig;
        if (isStack) {
          rNode.pill.innerHTML = totalMen > 0
            ? `<b>×${items.length}</b><i></i><span>${MAN_ICON_SVG}${totalMen}</span>`
            : `<b>×${items.length}</b>`;
          rNode.pill.title = totalMen > 0
            ? `同楼 ${items.length} 队 · 总兵力 ${totalMen} 人 · 悬停展开，点击固定/收起`
            : `同楼 ${items.length} 队 · 悬停展开，点击固定/收起`;
        } else {
          rNode.pill.innerHTML = totalMen > 0
            ? `<span>${MAN_ICON_SVG}${totalMen}</span>`
            : `<b>×${items.length}</b>`;
          rNode.pill.title = totalMen > 0
            ? `同楼 ${items.length} 队 · 总兵力 ${totalMen} 人`
            : `同楼 ${items.length} 队`;
        }
      }
    }

    for (const [key, rNode] of this.roofNodes) {
      if (!visibleRoofs.has(key)) {
        rNode.el.remove();
        this.roofNodes.delete(key);
        if (this.hoveredRoof === key) this.hoveredRoof = null;
      }
    }
  }

  // ---------- 内容 ----------

  /** 贴地多边形填充（用于占领点归属染色，沿中心辐射分层以紧贴地形起伏） */
  private polyFill(key: keyof Overlay["groups"], poly: [number, number][], center: [number, number], color: string, opacity: number) {
    const hf = this.hf!;
    if (poly.length < 3) return;
    const step = hf.meshStep * 2.5;
    const rim: [number, number][] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        rim.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    const segs = rim.length;
    const rings = 3;
    const lift = LIFT * 0.45;
    const pos: number[] = [center[0], hf.meshHeight(center[0], center[1]) + lift, center[1]];
    for (let i = 1; i <= rings; i++) {
      const t = i / rings;
      for (let j = 0; j < segs; j++) {
        const x = center[0] + (rim[j][0] - center[0]) * t;
        const y = center[1] + (rim[j][1] - center[1]) * t;
        pos.push(x, hf.meshHeight(x, y) + lift, y);
      }
    }
    const idx: number[] = [];
    for (let j = 0; j < segs; j++) idx.push(0, 1 + ((j + 1) % segs), 1 + j);
    for (let i = 1; i < rings; i++) {
      for (let j = 0; j < segs; j++) {
        const a = 1 + (i - 1) * segs + j;
        const b = 1 + (i - 1) * segs + ((j + 1) % segs);
        const cc = a + segs;
        const d = b + segs;
        idx.push(a, b, cc, b, d, cc);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, depthTest: this.view.mode === "3d",
    });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 3;
    this.groups[key].add(m);
  }

  private rebuildObjectives() {
    this.clear("objectives");
    if (!this.info || !this.hf || !this.showObjectives) return this.view.requestRender();
    this.info.caps.forEach((c, idx) => {
      const owner = this.capOwners?.[idx] ?? -1;
      const col = owner === -1 ? "#ffe08a" : teamColor(owner, this.ownTeam);
      const cls = owner === 0 ? "cap c0" : owner === 1 ? "cap c1" : "cap";
      if (owner !== -1) this.polyFill("objectives", c.poly, c.c, col, 0.24);
      const ring = [...c.poly, c.poly[0]];
      this.line("objectives", ring, col, owner === -1 ? 2 : 3, 0.96);
      this.label("objectives", c.c[0], c.c[1], c.label[0], cls);
    });
    for (const s of this.info.spawns)
      this.label("objectives", s.p[0], s.p[1], UNIT_GLYPH[s.unit] ?? "?", "spawn", teamColor(s.team, this.ownTeam));
    this.view.requestRender();
  }

  /** 低模立体棉絮烟幕（与低模树同源平直着色 + 地面精确 LOS 虚线边界环） */
  private smokePuffMesh(key: keyof Overlay["groups"], c: [number, number], r: number, opacity: number) {
    const hf = this.hf!;
    const is3d = this.view.mode === "3d";
    const ex = Math.max(0.2, this.view.exag);
    const brief = document.body.classList.contains("brief");
    // 注意：this.groups[key] 挂在 view.overlay 下，后者自带 scale.y = exag，因此此处直接用未乘 exag 的地面高度，
    // 并将模型自身 Y 轴高度除以 exag，避免拉大地形垂直夸张时烟团被拉成长柱。
    const y = hf.meshHeight(c[0], c[1]);
    // 烟幕按游戏真实 LOS 高度（20 m+）高耸堆叠，至少与树冠齐高或略高，避免扁平贴地感
    const h = is3d ? Math.max(22, Math.min(34, r * 0.62)) / ex : 1.5 / ex;
    const rot = ((c[0] * 0.037 + c[1] * 0.071) % (Math.PI * 2));

    const cloudMat = makeDioramaSmokeMaterial(
      is3d ? Math.min(0.88, opacity * 1.98) : Math.min(0.54, opacity * 1.2),
      is3d,
      brief ? 0x9ab0c4 : 0xffffff,
    );
    const cloud = new THREE.Mesh(dioramaSmokeGeometry(), cloudMat);
    cloud.position.set(c[0], y + (is3d ? 0.35 / ex : LIFT * 0.6), c[1]);
    cloud.rotation.y = rot;
    cloud.scale.set(r * 1.02, h, r * 1.02);
    cloud.renderOrder = 6;
    this.groups[key].add(cloud);

    const ringGeo = new THREE.PlaneGeometry(r * 2, r * 2);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      map: smokeRingTexture(),
      color: brief ? 0xa9bfd4 : 0xffffff,
      transparent: true,
      opacity: Math.min(0.88, opacity * 2.0),
      depthWrite: false,
      side: THREE.DoubleSide,
      depthTest: is3d,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(c[0], y + LIFT * 0.65, c[1]);
    ring.renderOrder = 7;
    this.groups[key].add(ring);
  }

  /** 低模立体微缩军用补给垛（木托盘 + 弹药箱 + 油桶 + 阵营底环） */
  private supplyPileMesh(key: keyof Overlay["groups"], c: [number, number], col: string, preview: boolean) {
    const hf = this.hf!;
    const ex = Math.max(0.2, this.view.exag);
    const y = hf.meshHeight(c[0], c[1]);
    const yaw = ((c[0] * 0.023 + c[1] * 0.041) % (Math.PI * 2));
    const scale = 1.25;

    const pileMat = makeDioramaSupplyMaterial(preview ? 0.62 : 1);
    const pile = new THREE.Mesh(dioramaSupplyGeometry(), pileMat);
    pile.position.set(c[0], y + 0.15 / ex, c[1]);
    pile.rotation.y = yaw;
    pile.scale.set(scale, scale / ex, scale);
    pile.castShadow = !preview;
    pile.receiveShadow = true;
    pile.renderOrder = 5;
    this.groups[key].add(pile);

    const beaconMat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: preview ? 0.5 : 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const beacon = new THREE.Mesh(dioramaSupplyBeaconGeometry(), beaconMat);
    beacon.position.set(c[0], y + 0.55 / ex, c[1]);
    beacon.scale.set(scale, 1, scale);
    beacon.renderOrder = 5;
    this.groups[key].add(beacon);
  }

  private drawMark(key: keyof Overlay["groups"], m: Mark) {
    const col = COLORS[m.color]?.hex ?? "#fff";
    const p0 = m.pts[0];
    switch (m.type) {
      case "pen":
        this.line(key, m.pts, col, 3);
        break;
      case "arrow":
        this.line(key, m.pts, col, m.route ? 3 : 4, key === "preview" ? 0.65 : 1, key === "preview");
        if (m.pts.length >= 2) this.arrowHead(key, m.pts, col);
        if (m.route) {
          const plan = m.route;
          const result = estimateRoute(m.pts, plan);
          if (!result) break;
          this.label(key, ...p0, "", "waypoint start", col);
          result.stops.forEach(({ end }, i) => {
            const last = i === result.stops.length - 1;
            const warn = plan.legs[i].check;
            const pos = m.pts[end];
            if (!last || key === "draft") {
              this.label(key, ...pos, String(i + 1), "waypoint", warn ? "#ffc278" : col);
            }
            if (last) {
              const name = typeof plan.vehicle === "string" ? escapeHtml(plan.vehicle) : plan.speed.join("/") + " km/h";
              const mode = plan.mode === "fast" ? "快速移动 · " : plan.mode === "move" ? "移动 · " : "";
              this.label(key, ...pos, `<small>${mode}${name}${result.check ? " · 请检查通行" : ""}</small>${formatDist(result.road + result.off)} · 约 ${routeTime(result.seconds)}`, "routeEta", col);
            }
          });
        }
        break;
      case "area":
        if (m.r) {
          this.disc(key, p0, m.r, col, 0.18);
          this.line(key, circlePts(p0, m.r), col, 2.5);
        }
        break;
      case "ring":
        if (m.r && Number.isFinite(m.r) && m.r > 0) {
          const full = coversMap(p0, m.r, this.hf!.W, this.hf!.H);
          if (!full) this.line(key, circlePts(p0, m.r, 192), col, 2, key === "preview" ? 0.55 : 0.9, true);
          const range = (m.r * UI_SCALE) % 10 === 0 ? formatDist(m.r) : (m.r * UI_SCALE) + " m";
          this.label(key, ...p0, "", "ringCenter", col);
          this.label(key, p0[0], p0[1] - (p0[1] >= m.r ? m.r : 0), range + (full ? " · 覆盖全图" : ""), "ring", col);
        }
        break;
      case "smoke": {
        const puffs = smokePuffs(m.pts, m.r ?? DEFAULT_SMOKE_R);
        const op = key === "preview" || key === "draft" ? 0.3 : 0.44;
        for (const pf of puffs) {
          this.smokePuffMesh(key, [pf.x, pf.y], pf.r, op);
        }
        const mid = puffs[Math.floor(puffs.length / 2)];
        if (mid) {
          const len = m.pts.length >= 2 ? pathLength(m.pts) : 0;
          const txt = len > 15 ? `烟墙 · ${formatDist(len + (m.r ?? DEFAULT_SMOKE_R) * 2)}` : "烟幕";
          this.label(key, mid.x, mid.y, m.label ? `${txt} · ${escapeHtml(m.label)}` : txt, "smoke");
        }
        return; // 已处理 label
      }
      case "supply": {
        const r = m.r ?? DEFAULT_SUPPLY_R;
        const preview = key === "preview" || key === "draft";
        const op = preview ? 0.06 : 0.08;
        this.disc(key, p0, r, col, op, 0.4);
        this.line(key, circlePts(p0, r, 48), col, 1.6, preview ? 0.5 : 0.78, true);
        this.supplyPileMesh(key, p0, col, preview);
        const ico = orderIconSvg("supply", 12).replace(`class="gi `, `class="ico gi `);
        const txt = m.label ? escapeHtml(m.label) : "补给点";
        this.label(key, p0[0], p0[1], `${ico}<span>${txt}</span>`, key === "preview" ? "supply preview" : "supply", col);
        return; // 已处理 label
      }
      case "rubble":
        // 建筑本身已在 Scenery 中坍塌成焦黑废墟，不额外堆砌大量文字以免遮挡城区
        return;
      case "mark":
        this.label(key, p0[0], p0[1], "", key === "preview" ? "pin preview" : "pin", col);
        break;
      case "unit": {
        const base = unitDef(m.unitId);
        const u = base ? resolveUnit(base, m.mods) : undefined;
        const sel = this.selected?.id === m.id ? " sel" : "";
        const prev = key === "preview" ? " preview" : "";
        const name = u?.name ?? "未知单位";
        const roofTag = key === "preview" && (m.roof ?? 0) > 2 ? `<small class="roof">进楼</small>` : "";
        const html = buildPlateInnerHtml(u ? unitIcon(u, m.color) : "?", `${escapeHtml(name)}${roofTag}`);
        const el = this.label(key, p0[0], p0[1], html, `unit${sel}${prev}`, col);
        if (key !== "preview") {
          el.dataset.id = m.id;
          const inBld = Boolean(u?.type === "Infantry" && m.garrison !== false && this.garrisonInfo?.(m)?.canEnterNow);
          const inForest = Boolean(
            u && (u.type === "Vehicle" || u.type === "Infantry") && !inBld && this.hf?.cover(p0[0], p0[1]) === FOREST,
          );
          if (inForest) {
            const flankL = el.querySelector<HTMLElement>(".mc-flank-l");
            if (flankL) flankL.innerHTML = renderFlankIconsHtml(true, 0, 0, 0).left;
          }
          const tip = [name];
          if (u?.men) tip.push(`${u.men} 人`);
          if (inForest) tip.push("林中隐蔽");
          el.title = tip.join(" · ");
        }
        const list = this.labels[key];
        const entry = list[list.length - 1];
        entry.lift = key === "preview"
          ? () => (m.roof ?? 0) + LIFT
          : () => (this.unitTop ? this.unitTop(m) : LIFT);
        if (key === "marks") {
          entry.unitMark = m;
          entry.unitDef = u;
          entry.nameLen = name.length;
        }
        break;
      }
    }
    if (m.label && m.type !== "unit") {
      const at = m.type === "arrow" ? m.pts[m.pts.length - 1] : p0;
      this.label(key, at[0], at[1], escapeHtml(m.label), `text ${m.type}`, col);
    }
  }

  setMarks(marks: Mark[]) {
    this.lastMarks = marks;
    this.clear("marks");
    if (this.hf) for (const m of marks) this.drawMark("marks", m);
    if (this.selected && !marks.some((m) => m.id === this.selected!.id)) this.selected = null;
    this.rebuildSelection();
    this.view.requestRender();
  }

  // ---------- 选中单位：射程圈与真实视野 ----------

  private rebuildSelection() {
    this.clear("selection");
    const sel = this.selected, hf = this.hf;
    const m = sel && this.lastMarks.find((x) => x.id === sel.id);
    const base = m && unitDef(m.unitId);
    const u = base ? resolveUnit(base, m!.mods) : undefined;
    if (!sel || !m || !u || !hf) return this.view.requestRender();
    const c = m.pts[0];
    if (sel.viewshed) {
      const air = altitudeOf(u, m, hf);
      const bld = u.type === "Infantry" ? (this.garrisonInfo?.(m) ?? null) : null;
      const gEye = bld
        ? (bld.canEnterNow ? bld.eye : 0)
        : (this.garrisonEye ? this.garrisonEye(m) : m.roof);
      const obs = observer(u, hf, c, m.garrison ?? true, air > 0 ? air : undefined, gEye);
      const ignoreFootprints = obs?.inBuilding && bld?.canEnterNow ? bld.footprints : undefined;
      const vs = this.viewshedParams(u, sel.preset, obs?.inBuilding ?? false, sel.dragging ?? false, ignoreFootprints);
      if (obs && vs.optics > 0) {
        this.viewshedMesh(c, obs.eye, vs.optics, vs.opts, COLORS[m.color]?.hex ?? "#fff");
      }
    }
    if (sel.rings) {
      const rings = unitRings(u);
      rings.forEach((r, i) => {
        const col = RING_COLORS[r.kind];
        this.line("selection", circlePts(c, r.r, 160), col, r.kind === "vision" ? 1.8 : 2.2, 0.95, r.kind === "vision" || r.kind === "air");
        const a = RING_LABEL_ANGLES[i % RING_LABEL_ANGLES.length];
        this.label("selection", c[0] + Math.cos(a) * r.r, c[1] + Math.sin(a) * r.r,
          `${formatDist(r.r)}<small>${escapeHtml(r.label)}</small>`, "ringlbl", col);
      });
    }
    this.view.requestRender();
  }

  private viewshedParams(
    u: NonNullable<ReturnType<typeof unitDef>>,
    preset: ViewshedPreset,
    inBuilding: boolean,
    dragging: boolean,
    ignoreFootprints?: readonly RubbleFootprint[],
  ): { optics: number; opts: ViewshedOptions } {
    const rays = dragging ? 180 : 360;
    const base: ViewshedOptions = ignoreFootprints?.length
      ? { rays, inBuilding, ignoreFootprints }
      : { rays, inBuilding };
    switch (preset) {
      case "dual":
        return { optics: u.vision[0], opts: { ...base, targetH: 2, outerMul: 1, innerMul: 3 } };
      case "veh_open":
        return { optics: u.vision[0], opts: { ...base, targetH: 2, outerMul: 1 } };
      case "inf_open":
        return { optics: u.vision[0], opts: { ...base, targetH: 2, outerMul: 1.75 } };
      case "inf_cover":
        return { optics: u.vision[0], opts: { ...base, targetH: 2, outerMul: 3.5 } };
      case "recon_cover":
        return { optics: u.vision[0], opts: { ...base, targetH: 2, outerMul: 6.0 } };
      case "firing":
        return { optics: u.vision[0], opts: { ...base, targetH: 2, outerMul: 1 / 1.5 } };
      case "heli":
      case "heli_high":
        return { optics: u.vision[1], opts: { ...base, helicopter: preset === "heli" ? "low" : "high", outerMul: 1 } };
    }
  }

  /** 视野范围：极坐标贴地网格，支持单圈与双圈（外圈隐蔽 1 / 内圈隐蔽 3）着色 */
  private viewshedMesh(c: [number, number], eye: number, optics: number, opts: ViewshedOptions, color: string) {
    const hf = this.hf!;
    const rays = opts.rays ?? 360;
    const { rings, ringStep, vis } = hf.viewshed(c, eye, optics, opts);
    const dual = (opts.innerMul ?? 0) > 0;
    const pos = new Float32Array(rays * (rings + 1) * 3), col = new Float32Array(rays * (rings + 1) * 4);
    const cOuter = new THREE.Color(color);
    const cInner = cOuter.clone().lerp(new THREE.Color("#4ade80"), 0.5);
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
      for (let k = 0; k <= rings; k++) {
        const j = i * (rings + 1) + k, d = k * ringStep;
        const x = c[0] + dx * d, y = c[1] + dy * d;
        pos[j * 3] = x; pos[j * 3 + 1] = hf.meshHeight(x, y) + LIFT * 0.5; pos[j * 3 + 2] = y;
        const v = vis[j];
        if (v === 2) {
          col[j * 4] = cInner.r; col[j * 4 + 1] = cInner.g; col[j * 4 + 2] = cInner.b; col[j * 4 + 3] = 0.44;
        } else if (v === 1) {
          col[j * 4] = cOuter.r; col[j * 4 + 1] = cOuter.g; col[j * 4 + 2] = cOuter.b; col[j * 4 + 3] = dual ? 0.22 : 0.34;
        } else {
          col[j * 4] = cOuter.r; col[j * 4 + 1] = cOuter.g; col[j * 4 + 2] = cOuter.b; col[j * 4 + 3] = 0;
        }
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < rays; i++) {
      const i2 = (i + 1) % rays;
      for (let k = 0; k < rings; k++) {
        const a = i * (rings + 1) + k, b = i2 * (rings + 1) + k;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
    geo.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, depthTest: this.view.mode === "3d",
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 4;
    this.groups.selection.add(mesh);
  }

  /** 队友的光标（带名字）和正在画的线 */
  setRemote(peers: { name: string; color: string; cursor: [number, number] | null; draft: Mark | null }[]) {
    this.clear("remote");
    if (!this.hf) return;
    for (const p of peers) {
      if (p.draft) this.drawMark("remote", p.draft);
      if (p.cursor) {
        const svg = `<svg width="16" height="16" viewBox="0 0 16 16"><path d="M1 1 L1 13 L4.5 9.5 L7 15 L9 14 L6.6 8.6 L11.5 8.6 Z" fill="${p.color}" stroke="#111" stroke-width="1"/></svg>`;
        this.label("remote", p.cursor[0], p.cursor[1], `${svg}<span>${escapeHtml(p.name)}</span>`, "rcur", p.color);
      }
    }
    this.view.requestRender();
  }

  setDraft(m: Mark | null) {
    this.onDraft?.(m);
    this.clear("draft");
    if (m && this.hf) this.drawMark("draft", m);
    this.view.requestRender();
  }

  /** 本地悬停预览（如放置单位/射程圈/标记/烟幕前的提示），不广播到房间 */
  setPreview(m: Mark | null) {
    if (!m && !this.hasPreview) return;
    this.hasPreview = !!m;
    this.clear("preview");
    if (m && this.hf) this.drawMark("preview", m);
    this.view.requestRender();
  }

  /** 拆楼工具悬停高亮当前建筑轮廓，并显示游戏真实的倒塌高度、观察点跌落与容量变化 */
  setDemolishPreview(target: DemolishPreview | null) {
    if (!target && !this.hasPreview) return;
    this.hasPreview = !!target;
    this.clear("preview");
    if (target && this.hf) {
      const col = target.destroyed ? "#22c55e" : "#ef4444";
      for (const f of target.footprints) this.line("preview", footprintOutline(f), col, 3, 0.95);
      const lines: string[] = [];
      if (target.destroyed) {
        if (target.ruinEnterable) {
          lines.push(`<span class="ok">点击复原</span> · 残骸高 ${target.ruinH.toFixed(1)} m`);
          lines.push(`残骸观察 ${target.ruinEye.toFixed(1)} m（原 ${target.intactEye.toFixed(1)} m）· 容量 ${target.ruinCap}`);
        } else {
          lines.push(`<span class="ok">点击复原</span> · 废墟（原高 ${target.intactH.toFixed(1)} m）`);
        }
      } else if (target.gameDestructible) {
        const durTxt = target.dur > 0 ? ` · 耐久 ${target.dur}` : "";
        lines.push(`<span class="bad">点击摧毁</span>${durTxt}`);
        if (target.ruinEnterable) {
          const canopyWarn = target.intactEye >= 15 && target.ruinEye < 15 ? ` <span class="warn">跌破15m树冠</span>` : "";
          lines.push(`高度 ${target.intactH.toFixed(1)}→${target.ruinH.toFixed(1)} m · 眼高 ${target.intactEye.toFixed(1)}→${target.ruinEye.toFixed(1)} m${canopyWarn}`);
          lines.push(`塌后仍可驻守 · 容量 ${target.intactCap}→${target.ruinCap}`);
        } else {
          lines.push(`塌为不可进人废墟 · 眼高 ${target.intactEye.toFixed(1)}→1.6 m`);
        }
      } else {
        const tag = target.enterable ? "（游戏内无残骸）" : "（不可进人，游戏内不可拆）";
        lines.push(`<span class="bad">点击模拟清除</span>${tag} · 高 ${target.intactH.toFixed(1)} m`);
      }
      this.label("preview", target.x, target.y, lines.join("<br>"), "measure");
    }
    this.view.requestRender();
  }

  measureFlight?: (distance: number | null, heightDelta: number, ground?: (x: number, y: number) => number) => string;

  setMeasure(seg: { a: [number, number]; b: [number, number]; los: LosResult } | null) {
    this.clear("measure");
    if (!seg || !this.hf) {
      this.measureFlight?.(null, 0);
      return this.view.requestRender();
    }
    const { a, b, los } = seg;
    const hf = this.hf;
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (los.visible) {
      const lineCol = los.shootableWhenSpotted ? "#7dffb0" : "#facc15";
      this.line("measure", [a, b], lineCol, 3);
    } else if (los.blockedAt !== null && dist > 1e-3) {
      const t = Math.min(1, Math.max(0, los.blockedAt / dist));
      const k: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      this.line("measure", [a, k], "#7dffb0", 3);
      this.line("measure", [k, b], "#ff6b6b", 3, 1, true);
    } else {
      this.line("measure", [a, b], "#ff6b6b", 3, 1, true);
    }

    const dh = hf.ground(b[0], b[1]) - hf.ground(a[0], a[1]);
    const lines: string[] = [`${formatDist(dist)} · 高差 ${dh >= 0 ? "+" : ""}${dh.toFixed(1)} m`];
    if (!los.physicalVisible) {
      lines.push(`<span class="bad">${los.blockedBy}遮挡 @ ${formatDist(los.blockedAt!)}</span>`);
    } else if (los.blockedBy === "烟幕") {
      lines.push(`<span class="bad">烟幕遮挡 @ ${formatDist(los.blockedAt!)}</span> · 穿烟 ${formatDist(los.smokeMeters)}`);
      lines.push(`<span class="bad">不可隔烟直瞄</span>`);
    } else if (los.forestMeters > 0.5) {
      const cls = los.shootableWhenSpotted ? "ok" : "warn";
      lines.push(`<span class="${cls}">物理通视 · 穿林 ${formatDist(los.forestMeters)}</span>`);
      // 门槛按界面米向上取整，避免公里显示舍入后给出偏低的最低视野。
      lines.push(`穿林衰减 ${formatDist(los.forestExtraCost)} · 看穿需视野 ≥ ${Math.ceil(los.requiredOptics * UI_SCALE)} m`);
      if (los.smokeMeters > 0.5) lines.push(`<span class="warn">穿过烟幕，不能借视野射击</span>`);
      else lines.push(los.shootableWhenSpotted
        ? `<span class="ok">队友点亮可隔林射击（≤ 90 m 林线）</span>`
        : `<span class="warn">林厚超过 90 m，需自行发现目标才能射击</span>`);
    } else {
      lines.push(`<span class="ok">完全通视</span>`);
    }
    // 以测距线为巡航弹的局部坐标轴，转弯后仍沿实际航线采样地形。
    const ux = dist ? (b[0] - a[0]) / dist : 0, uy = dist ? (b[1] - a[1]) / dist : 0;
    const flight = this.measureFlight?.(dist, dh, (x, y) =>
      hf.ground(a[0] + x * ux - y * uy, a[1] + x * uy + y * ux));
    if (flight) lines.push(`<span class="warn">${escapeHtml(flight)}</span>`);
    this.label("measure", b[0], b[1], lines.join("<br>"), "measure");
    this.view.requestRender();
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
