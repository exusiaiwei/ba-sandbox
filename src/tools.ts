// 绘图工具与指针交互。
import { pathLength, UI_SCALE, type Overlay } from "./overlay";
import type { Mark, MarkColor, Store } from "./store";
import type { View } from "./view";

export type Tool = "pan" | "pen" | "arrow" | "area" | "ring" | "mark" | "unit" | "measure" | "eraser";

export const TOOLS: { id: Tool; name: string; key: string; icon: string }[] = [
  { id: "pan", name: "平移", key: "V", icon: "✋" },
  { id: "pen", name: "画笔", key: "P", icon: "✎" },
  { id: "arrow", name: "箭头", key: "A", icon: "➚" },
  { id: "area", name: "区域", key: "C", icon: "◯" },
  { id: "ring", name: "射程圈", key: "R", icon: "◎" },
  { id: "mark", name: "标记", key: "M", icon: "⚑" },
  { id: "unit", name: "单位", key: "U", icon: "⛊" },
  { id: "measure", name: "测距 / 通视", key: "D", icon: "📏" },
  { id: "eraser", name: "橡皮", key: "E", icon: "⌫" },
];

type P = [number, number];

/** Douglas–Peucker 折线简化 */
export function simplify(pts: P[], tol: number): P[] {
  if (pts.length <= 2) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], a, b);
    if (d > max) (max = d), (idx = i);
  }
  if (max <= tol) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)];
}

function segDist(p: P, a: P, b: P): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}

export interface ToolHost {
  map(): string;
  author(): string;
  hover(p: P | null): void;
  askLabel(sx: number, sy: number, initial: string): Promise<string | null>;
  /** 单位工具当前要放置的单位 id */
  pendingUnit(): number | null;
  placed(id: string): void;
}

export class Tools {
  tool: Tool = "pan";
  color: MarkColor = "own";
  /** 射程圈预设半径（界面距离） */
  ringR = 2000;
  private drag: { pts: P[]; start: P } | null = null;
  private measure: { a: P; b: P } | null = null;
  private erasing = false;
  private shift = false;

  constructor(private view: View, private overlay: Overlay, private store: Store, private host: ToolHost) {
    const c = view.canvas;
    c.addEventListener("pointerdown", (e) => this.down(e));
    c.addEventListener("pointermove", (e) => this.move(e));
    c.addEventListener("pointerup", (e) => this.up(e));
    c.addEventListener("pointercancel", () => this.cancel());
    c.addEventListener("pointerleave", () => host.hover(null));
    c.addEventListener("dblclick", (e) => this.editLabel(e));
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("keydown", (e) => e.key === "Shift" && this.setShift(true));
    addEventListener("keyup", (e) => e.key === "Shift" && this.setShift(false));
    addEventListener("blur", () => this.setShift(false));
  }

  setTool(t: Tool) {
    this.cancel();
    this.tool = t;
    this.view.setLeftPan(t === "pan" || this.shift);
    this.view.canvas.dataset.tool = t;
    if (t !== "measure") this.clearMeasure();
  }

  clearMeasure() {
    this.measure = null;
    this.overlay.setMeasure(null);
  }

  private setShift(on: boolean) {
    if (on === this.shift) return;
    this.shift = on;
    this.view.setLeftPan(this.tool === "pan" || on);
  }

  private at(e: PointerEvent | MouseEvent): P | null {
    const r = this.view.canvas.getBoundingClientRect();
    return this.view.pick(e.clientX - r.left, e.clientY - r.top);
  }

  private active(e: PointerEvent) {
    return e.button === 0 && !this.shift && this.tool !== "pan";
  }

  private draft(type: Mark["type"], pts: P[], r?: number): Mark {
    return { id: "draft", map: this.host.map(), type, color: this.color, pts, r, at: 0 };
  }

  private down(e: PointerEvent) {
    if (!this.active(e)) return;
    e.preventDefault(); // 阻止随后的 mousedown 改变焦点（标记文字框要立刻拿到焦点）
    const p = this.at(e);
    if (!p) return;
    this.view.canvas.setPointerCapture(e.pointerId);
    switch (this.tool) {
      case "pen":
      case "arrow":
      case "area":
        this.drag = { pts: [p], start: p };
        break;
      case "measure":
        this.measure = { a: p, b: p };
        this.drag = { pts: [p], start: p };
        break;
      case "eraser":
        this.erasing = true;
        this.eraseAt(p);
        break;
      case "ring":
        // ringR 是界面距离，换回引擎单位存储
        this.store.add({ map: this.host.map(), type: "ring", color: this.color, pts: [p], r: Math.round(this.ringR / UI_SCALE), by: this.host.author() });
        break;
      case "unit": {
        const uid = this.host.pendingUnit();
        if (uid === null) break;
        const m = this.store.add({ map: this.host.map(), type: "unit", color: this.color, pts: [round(p)], unitId: uid, by: this.host.author() });
        this.host.placed(m.id);
        break;
      }
      case "mark": {
        const r = this.view.canvas.getBoundingClientRect();
        this.host.askLabel(e.clientX - r.left, e.clientY - r.top, "").then((label) => {
          if (label === null) return;
          this.store.add({ map: this.host.map(), type: "mark", color: this.color, pts: [p], label: label || undefined, by: this.host.author() });
        });
        break;
      }
    }
  }

  private move(e: PointerEvent) {
    const p = this.at(e);
    this.host.hover(p);
    if (!p) return;
    if (this.erasing) return this.eraseAt(p);
    if (!this.drag) return;
    const d = this.drag, mpp = this.view.metersPerPixel();
    switch (this.tool) {
      case "pen":
      case "arrow": {
        const last = d.pts[d.pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 2 * mpp) d.pts.push(p);
        this.overlay.setDraft(this.draft(this.tool, d.pts));
        break;
      }
      case "area":
        this.overlay.setDraft(this.draft("area", [d.start], Math.hypot(p[0] - d.start[0], p[1] - d.start[1])));
        break;
      case "measure":
        this.measure = { a: d.start, b: p };
        this.overlay.setMeasure({ a: d.start, b: p, los: this.view.hf!.lineOfSight(d.start, p) });
        break;
    }
  }

  private up(e: PointerEvent) {
    if (this.erasing) {
      this.erasing = false;
      return;
    }
    const d = this.drag;
    if (!d || e.button !== 0) return;
    this.drag = null;
    this.overlay.setDraft(null);
    const mpp = this.view.metersPerPixel(), base = { map: this.host.map(), color: this.color, by: this.host.author() };
    switch (this.tool) {
      case "pen":
      case "arrow": {
        const pts = simplify(d.pts, 1.5 * mpp);
        if (pts.length >= 2 && pathLength(pts) > 6 * mpp)
          this.store.add({ ...base, type: this.tool, pts: pts.map(round) });
        break;
      }
      case "area": {
        const p = this.at(e) ?? d.start;
        const r = Math.hypot(p[0] - d.start[0], p[1] - d.start[1]);
        if (r > 6 * mpp) this.store.add({ ...base, type: "area", pts: [round(d.start)], r: Math.round(r) });
        break;
      }
    }
  }

  private cancel() {
    this.drag = null;
    this.erasing = false;
    this.overlay.setDraft(null);
  }

  /** 光标下最近的标注 */
  hit(p: P): Mark | null {
    const tol = 10 * this.view.metersPerPixel();
    let best: Mark | null = null, bestScore = Infinity;
    for (const m of this.store.forMap(this.host.map())) {
      let s = Infinity;
      const c = m.pts[0];
      const dc = Math.hypot(p[0] - c[0], p[1] - c[1]);
      if (m.type === "pen" || m.type === "arrow") {
        for (let i = 1; i < m.pts.length; i++) s = Math.min(s, segDist(p, m.pts[i - 1], m.pts[i]));
        if (m.pts.length === 1) s = dc;
      } else if (m.type === "ring") s = Math.abs(dc - (m.r ?? 0));
      else if (m.type === "area") s = dc <= (m.r ?? 0) ? tol * 0.8 : dc - (m.r ?? 0);
      else s = dc * 0.7;
      if (s <= tol && s <= bestScore) (best = m), (bestScore = s);
    }
    return best;
  }

  private eraseAt(p: P) {
    const m = this.hit(p);
    if (m) this.store.remove([m.id]);
  }

  private async editLabel(e: MouseEvent) {
    const p = this.at(e);
    if (!p) return;
    const m = this.hit(p);
    if (!m) return;
    const r = this.view.canvas.getBoundingClientRect();
    const label = await this.host.askLabel(e.clientX - r.left, e.clientY - r.top, m.label ?? "");
    if (label !== null) this.store.update(m.id, { label: label || undefined });
  }

  /** 地图切换或视角切换后，测距线需要重画 */
  redrawMeasure() {
    if (this.measure && this.view.hf) this.overlay.setMeasure({ ...this.measure, los: this.view.hf.lineOfSight(this.measure.a, this.measure.b) });
  }
}

function round(p: P): P {
  return [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
}
