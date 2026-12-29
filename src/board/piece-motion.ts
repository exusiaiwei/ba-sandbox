import type { Mark } from "../scene-contract.ts";

type Gesture = {
  phase: "pick" | "land";
  start?: number;
  from: number;
  lift: number;
  point: Mark["pts"][number];
};

const smooth = (t: number) => t * t * (3 - 2 * t);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 0 为静止，1 为提起，负值只用来表现轻压。快拖松手时从已显示的高度接续。 */
export function samplePieceMotion(g: Pick<Gesture, "phase" | "from">, ms: number) {
  if (g.phase === "pick") {
    if (ms < 36) return mix(g.from, -.16, smooth(ms / 36));
    if (ms < 150) return mix(-.16, 1, 1 - ((150 - ms) / 114) ** 3);
    return 1;
  }
  if (ms < 100) return mix(g.from, -.16, (ms / 100) ** 2);
  if (ms < 153) return mix(-.16, .12, 1 - ((153 - ms) / 53) ** 2);
  if (ms < 222) return mix(.12, 0, smooth((ms - 153) / 69));
  return 0;
}

/** 只接收本机手势，按标记 ID 跨越松手时的 DOM 重建。静止提起时不持续请求渲染。 */
export class PieceMotion {
  private gestures = new Map<string, Gesture>();
  private reduced = false;
  private render: () => void;

  constructor(render: () => void) { this.render = render; }

  reduce(on: boolean) {
    this.reduced = on;
    if (on) this.clear();
  }

  pick(marks: readonly Mark[]) { this.begin(marks, "pick"); }
  land(marks: readonly Mark[]) { this.begin(marks, "land"); }

  private begin(marks: readonly Mark[], phase: Gesture["phase"]) {
    if (this.reduced || !marks.length) return;
    for (const m of marks) {
      const from = this.gestures.get(m.id)?.lift ?? (phase === "land" ? 1 : 0);
      this.gestures.set(m.id, { phase, from, lift: from, point: m.pts[0] });
    }
    this.render();
  }

  get active() { return this.gestures.size > 0; }
  lift(id: string) { return this.gestures.get(id)?.lift ?? 0; }

  advance(now: number) {
    let moving = false;
    for (const [id, g] of this.gestures) {
      g.start ??= now;
      const age = now - g.start;
      g.lift = samplePieceMotion(g, age);
      if (g.phase === "land" && age >= 222) this.gestures.delete(id);
      else if (g.phase === "land" || age < 150) moving = true;
    }
    if (moving) this.render();
  }

  // 撤销、删除、队友挪动、切换场景都不产生新的落子。
  retain(marks: readonly Mark[]) {
    if (!this.active) return;
    const live = new Map(marks.map(m => [m.id, m]));
    for (const [id, g] of this.gestures) {
      const m = live.get(id);
      if (m?.type !== "unit" || (g.phase === "land" &&
        (m.pts[0][0] !== g.point[0] || m.pts[0][1] !== g.point[1]))) this.gestures.delete(id);
    }
  }

  cancel(marks: readonly Mark[]) {
    for (const m of marks) this.gestures.delete(m.id);
    this.render();
  }

  clear() {
    if (!this.active) return;
    this.gestures.clear();
    this.render();
  }
}
