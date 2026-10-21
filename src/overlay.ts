// 叠加层：标注、占领点、部署区、测距线。线条按渲染网格贴地，文字是 HTML 标签。
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { HeightField, LosResult } from "./heightfield";
import type { MapInfo } from "./maps";
import { COLORS, type Mark } from "./store";
import { airEnvelope, isAirDefense, observer, RING_COLORS, unitDef, unitRings } from "./units";
import { unitIcon } from "./icons";
import { altitudeOf, ALTITUDE } from "./minis";

/** 防空警戒区两层目标的高度（米，与兵模显示的飞行高度一致）和颜色 */
export const AIR_LAYERS = {
  low: { alt: ALTITUDE.heli.low, color: "#4fd6ff", name: "低空" },
  high: { alt: ALTITUDE.plane.high, color: "#b38cff", name: "高空" },
} as const;
import type { View } from "./view";

/** 3D 下线条离地高度（米），避免和地面抢深度 */
const LIFT = 3;
const TEAM_COLORS = ["#4f9cff", "#ff5a5a"];
const UNIT_GLYPH: Record<string, string> = { ground: "地", helicopter: "直", aircraft: "空" };

interface Label {
  el: HTMLElement;
  x: number;
  y: number;
  /** 离地高度（米，不含垂直夸张）；默认 LIFT */
  lift?: () => number;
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

export class Overlay {
  private hf: HeightField | null = null;
  private info: MapInfo | null = null;
  private groups = {
    objectives: new THREE.Group(), marks: new THREE.Group(), draft: new THREE.Group(), measure: new THREE.Group(), selection: new THREE.Group(),
    aa: new THREE.Group(), remote: new THREE.Group(),
  };
  private labels: Record<keyof Overlay["groups"], Label[]> = { objectives: [], marks: [], draft: [], measure: [], selection: [], aa: [], remote: [] };
  /** 本地草稿变化时回调（房间里用来广播"正在画的线"） */
  onDraft: ((m: Mark | null) => void) | null = null;
  /** 视线扫描结果缓存（位置、半径、高度不变就不重算） */
  private vsCache = new Map<string, ReturnType<HeightField["viewshed"]>>();
  /** 每个防空单位两层的覆盖比例（0–1，按面积），单位卡片显示 */
  readonly aaStats = new Map<string, { low: number; high: number }>();
  /** 选中的单位：显示射程圈、视野范围 */
  private selected: { id: string; rings: boolean; viewshed: boolean; garrison?: boolean } | null = null;
  private materials = new Set<LineMaterial>();
  showObjectives = true;
  /** 兵模顶部高度（由 Minis 提供），单位名牌放在兵模上方 */
  unitTop: ((m: Mark) => number) | null = null;
  private lastMarks: Mark[] = [];

  constructor(private view: View, private labelRoot: HTMLElement) {
    for (const g of Object.values(this.groups)) view.overlay.add(g);
    view.onFrame(() => this.placeLabels());
    view.onResize((w, h) => {
      for (const m of this.materials) m.resolution.set(w, h);
    });
  }

  setMap(hf: HeightField, info: MapInfo) {
    this.hf = hf;
    this.info = info;
    this.rebuildObjectives();
    this.setMarks([]);
    this.setDraft(null);
    this.setMeasure(null);
    this.selected = null;
    this.clear("selection");
  }

  /** 2D/3D 切换后深度测试不同，全部重建 */
  refresh() {
    this.rebuildObjectives();
    this.setMarks(this.lastMarks);
  }

  get selectedId() {
    return this.selected?.id ?? null;
  }

  select(id: string | null, opts: { rings: boolean; viewshed: boolean; garrison?: boolean } = { rings: true, viewshed: false }) {
    this.selected = id ? { id, ...opts } : null;
    this.rebuildSelection();
    this.rebuildAA();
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
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | undefined;
      if (mat) {
        if (mat instanceof LineMaterial) this.materials.delete(mat);
        mat.dispose();
      }
    });
    g.clear();
    for (const l of this.labels[key]) l.el.remove();
    this.labels[key] = [];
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
  private disc(key: keyof Overlay["groups"], c: [number, number], r: number, color: string, opacity: number) {
    const hf = this.hf!;
    const rings = Math.max(4, Math.min(40, Math.ceil(r / (hf.meshStep * 2)))), segs = 72;
    const pos: number[] = [c[0], hf.meshHeight(c[0], c[1]) + LIFT * 0.6, c[1]];
    for (let i = 1; i <= rings; i++)
      for (let j = 0; j < segs; j++) {
        const a = (j / segs) * Math.PI * 2, rr = (r * i) / rings;
        const x = c[0] + Math.cos(a) * rr, y = c[1] + Math.sin(a) * rr;
        pos.push(x, hf.meshHeight(x, y) + LIFT * 0.6, y);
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

  /** 箭头头部：贴地三角形 */
  private arrowHead(key: keyof Overlay["groups"], pts: [number, number][], color: string) {
    const hf = this.hf!;
    const len = pathLength(pts);
    const head = Math.min(Math.max(len * 0.12, 18 * this.view.metersPerPixel()), len * 0.5);
    const tip = pts[pts.length - 1];
    // 沿路径往回找 head 距离处作为方向基准
    let back = pts[0], acc = 0;
    for (let i = pts.length - 1; i > 0; i--) {
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (acc + d >= head) {
        const t = (head - acc) / d;
        back = [pts[i][0] + (pts[i - 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i - 1][1] - pts[i][1]) * t];
        break;
      }
      acc += d;
    }
    const dx = tip[0] - back[0], dy = tip[1] - back[1], dl = Math.hypot(dx, dy) || 1;
    const ux = dx / dl, uy = dy / dl, w = head * 0.55;
    const base: [number, number] = [tip[0] - ux * head, tip[1] - uy * head];
    const tri: [number, number][] = [tip, [base[0] - uy * w, base[1] + ux * w], [base[0] + uy * w, base[1] - ux * w]];
    const pos = tri.flatMap(([x, y]) => [x, hf.meshHeight(x, y) + LIFT * 1.2, y]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, depthTest: this.view.mode === "3d" });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 11;
    this.groups[key].add(m);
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
    for (const list of Object.values(this.labels))
      for (const l of list) {
        const p = this.view.project(l.x, l.y, l.lift ? l.lift() / this.view.exag : LIFT);
        const on = p.visible && p.x > -50 && p.y > -50 && p.x < w + 50 && p.y < h + 50;
        l.el.style.display = on ? "" : "none";
        if (on) l.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
      }
  }

  // ---------- 内容 ----------

  private rebuildObjectives() {
    this.clear("objectives");
    if (!this.info || !this.hf || !this.showObjectives) return this.view.requestRender();
    for (const c of this.info.caps) {
      const ring = [...c.poly, c.poly[0]];
      this.line("objectives", ring, "#ffe08a", 2, 0.95);
      this.label("objectives", c.c[0], c.c[1], c.label[0], "cap");
    }
    for (const s of this.info.spawns)
      this.label("objectives", s.p[0], s.p[1], UNIT_GLYPH[s.unit] ?? "?", "spawn", TEAM_COLORS[s.team] ?? "#ccc");
    this.view.requestRender();
  }

  private drawMark(key: keyof Overlay["groups"], m: Mark) {
    const col = COLORS[m.color]?.hex ?? "#fff";
    const p0 = m.pts[0];
    switch (m.type) {
      case "pen":
        this.line(key, m.pts, col, 3);
        break;
      case "arrow":
        this.line(key, m.pts, col, 4);
        if (m.pts.length >= 2) this.arrowHead(key, m.pts, col);
        break;
      case "area":
        if (m.r) {
          this.disc(key, p0, m.r, col, 0.18);
          this.line(key, circlePts(p0, m.r), col, 2.5);
        }
        break;
      case "ring":
        if (m.r) {
          this.line(key, circlePts(p0, m.r, 128), col, 2, 0.9, true);
          this.label(key, p0[0], p0[1] - m.r, formatDist(m.r), "ring", col);
        }
        break;
      case "mark":
        this.label(key, p0[0], p0[1], "", "pin", col);
        break;
      case "unit": {
        const u = unitDef(m.unitId);
        const sel = this.selected?.id === m.id ? " sel" : "";
        const el = this.label(key, p0[0], p0[1], `<span class="ms">${u ? unitIcon(u, m.color) : "?"}</span><span class="nm">${escapeHtml(u?.name ?? "未知单位")}</span>`, `unit${sel}`, col);
        el.dataset.id = m.id;
        const list = this.labels[key];
        list[list.length - 1].lift = () => (this.unitTop ? this.unitTop(m) : LIFT);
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
    this.rebuildAA();
    this.view.requestRender();
  }

  // ---------- 选中单位：射程圈与视野 ----------

  private rebuildSelection() {
    this.clear("selection");
    const sel = this.selected, hf = this.hf;
    const m = sel && this.lastMarks.find((x) => x.id === sel.id);
    const u = m && unitDef(m.unitId);
    if (!sel || !m || !u || !hf) return this.view.requestRender();
    const c = m.pts[0];
    if (sel.viewshed) {
      const air = altitudeOf(u, m);
      const obs = observer(u, hf, c, m.garrison ?? true, air > 0 ? air : undefined, m.roof);
      if (obs && u.vision[0] > 0) this.viewshedMesh(c, obs.eye, u.vision[0], COLORS[m.color]?.hex ?? "#fff");
    }
    if (sel.rings) {
      // 有防空包线的单位，对空射程由警戒区画（含雷达倍率），这里只画对地和视野
      const rings = unitRings(u).filter((r) => r.kind !== "air" || !airEnvelope(u, false));
      rings.forEach((r, i) => {
        const col = RING_COLORS[r.kind];
        this.line("selection", circlePts(c, r.r, 160), col, r.kind === "vision" ? 1.8 : 2.2, 0.95, r.kind === "vision" || r.kind === "air");
        // 标签沿圈错开角度，避免叠在一起
        const a = -Math.PI / 2 + (i - (rings.length - 1) / 2) * 0.22;
        this.label("selection", c[0] + Math.cos(a) * r.r, c[1] + Math.sin(a) * r.r,
          `${formatDist(r.r)}<small>${escapeHtml(r.label)}</small>`, "ringlbl", col);
      });
    }
    this.view.requestRender();
  }

  /** 视野范围：极坐标贴地网格，顶点透明度 = 是否可见 */
  /** 视线扫描（带缓存） */
  private scan(c: [number, number], eye: number, R: number, targetH: number, rays = 360) {
    const key = `${c[0].toFixed(1)},${c[1].toFixed(1)},${eye.toFixed(1)},${R.toFixed(0)},${targetH},${rays}`;
    let r = this.vsCache.get(key);
    if (!r) {
      r = this.hf!.viewshed(c, eye, R, rays, targetH);
      if (this.vsCache.size > 64) this.vsCache.clear();
      this.vsCache.set(key, r);
    }
    return r;
  }

  private viewshedMesh(c: [number, number], eye: number, R: number, color: string, targetH = 2, alpha = 0.32, group: keyof Overlay["groups"] = "selection") {
    const hf = this.hf!;
    const rays = this.dragging && this.dragging === this.selected?.id ? 90 : 360;
    const { rings, ringStep, vis } = this.scan(c, eye, R, targetH, rays);
    const pos = new Float32Array(rays * (rings + 1) * 3), col = new Float32Array(rays * (rings + 1) * 4);
    const cc = new THREE.Color(color);
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
      for (let k = 0; k <= rings; k++) {
        const j = i * (rings + 1) + k, d = k * ringStep;
        const x = c[0] + dx * d, y = c[1] + dy * d;
        pos[j * 3] = x; pos[j * 3 + 1] = hf.meshHeight(x, y) + LIFT * 0.5; pos[j * 3 + 2] = y;
        col[j * 4] = cc.r; col[j * 4 + 1] = cc.g; col[j * 4 + 2] = cc.b; col[j * 4 + 3] = vis[j] ? alpha : 0;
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
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 4));
    geo.setIndex(idx);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, depthTest: this.view.mode === "3d",
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 4;
    this.groups[group].add(mesh);
  }

  // ---------- 防空警戒区（圆锥模型） ----------

  /**
   * 对空计算参数：两层目标的离地高度（米），全局生效。
   * 林地不遮挡对空视线：林子里的重型防空在游戏里照样能对高空开火（按林地遮挡算覆盖会是 0%），
   * 社区资料里树林只影响被发现的距离（减半）。地形和建筑照算（直升机贴地飞可以躲在地形后面）。
   */
  air = { low: AIR_LAYERS.low.alt as number, high: AIR_LAYERS.high.alt as number };

  setAir(p: Partial<Overlay["air"]>) {
    Object.assign(this.air, p);
    this.rebuildAA();
  }

  private shadowCache = new Map<string, ReturnType<HeightField["airShadow"]>>();
  /** 正在拖动的单位：它的视野和警戒区用粗网格估算 */
  private dragging: string | null = null;

  setDragging(id: string | null) {
    if (id === this.dragging) return;
    this.dragging = id;
    if (!id) {
      this.rebuildSelection();
      this.rebuildAA();
    }
  }

  private shadow(c: [number, number], eye: number, R: number, rays = 360, step?: number) {
    const key = `${c[0].toFixed(1)},${c[1].toFixed(1)},${eye.toFixed(1)},${R.toFixed(0)},${rays},${step ?? 0}`;
    let r = this.shadowCache.get(key);
    if (!r) {
      r = this.hf!.airShadow(c, eye, R, rays, step);
      if (this.shadowCache.size > 64) this.shadowCache.clear();
      this.shadowCache.set(key, r);
    }
    return r;
  }

  /**
   * 常显警戒区的单位 + 选中的单位：按"最低可见高度"给地面着色（青 = 贴地也看得见 → 紫 = 要飞到高空才看得见），
   * 并统计两层目标高度下的覆盖比例。
   */
  private rebuildAA() {
    this.clear("aa");
    this.aaStats.clear();
    const hf = this.hf;
    if (!hf) return;
    const lowC = new THREE.Color(AIR_LAYERS.low.color), highC = new THREE.Color(AIR_LAYERS.high.color);
    for (const m of this.lastMarks) {
      if (m.type !== "unit") continue;
      const u = unitDef(m.unitId);
      if (!u) continue;
      const show = (m.aaZone ?? isAirDefense(u)) || this.selected?.id === m.id;
      const env = show ? airEnvelope(u, m.radar ?? true) : null;
      if (!env) continue;
      const c = m.pts[0];
      const obs = observer(u, hf, c, m.garrison ?? true, undefined, m.roof);
      const eye = (obs?.eye ?? 2) + (u.type === "Infantry" ? 0 : 1.5); // 车载雷达/光学比车顶高一点
      const lowR = env.low.weapon, highR = env.high.weapon, R = Math.max(lowR, highR);
      // 拖动中的单位用粗网格估算（约 1/16 计算量），松手后按全精度重算
      const coarse = this.dragging === m.id;
      const rays = coarse ? 90 : 360;
      const { rings, ringStep, need } = this.shadow(c, eye, R, rays, coarse ? R / 75 : undefined);
      const n = rays * (rings + 1);
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 4);
      let lowVis = 0, lowAll = 0, highVis = 0, highAll = 0;
      const tmp = new THREE.Color();
      for (let i = 0; i < rays; i++) {
        const a = (i / rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
        for (let k = 0; k <= rings; k++) {
          const j = i * (rings + 1) + k, d = k * ringStep;
          const x = c[0] + dx * d, y = c[1] + dy * d, g = hf.meshHeight(x, y);
          const inMap = hf.inside(x, y), h = need[j];
          pos[j * 3] = x; pos[j * 3 + 1] = g + LIFT * 0.5; pos[j * 3 + 2] = y;
          const okLow = d <= lowR && h <= this.air.low, okHigh = d <= highR && h <= this.air.high;
          if (inMap && k > 0) {
            if (d <= lowR) { lowAll += k; if (okLow) lowVis += k; }
            if (d <= highR) { highAll += k; if (okHigh) highVis += k; }
          }
          tmp.copy(lowC).lerp(highC, Math.min(1, h / Math.max(this.air.high, 1)));
          tmp.toArray(col, j * 4);
          col[j * 4 + 3] = inMap && (okLow || okHigh) ? (okLow ? 0.3 : 0.2) : 0;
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
      const mesh = (p: Float32Array, cc: Float32Array, order: number) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(p, 3));
        geo.setAttribute("color", new THREE.BufferAttribute(cc, 4));
        geo.setIndex(idx);
        const mat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, depthTest: this.view.mode === "3d" });
        const me = new THREE.Mesh(geo, mat);
        me.renderOrder = order;
        this.groups.aa.add(me);
      };
      mesh(pos, col, 4);
      const stats = { low: lowAll ? lowVis / lowAll : 0, high: highAll ? highVis / highAll : 0 };
      this.aaStats.set(m.id, stats);
      for (const key of ["low", "high"] as const) {
        const L = env[key], cfg = AIR_LAYERS[key];
        if (L.weapon <= 0) continue;
        this.line("aa", circlePts(c, L.weapon, 160), cfg.color, 1.8, 0.9, true);
        const a = key === "low" ? Math.PI * 0.25 : Math.PI * 0.32;
        this.label("aa", c[0] + Math.cos(a) * L.weapon, c[1] + Math.sin(a) * L.weapon,
          `${cfg.name} ${formatDist(L.weapon)}<small>离地 ${this.air[key]} m 覆盖 ${Math.round(stats[key] * 100)}%</small>`, "ringlbl", cfg.color);
      }
    }
    this.view.requestRender();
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

  setMeasure(seg: { a: [number, number]; b: [number, number]; los: LosResult } | null) {
    this.clear("measure");
    if (!seg || !this.hf) return this.view.requestRender();
    const { a, b, los } = seg;
    const hf = this.hf;
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (los.visible) this.line("measure", [a, b], "#7dffb0", 3);
    else {
      const t = los.blockedAt! / dist;
      const k: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      this.line("measure", [a, k], "#7dffb0", 3);
      this.line("measure", [k, b], "#ff6b6b", 3, 1, true);
    }
    const dh = hf.ground(b[0], b[1]) - hf.ground(a[0], a[1]);
    const status = los.visible ? `<span class="ok">通视</span>` : `<span class="bad">${los.blockedBy}遮挡 @ ${formatDist(los.blockedAt!)}</span>`;
    this.label("measure", b[0], b[1], `${formatDist(dist)} · 高差 ${dh >= 0 ? "+" : ""}${dh.toFixed(1)} m<br>${status}`, "measure");
    this.view.requestRender();
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
