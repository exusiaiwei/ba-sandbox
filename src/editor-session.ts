// 工具只操作当前编辑目标。规划直接使用 Store 的活动文档，回放批注只存在于本地场景。
import { createScenario, type Scenario, type ScenarioCommand } from "./scenario.ts";
import type { Mark, Store } from "./store.ts";

type Plan = Pick<Store, "marks" | "undo" | "onChange" | "onDocChange" | "forMap" | "add" | "update" | "remove" | "clearMap">;

export class EditorSession {
  private readonly plan: Plan;
  private annotations?: Scenario;
  private listeners: (() => void)[] = [];
  private targetListeners: (() => void)[] = [];
  private generation = 0;

  constructor(plan: Plan) {
    this.plan = plan;
    plan.onDocChange(() => this.invalidate());
    plan.onChange(() => {
      // 回放期间房间仍可以接收更新，退出后再从 Store 读取最新方案。
      if (!this.inReplay) this.changed();
    });
  }

  get inReplay() { return !!this.annotations; }

  enterReplay(map: string, id: string = crypto.randomUUID()) {
    this.annotations = createScenario({ id, map });
    this.invalidate();
    this.changed();
  }

  leaveReplay() {
    if (!this.annotations) return;
    this.annotations = undefined;
    this.invalidate();
    this.changed();
  }

  /** 切图、切换文档、进入或退出回放均终止上一目标的手势和异步输入。 */
  invalidate() {
    this.generation++;
    for (const fn of this.targetListeners) fn();
  }

  capture() {
    const current = this.generation;
    return () => current === this.generation;
  }

  onTargetChange(fn: () => void) { this.targetListeners.push(fn); }
  onChange(fn: () => void) { this.listeners.push(fn); }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  private apply(command: ScenarioCommand) {
    if (this.annotations?.execute(command)) this.changed();
  }

  forMap(map: string): Mark[] {
    if (!this.annotations) return this.plan.forMap(map);
    const snapshot = this.annotations.observe();
    return snapshot.map === map ? snapshot.marks.slice() : [];
  }

  get(id: string) {
    if (!this.annotations) return this.plan.marks.get(id);
    return this.annotations.observe().marks.find(m => m.id === id);
  }

  add(m: Omit<Mark, "id" | "at">): Mark {
    if (!this.annotations) return this.plan.add(m);
    if (m.type === "unit" || m.route) throw new Error("回放批注不能放置单位或规划机动路线");
    const mark = { ...m, id: crypto.randomUUID(), at: Date.now() };
    this.apply({ type: "put", mark });
    return mark;
  }

  update(id: string, patch: Partial<Mark>) {
    if (!this.annotations) return this.plan.update(id, patch);
    this.apply({ type: "update", id, patch });
  }

  remove(ids: string[]) {
    if (!this.annotations) return this.plan.remove(ids);
    this.apply({ type: "remove", ids });
  }

  clearMap(map: string) {
    if (!this.annotations) return this.plan.clearMap(map);
    if (map === this.annotations.observe().map) this.apply({ type: "clear" });
  }

  // 进出房间时 Store 会更换 UndoManager，不能缓存原文档的管理器。
  readonly undo = {
    canUndo: () => this.annotations?.observe().canUndo ?? this.plan.undo.canUndo(),
    canRedo: () => this.annotations?.observe().canRedo ?? this.plan.undo.canRedo(),
    undo: () => this.annotations ? this.apply({ type: "undo" }) : this.plan.undo.undo(),
    redo: () => this.annotations ? this.apply({ type: "redo" }) : this.plan.undo.redo(),
  };
}
