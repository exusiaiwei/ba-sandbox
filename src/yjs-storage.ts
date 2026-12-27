import * as Y from "yjs";
import type { Mark, SceneEdit, SceneStorage } from "./scene-contract.ts";

// 每次整条替换 Mark 时，Y.Map 都会删除旧值。直接撤销这个删除会把队友已删的车放回来。
// 每步只记涉及的键和原值。队友改动某个键时，令它在两边历史中同时失效，保留编队的其余成员。
type MarkKey = { id: string };
type Step = Map<MarkKey, Mark | undefined>;

class MarkHistory {
  readonly undoStack: Step[] = [];
  readonly redoStack: Step[] = [];
  private readonly keys = new Map<string, MarkKey>();
  private readonly marks: Y.Map<Mark>;
  private drag?: Step;

  constructor(marks: Y.Map<Mark>) {
    this.marks = marks;
  }

  stopCapturing() { this.drag = undefined; }
  clear() {
    this.stopCapturing();
    this.keys.clear();
    this.undoStack.length = this.redoStack.length = 0;
  }

  record(event: Y.YMapEvent<Mark>, dragging: boolean) {
    const tx = event.transaction;
    if (tx.origin === this) return;
    if (!tx.local || (tx.origin !== null && !dragging)) {
      // 即使之后又创建了同 ID 的标记，也不能沿用旧历史。
      for (const id of event.keys.keys()) this.keys.delete(id);
      return;
    }
    const step: Step = this.drag ?? new Map();
    for (const [id, { oldValue }] of event.keys) {
      const key = this.keys.get(id) ?? { id };
      this.keys.set(id, key);
      if (!step.has(key)) step.set(key, oldValue);
    }
    if (!step.size) return;
    if (!this.drag) this.undoStack.push(step);
    if (dragging) this.drag = step;
    this.redoStack.length = 0;
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undo() { return this.apply(this.undoStack, this.redoStack); }
  redo() { return this.apply(this.redoStack, this.undoStack); }

  private apply(from: Step[], to: Step[]) {
    this.stopCapturing();
    const inverse: Step = new Map();
    this.marks.doc!.transact(() => {
      // 整步失效时只移除这一步，不能顺带撤销上一次无关的操作。
      const step = from.pop();
      if (!step) return;
      for (const [key, value] of step) {
        if (this.keys.get(key.id) !== key) continue;
        inverse.set(key, this.marks.get(key.id));
        if (value === undefined) this.marks.delete(key.id);
        else this.marks.set(key.id, value);
      }
      if (inverse.size) to.push(inverse);
    }, this);
    return inverse.size > 0;
  }
}

/** 每份 Y.Doc 一份历史。后台规划继续接收远端更新，但不允许编辑或触发当前场景重绘。 */
export class YjsSceneStorage implements SceneStorage {
  readonly doc: Y.Doc;
  readonly marks: Y.Map<Mark>;
  readonly history: MarkHistory;
  private view?: { canWrite: () => boolean; changed: () => void };
  private version = 0;
  private readonly dragOrigin = {};
  private dragKey?: string;

  constructor(doc: Y.Doc) {
    this.doc = doc;
    this.marks = doc.getMap<Mark>("marks");
    this.history = new MarkHistory(this.marks);
    this.marks.observe(this.markChanged);
    doc.on("afterTransaction", this.afterTransaction);
    doc.on("destroy", () => {
      this.detach();
      this.marks.unobserve(this.markChanged);
      doc.off("afterTransaction", this.afterTransaction);
      this.history.clear();
    });
  }

  attach(canWrite: () => boolean, changed: () => void) {
    this.view = { canWrite, changed };
  }

  detach() {
    this.view = undefined;
    this.endDrag();
  }

  endDrag() {
    this.dragKey = undefined;
    this.history.stopCapturing();
  }

  // 先更新版本和历史，事务完成后再一次性通知视图。
  private markChanged = (event: Y.YMapEvent<Mark>) => {
    event.transaction.meta.set(this, true);
    this.version++;
    const dragging = event.transaction.origin === this.dragOrigin;
    if (!dragging) this.endDrag();
    this.history.record(event, dragging);
  };

  private afterTransaction = (tx: Y.Transaction) => {
    // 已被远端覆盖的撤销项也可能只改变历史，不改变标记。
    if (tx.meta.has(this) || tx.origin === this.history) this.view?.changed();
  };

  get writable() { return this.view?.canWrite() ?? false; }
  get revision() { return this.version; }
  get(id: string) { return this.marks.get(id); }

  list(map: string) {
    const out: Mark[] = [];
    this.marks.forEach(m => { if (m.map === map) out.push(m); });
    return out.sort((a, b) => a.at - b.at);
  }

  canUndo() { return this.writable && this.history.canUndo(); }
  canRedo() { return this.writable && this.history.canRedo(); }
  undo() { return this.canUndo() && !!this.history.undo(); }
  redo() { return this.canRedo() && !!this.history.redo(); }

  commit(edit: SceneEdit) {
    if (!this.writable) return;
    const drag = edit.type === "replace" && edit.dragKey;
    if (drag && this.dragKey !== drag) {
      this.history.stopCapturing();
      this.dragKey = drag;
    }
    this.doc.transact(() => {
      if (edit.type === "delete") {
        for (const id of edit.ids) this.marks.delete(id);
      } else {
        for (const mark of edit.marks) this.marks.set(mark.id, mark);
      }
    }, drag ? this.dragOrigin : null);
  }

  /** 整份方案可跨图合并，带入房间时保留同 ID 的已有标记。 */
  merge(marks: readonly Mark[], overwrite: boolean) {
    if (!this.writable) return;
    const incoming = structuredClone(marks);
    this.doc.transact(() => {
      for (const m of incoming) {
        if (overwrite || !this.marks.has(m.id)) this.marks.set(m.id, m);
      }
    });
  }
}
