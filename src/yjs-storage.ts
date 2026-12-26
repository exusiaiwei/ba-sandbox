import * as Y from "yjs";
import type { Mark, SceneEdit, SceneStorage } from "./scene-contract.ts";

/** 每份 Y.Doc 一份历史。后台规划继续接收远端更新，但不允许编辑或触发当前场景重绘。 */
export class YjsSceneStorage implements SceneStorage {
  readonly doc: Y.Doc;
  readonly marks: Y.Map<Mark>;
  readonly history: Y.UndoManager;
  private view?: { canWrite: () => boolean; changed: () => void };
  private version = 0;
  private readonly dragOrigin = {};
  private dragged?: { id: string; dragId: string };

  constructor(doc: Y.Doc) {
    this.doc = doc;
    this.marks = doc.getMap<Mark>("marks");
    this.history = new Y.UndoManager(this.marks, {
      // 手势由调用方标识，不按消息频率猜测。离散提交、换目标、远端编辑均显式停止合并。
      captureTimeout: Infinity,
      trackedOrigins: new Set([null, this.dragOrigin]),
      // applyUpdate 即便不传 origin 也不能进入本地撤销栈。
      captureTransaction: tx => tx.local,
    });
    this.marks.observe(this.markChanged);
    doc.on("afterTransaction", this.afterTransaction);
    doc.on("destroy", () => {
      this.detach();
      this.marks.unobserve(this.markChanged);
      doc.off("afterTransaction", this.afterTransaction);
      // UndoManager 自行监听文档销毁。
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
    this.dragged = undefined;
    this.history.stopCapturing();
  }

  // 先更新版本，再由 UndoManager 处理本次事务，最后一次性通知视图。
  private markChanged = (event: Y.YMapEvent<Mark>) => {
    event.transaction.meta.set(this, true);
    this.version++;
    if (event.transaction.origin !== this.dragOrigin) this.endDrag();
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
    const drag = edit.type === "replace" && edit.dragId;
    if (drag && (this.dragged?.id !== edit.mark.id || this.dragged.dragId !== drag)) {
      this.history.stopCapturing();
      this.dragged = { id: edit.mark.id, dragId: drag };
    }
    this.doc.transact(() => {
      if (edit.type === "delete") {
        for (const id of edit.ids) this.marks.delete(id);
      } else {
        this.marks.set(edit.mark.id, edit.mark);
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
