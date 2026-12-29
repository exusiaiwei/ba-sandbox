// 叠加层：标注、占领点、部署区、测距/通视线、烟幕、拆楼预览与双圈视野范围。线条按渲染网格贴地，文字是 HTML 标签。
import * as THREE from "three";
import { DEFAULT_SMOKE_R, smokePuffs } from "./scene-inputs";
export { DEFAULT_SMOKE_R, smokePuffs } from "./scene-inputs";
import { MapInk, softenStroke, type ArrowHead, type StrokeKind } from "./board/strokes.ts";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { FOREST, type HeightField, type LosResult, type RubbleFootprint, type ViewshedOptions } from "./heightfield";
import type { Cap, MapInfo } from "./maps";
import type { BuildingHit } from "./scenery";
import { coversMap, estimateRoute, routeTime } from "./route";
import { COLORS } from "./mark-colors.ts";
import type { Mark } from "./scene-contract.ts";
import { altitudeOf, observer, RING_COLORS, unitRings, type UnitCatalog, type UnitDef } from "./units";
import { teamColor, type Team } from "./replay-colors";
import { getFieldPalette } from "./appearance";
import { objectiveRim } from "./board/field-palette";
import type { EnamelFinish } from "./board/enamel";
import { unitIcon } from "./icons";
import type { PlanningObserver } from "./scene-contract";
import { BoardLayer } from "./board/layer.ts";
import { PieceMotion } from "./board/piece-motion.ts";
import { createPiece, type Piece } from "./board/renderer.ts";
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

/** 仅对空或仅对地的单位临时回退到可观察的目标，保留玩家的目标偏好。 */
export function sightPresets(u: UnitDef) {
  return VIEWSHED_PRESETS.filter(p => u.vision[p.id === "heli" || p.id === "heli_high" ? 1 : 0] > 0);
}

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
  unit?: { mark: Mark; def?: UnitDef; piece: Piece; mount(): Piece };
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
  private ink = new MapInk();
  private lastArrowMpp = -1;
  private hasPreview = false;
  /** 本地草稿变化时回调（房间里用来广播"正在画的线"） */
  onDraft: ((m: Mark | null) => void) | null = null;
  /** 选中的单位：显示射程圈、视野范围 */
  private selected: { ids: Set<string>; rings: boolean; viewshed: boolean; preset: ViewshedPreset; dragging?: boolean } | null = null;
  private materials = new Set<LineMaterial>();
  private ringLines: Line2[] = [];
  private selectionShape = "";
  private sightSurface?: { rays: number; rings: number; mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> };
  showObjectives = true;
  /** 兵模顶部高度（由 Minis 提供），单位名牌放在兵模上方 */
  unitTop: ((m: Mark) => number) | null = null;
  /** 规划视野只读取当前场景的观察点，回放观察点由录像时间轴提供。 */
  manualPieces = false;
  planFinish?: EnamelFinish;
  manualFinish?: EnamelFinish;
  get unitFinish() { return this.manualPieces ? this.manualFinish : this.planFinish; }
  planningObserver?: (id: string) => PlanningObserver;
  /** 驻楼所在建筑完整信息（用于传递精确足迹，彻底消除大型/高层建筑自身屋顶遮挡） */
  garrisonInfo: ((m: Mark) => BuildingHit | null) | null = null;
  private lastMarks: readonly Mark[] = [];
  private capOwners: (-1 | 0 | 1)[] | null = null;
  private capOwnerSig = "";
  readonly board: BoardLayer<string>;
  readonly motion = new PieceMotion(() => this.view.requestRender());

  constructor(private view: View, private labelRoot: HTMLElement, private catalog?: UnitCatalog) {
    this.board = new BoardLayer(labelRoot, () => this.placeLabels());
    view.onBeforeRender(() => {
      if (this.motion.active) this.motion.advance(performance.now());
    });
    for (const g of Object.values(this.groups)) view.overlay.add(g);
    view.onBeforeRender(() => this.syncArrows());
    view.onFrame(() => this.placeLabels());
    this.ink.resize(view.viewportWidth, view.viewportHeight);
    view.onResize((w, h) => {
      this.ink.resize(w, h);
      for (const m of this.materials) m.resolution.set(w, h);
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

  /** 即便复用同一地形和单位目录，场景的标记、交互和占领状态也互不继承。 */
  bindScene(catalog: UnitCatalog) {
    this.catalog = catalog;
    this.clearScene();
  }

  setMap(hf: HeightField | null, info: MapInfo | null = hf?.data.info ?? null) {
    this.hf = hf;
    this.info = info;
    this.clearScene();
  }

  private clearScene() {
    this.motion.clear();
    this.dragMarks.clear();
    this.capOwners = null;
    this.capOwnerSig = "";
    this.ink.dispose();
    this.lastArrowMpp = -1;
    this.rebuildObjectives();
    this.lastMarks = [];
    this.clear("marks");
    this.clearSelection();
    this.setDraft(null);
    this.clear("remote");
    this.setPreview(null);
    this.setMeasure(null);
    this.board.clear();
  }

  /** 2D/3D 切换后深度测试不同，全部重建 */
  refresh() {
    this.rebuildObjectives();
    this.setMarks(this.lastMarks);
  }

  /** 只重挂当前棋子，保持标绘、视野、拖动预览和驻楼展开状态。 */
  refreshAppearance() {
    for (const list of Object.values(this.labels)) {
      for (const { unit } of list) {
        if (!unit) continue;
        unit.piece.dispose();
        unit.piece = unit.mount();
      }
    }
    this.placeLabels();
  }

  get selectedIds() {
    return this.selected ? [...this.selected.ids] : [];
  }

  /** 射程、视野、详情卡和路线起点只使用唯一选中的单位。 */
  get selectedId(): string | null {
    return this.selected?.ids.size === 1 ? this.selected.ids.values().next().value! : null;
  }

  select(
    selection: string | readonly string[] | null,
    opts: { rings: boolean; viewshed: boolean; preset?: ViewshedPreset; dragging?: boolean } = { rings: true, viewshed: false },
  ) {
    const ids = new Set(typeof selection === "string" ? [selection] : selection);
    this.selected = ids.size ? { ...opts, ids, preset: opts.preset ?? "dual" } : null;
    for (const { unit } of this.labels.marks) {
      if (unit) unit.piece.update({ selected: ids.has(unit.mark.id) });
    }
    this.rebuildSelection();
  }

  /** 选中回放中的任意单位：直接复用沙盘精确双圈视野和射程圈渲染 */
  showReplayUnit(
    u: UnitDef,
    pos: [number, number],
    eye: number,
    inBuilding: boolean,
    colorHex: string,
    opts: {
      rings: boolean;
      viewshed: boolean;
      preset: ViewshedPreset;
      fast?: boolean;
      ignoreFootprints?: readonly RubbleFootprint[];
      extraSmokes?: ViewshedOptions["extraSmokes"];
    },
  ) {
    this.selected = null;
    if (!this.hf) return this.clearSelection();
    this.drawSelection(u, pos, colorHex, opts.rings, opts.preset, opts.fast ?? false,
      opts.viewshed ? { eye, inBuilding, footprints: opts.ignoreFootprints } : undefined, opts.extraSmokes);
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
    if (key === "selection") {
      this.ringLines.length = 0;
      this.sightSurface = undefined;
      this.selectionShape = "";
    }
    const g = this.groups[key];
    const released = new Set<THREE.BufferGeometry>();
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      // 彩线与收边共用几何体。
      if (m.geometry && !m.geometry.userData?.shared && !released.has(m.geometry)) {
        m.geometry.dispose();
        released.add(m.geometry);
      }
      const mat = m.material as THREE.Material | undefined;
      if (mat && !this.ink.owns(mat)) {
        if (mat instanceof LineMaterial) this.materials.delete(mat);
        mat.dispose();
      }
    });
    g.clear();
    if (key === "marks") this.board.beginFrame();
    for (const l of this.labels[key]) {
      l.unit?.piece.dispose();
      l.el.remove();
    }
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
    mat.resolution.set(this.view.viewportWidth, this.view.viewportHeight);
    this.materials.add(mat);
    const l = new Line2(geo, mat);
    if (dashed) l.computeLineDistances();
    l.renderOrder = 10;
    this.groups[key].add(l);
    return l;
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

  private inkHeight = (x: number, y: number) => this.hf!.meshHeight(x, y) + LIFT;

  private stroke(key: keyof Overlay["groups"], kind: StrokeKind,
    pts: [number, number][], color: string) {
    if (pts.length < 2) return;
    const path = kind === "pen" || kind === "arrow" ? softenStroke(pts) : pts;
    const head = this.ink.draw(this.groups[key], kind, this.drape(path), color,
      key === "preview", this.view.metersPerPixel(), this.inkHeight);
    if (head) this.arrows[key].push(head);
  }

  private syncArrows() {
    if (!this.hf) return;
    const mpp = this.view.metersPerPixel();
    if (this.lastArrowMpp > 0 && Math.abs(mpp - this.lastArrowMpp) / this.lastArrowMpp < 0.01) return;
    this.lastArrowMpp = mpp;
    this.ink.zoom(mpp);
    for (const list of Object.values(this.arrows)) for (const a of list) a.layout(mpp, this.inkHeight);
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

  private readonly dragMarks = new Map<string, Mark>();

  dragMark(id: string) { return this.dragMarks.get(id); }

  previewDrag(marks: Mark[]) {
    this.dragMarks.clear();
    for (const mark of marks) this.dragMarks.set(mark.id, mark);
    if (marks.length && this.selectedId) this.rebuildSelection();
    else this.view.requestRender();
  }

  private placeLabels() {
    const w = this.view.viewportWidth, h = this.view.viewportHeight;
    this.board.beginFrame();
    const roofBuckets = new Map<string, { b: BuildingHit; items: Label[] }>();
    const roofLabels = new Map<Label, "solo" | "group">();
    const counts = new Map<number, number>();
    for (const l of this.labels.marks) {
      if (l.unit) l.unit.piece.update({ lift: this.motion.lift(l.unit.mark.id) });
      if (l.unit?.def?.type !== "Infantry" || l.unit.mark.garrison === false) continue;
      const m = this.dragMark(l.unit.mark.id) ?? l.unit.mark;
      const b = this.garrisonInfo?.(m);
      if (!b?.canEnterNow) continue;
      const key = `${b.idx}:${m.color}`;
      let bucket = roofBuckets.get(key);
      if (!bucket) roofBuckets.set(key, bucket = { b, items: [] });
      bucket.items.push(l);
      counts.set(b.idx, (counts.get(b.idx) ?? 0) + 1);
    }
    for (const [key, { b, items }] of roofBuckets) {
      if (counts.get(b.idx) === 1) {
        roofLabels.set(items[0], "solo");
        roofBuckets.delete(key);
      } else for (const l of items) roofLabels.set(l, "group");
    }

    for (const list of Object.values(this.labels)) {
      for (const l of list) {
        const roof = roofLabels.get(l);
        if (roof === "group") continue;
        const drag = l.unit && list === this.labels.marks && this.dragMark(l.unit.mark.id);
        const p = this.view.project(drag ? drag.pts[0][0] : l.x, drag ? drag.pts[0][1] : l.y,
          l.lift ? l.lift() / this.view.exag : LIFT);
        const on = p.visible && p.x > -50 && p.y > -50 && p.x < w + 50 && p.y < h + 50;
        if (on && l.unit && list === this.labels.marks) {
          this.board.place({ id: l.unit.mark.id, el: l.el, piece: l.unit.piece }, p.x, p.y, { solo: roof === "solo" });
          continue;
        }
        l.el.style.display = on ? "" : "none";
        if (on && l.el.classList.contains("routeEta")) {
          // 终点贴近顶栏或右边框时，把时间牌放到另一侧。
          l.el.style.translate = (p.x > w - 225 ? "calc(-100% - 12px)" : "12px")
            + (p.y < 115 ? " 8px" : " calc(-100% - 6px)");
        }
        if (on) l.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
      }
    }

    for (const [key, { b, items }] of roofBuckets) {
      const lift = items[0].lift?.() ?? b.standH + LIFT;
      const p = this.view.project(b.x, b.y, lift / this.view.exag);
      if (!(p.visible && p.x > -90 && p.y > -90 && p.x < w + 90 && p.y < h + 90)) {
        for (const it of items) it.el.style.display = "none";
        continue;
      }
      this.board.placeRoof(key, b.idx, p.x, p.y, items.map(({ unit, el }) => {
        const { mark, def, piece } = unit!;
        return {
          id: mark.id, el, piece, selected: !!this.selected?.ids.has(mark.id),
          color: COLORS[mark.color]?.hex ?? "#f0c786", men: def?.men ?? 0,
        };
      }));
    }
    this.board.endFrame();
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
    const field = getFieldPalette();
    const side = (team: number) => teamColor(team, this.ownTeam, field.labels);
    this.info.caps.forEach((c, idx) => {
      const owner = this.capOwners?.[idx] ?? -1;
      const col = owner === -1 ? field.brass : side(owner);
      const cls = owner === 0 ? "cap c0" : owner === 1 ? "cap c1" : "cap";
      const poly = field.classic ? c.poly : objectiveRim(c.poly);
      if (owner !== -1) this.polyFill("objectives", poly, c.c, col, field.fill);
      const width = field.classic ? (owner === -1 ? 2 : 3) : 2.45;
      this.line("objectives", [...poly, poly[0]], col, width, field.classic ? .96 : 1);
      this.label("objectives", c.c[0], c.c[1], c.label[0], field.classic ? cls : cls + " medallion", col);
    });
    for (const s of this.info.spawns)
      this.label("objectives", s.p[0], s.p[1], UNIT_GLYPH[s.unit] ?? "?", field.classic ? "spawn" : "spawn enamel", side(s.team));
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

  private resolveMark(m: Mark) {
    return m.unitId === undefined ? undefined : this.catalog?.resolve(m.unitId, m.mods);
  }

  private drawMark(key: keyof Overlay["groups"], m: Mark) {
    const col = COLORS[m.color]?.hex ?? "#fff";
    const p0 = m.pts[0];
    switch (m.type) {
      case "pen":
        this.stroke(key, "pen", m.pts, col);
        break;
      case "arrow":
        this.stroke(key, m.route ? "route" : "arrow", m.pts, col);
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
          this.disc(key, p0, m.r, col, 0.125);
          this.stroke(key, "area", circlePts(p0, m.r, 128), col);
        }
        break;
      case "ring":
        if (m.r && Number.isFinite(m.r) && m.r > 0) {
          const full = coversMap(p0, m.r, this.hf!.W, this.hf!.H);
          if (!full) this.stroke(key, "ring", circlePts(p0, m.r, 192), col);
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
        const u = this.resolveMark(m);
        const preview = key === "preview";
        const name = u?.name ?? "未知单位";
        const el = this.label(key, p0[0], p0[1], "", this.manualPieces ? "unit manual" : "unit", col);
        const inBld = u?.type === "Infantry" && m.garrison !== false && this.garrisonInfo?.(m)?.canEnterNow;
        const inForest = !preview && (u?.type === "Vehicle" || u?.type === "Infantry")
          && !inBld && this.hf?.cover(p0[0], p0[1]) === FOREST;
        if (!preview) {
          el.dataset.id = m.id;
          const tip = [name];
          if (u?.men) tip.push(`${u.men} 人`);
          if (inForest) tip.push("林中隐蔽");
          el.title = tip.join(" · ");
        }
        const mount = () => {
          const piece = createPiece(el, {
            mode: this.manualPieces ? "replay" : "plan",
            icon: u ? unitIcon(u, m.color, this.manualPieces ? 18 : 22, undefined, this.unitFinish) : "?", name, enterBuilding: preview && (m.roof ?? 0) > 2,
          });
          if (preview) piece.update({ preview: true });
          if (this.selected?.ids.has(m.id)) piece.update({ selected: true });
          if (inForest) piece.update({ flank: { inForest, ifvSupplyTier: 0, flareTier: 0, ammoTier: 0 } });
          return piece;
        };
        const entry = this.labels[key].at(-1)!;
        entry.lift = preview ? () => (m.roof ?? 0) + LIFT : () => this.unitTop?.(this.dragMark(m.id) ?? m) ?? LIFT;
        entry.unit = { mark: m, def: u, piece: mount(), mount };
        break;
      }
    }
    if (m.label && m.type !== "unit") {
      const at = m.type === "arrow" ? m.pts[m.pts.length - 1] : p0;
      this.label(key, at[0], at[1], escapeHtml(m.label), `text ${m.type}`, col);
    }
  }

  setMarks(marks: readonly Mark[]) {
    this.motion.retain(marks);
    this.lastMarks = marks;
    this.clear("marks");
    if (this.hf) for (const m of marks) this.drawMark("marks", m);
    // 回放的选区由 showReplayUnit 独立维护，更新注记不应清掉它。
    if (this.selected) {
      const live = new Set(marks.filter(m => m.type === "unit").map(m => m.id));
      for (const id of this.selected.ids) if (!live.has(id)) this.selected.ids.delete(id);
      if (!this.selected.ids.size) this.selected = null;
      this.rebuildSelection();
    }
    this.view.requestRender();
  }

  // ---------- 选中单位：射程圈与真实视野 ----------

  // 拖动预览和复盘批注都从当前场景读地形，不访问冻结的规划文档。
  sceneObserver(m: Mark, u: UnitDef): PlanningObserver {
    const hf = this.hf!, c = m.pts[0];
    const stationed = u.type === "Infantry" && m.garrison !== false;
    const b = stationed ? this.garrisonInfo?.(m) : null;
    const altitude = u.type === "Helicopter" || u.type === "Plane" ? altitudeOf(u, m, hf) : undefined;
    const { eye, inBuilding } = observer(u, hf, c, stationed, altitude, b?.eye);
    return { eye, inBuilding, footprints: b?.canEnterNow ? b.footprints : undefined };
  }

  refreshManualSight() {
    if (this.manualPieces && this.selectedId && this.selected?.viewshed) this.rebuildSelection();
  }

  private rebuildSelection() {
    const sel = this.selected, id = this.selectedId;
    const preview = id && this.dragMark(id);
    const m = preview || (id && this.lastMarks.find(x => x.id === id));
    const u = m && this.resolveMark(m);
    if (!sel || !m || !u || !this.hf) {
      this.clear("selection");
      return this.view.requestRender();
    }
    const obs = !sel.viewshed ? undefined : preview || this.manualPieces
      ? this.sceneObserver(m, u) : this.planningObserver?.(m.id);
    this.drawSelection(u, m.pts[0], COLORS[m.color]?.hex ?? "#fff", sel.rings, sel.preset, sel.dragging ?? false, obs);
  }

  // 拖动与回放共用。位置、眼高和遮挡每次重算，同一组圈保留 GPU 资源和标签。
  private drawSelection(u: UnitDef, c: [number, number], color: string, showRings: boolean,
    preset: ViewshedPreset, fast: boolean, obs?: PlanningObserver, extraSmokes?: ViewshedOptions["extraSmokes"]) {
    const vs = obs && this.viewshedParams(u, preset, obs.inBuilding, fast, obs.footprints);
    if (vs && extraSmokes) vs.opts.extraSmokes = extraSmokes;
    const rings = showRings ? unitRings(u) : [];
    const shape = JSON.stringify([this.view.mode, rings, !!vs && vs.optics > 0]);
    if (this.selectionShape !== shape) {
      this.clear("selection");
      this.selectionShape = shape;
    }
    if (obs && vs && vs.optics > 0) this.viewshedMesh(c, obs.eye, vs.optics, vs.opts, color);
    rings.forEach((r, i) => {
      const pts = circlePts(c, r.r, 160);
      const a = RING_LABEL_ANGLES[i % RING_LABEL_ANGLES.length];
      const x = c[0] + Math.cos(a) * r.r, y = c[1] + Math.sin(a) * r.r;
      const line = this.ringLines[i];
      if (line) {
        this.labels.selection[i].x = x;
        this.labels.selection[i].y = y;
        this.updateRing(line, this.drape(pts));
      } else {
        const col = RING_COLORS[r.kind];
        this.ringLines.push(this.line("selection", pts, col, r.kind === "vision" ? 1.8 : 2.2, 0.95,
          r.kind === "vision" || r.kind === "air")!);
        this.label("selection", x, y, formatDist(r.r) + "<small>" + escapeHtml(r.label) + "</small>", "ringlbl", col);
      }
    });
    this.view.requestRender();
  }

  // Line2 的端点与虚线里程是成对的实例属性。更新贴地高度后同步里程和裁剪范围。
  private updateRing(line: Line2, pts: number[]) {
    const geo = line.geometry;
    const { instanceStart: start, instanceEnd: end, instanceDistanceStart: d0, instanceDistanceEnd: d1 } = geo.attributes;
    if (start.count !== pts.length / 3 - 1) {
      geo.dispose();
      line.geometry = new LineGeometry().setPositions(pts);
      if (line.material.dashed) line.computeLineDistances();
    } else {
      let distance = 0;
      for (let i = 0, j = 0; i < start.count; i++, j += 3) {
        start.setXYZ(i, pts[j], pts[j+1], pts[j+2]);
        end.setXYZ(i, pts[j+3], pts[j+4], pts[j+5]);
        if (d0) {
          d0.setX(i, distance);
          distance = Math.fround(distance + Math.hypot(end.getX(i) - start.getX(i),
            end.getY(i) - start.getY(i), end.getZ(i) - start.getZ(i)));
          d1.setX(i, distance);
        }
      }
      start.needsUpdate = end.needsUpdate = true;
      if (d0) d0.needsUpdate = d1.needsUpdate = true;
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
    }
    const mpp = this.view.metersPerPixel();
    line.material.dashSize = mpp * 10;
    line.material.gapSize = mpp * 7;
  }

  private viewshedParams(
    u: UnitDef,
    preset: ViewshedPreset,
    inBuilding: boolean,
    dragging: boolean,
    ignoreFootprints?: readonly RubbleFootprint[],
  ): { optics: number; opts: ViewshedOptions } {
    const rays = dragging ? 96 : 360;
    const base: ViewshedOptions = ignoreFootprints?.length
      ? { rays, inBuilding, ignoreFootprints }
      : { rays, inBuilding };
    const available = sightPresets(u);
    if (!available.some(p => p.id === preset)) preset = available[0]?.id ?? preset;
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
    const geo = this.sightGeometry(rays, rings);
    const pos = geo.attributes.position.array, col = geo.attributes.color.array;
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
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.boundingSphere = null;
  }

  private sightGeometry(rays: number, rings: number) {
    const prior = this.sightSurface;
    if (prior && prior.rays === rays && prior.rings === rings) return prior.mesh.geometry;
    const count = rays * (rings + 1);
    const Index = count >= 65535 ? Uint32Array : Uint16Array;
    const idx = new Index(rays * rings * 6);
    let offset = 0;
    for (let i = 0; i < rays; i++) {
      const i2 = (i + 1) % rays;
      for (let k = 0; k < rings; k++) {
        const a = i * (rings + 1) + k, b = i2 * (rings + 1) + k;
        idx[offset++] = a; idx[offset++] = b; idx[offset++] = a + 1;
        idx[offset++] = b; idx[offset++] = b + 1; idx[offset++] = a + 1;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    if (prior) {
      prior.mesh.geometry.dispose();
      prior.mesh.geometry = geo;
      this.sightSurface = { rays, rings, mesh: prior.mesh };
    } else {
      const mat = new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, depthTest: this.view.mode === "3d",
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 4;
      this.groups.selection.add(mesh);
      this.sightSurface = { rays, rings, mesh };
    }
    return geo;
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
          const canopy = this.hf.rules.forestHeight;
          const canopyWarn = target.intactEye >= canopy && target.ruinEye < canopy ? ` <span class="warn">跌破${canopy}m树冠</span>` : "";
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
