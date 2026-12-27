import type { Mark, SceneEdit, SceneStorage } from "./scene-contract.ts";

// 标记在场景入口已经复制并冻结。只保留有变化的对象及其原始层次。
export function memoryStorage(initial: readonly Mark[]): SceneStorage {
  const marks = [...initial].sort((a, b) => a.at - b.at);
  const items = new Map(marks.map(m => [m.id, m]));
  // Y.Map 在删除后重新设置同一键时保留首次插入顺序。同毫秒的标绘依此恢复原层次。
  const order = new Map(marks.map((m, i) => [m.id, i]));
  type Change = { index: number; before?: Mark; after?: Mark };
  const history: Change[][] = [];
  let cursor = 0;
  let lastDrag: string | undefined;
  let revision = 0;
  function apply(changes: Change[], reverse = false) {
    // 按最终位置从前向后插入，按原位置从后向前删除。撤销时顺序相反。
    const inserting = !changes[0].before;
    const forward = reverse ? !inserting : inserting;
    for (let i = 0; i < changes.length; i++) {
      const { index, before, after } = changes[forward ? i : changes.length - 1 - i];
      const from = reverse ? after : before, to = reverse ? before : after;
      if (from && to) marks[index] = to;
      else if (to) marks.splice(index, 0, to);
      else marks.splice(index, 1);
      if (to) items.set(to.id, to);
      else items.delete(from!.id);
    }
    revision++;
    return true;
  }
  return {
    writable: true,
    get revision() { return revision; },
    get: id => items.get(id),
    list: map => marks.filter(m => m.map === map),
    canUndo: () => cursor > 0,
    canRedo: () => cursor < history.length,
    undo() { lastDrag = undefined; return cursor > 0 && apply(history[--cursor], true); },
    redo() { lastDrag = undefined; return cursor < history.length && apply(history[cursor++]); },
    commit(edit: SceneEdit) {
      const changes: Change[] = [];
      if (edit.type === "insert") {
        for (const m of edit.marks) if (!order.has(m.id)) order.set(m.id, order.size);
        const compare = (a: Mark, b: Mark) => a.at - b.at || order.get(a.id)! - order.get(b.id)!;
        let pos = 0;
        for (const after of [...edit.marks].sort(compare)) {
          while (pos < marks.length && compare(marks[pos], after) < 0) pos++;
          changes.push({ index: pos + changes.length, after });
        }
      } else if (edit.type === "replace") {
        const next = new Map(edit.marks.map(m => [m.id, m]));
        marks.forEach((before, index) => {
          const after = next.get(before.id);
          if (after) changes.push({ index, before, after });
        });
      } else {
        const ids = new Set(edit.ids);
        marks.forEach((before, index) => {
          if (ids.has(before.id)) changes.push({ index, before });
        });
      }
      if (!changes.length) return;
      const dragKey = edit.type === "replace" ? edit.dragKey : undefined;
      if (dragKey && dragKey === lastDrag) {
        const previous = history[cursor - 1];
        const byIndex = new Map(previous.map(c => [c.index, c]));
        for (const change of changes) {
          const old = byIndex.get(change.index);
          if (old) old.after = change.after;
          else previous.push(change);
        }
      } else {
        history.length = cursor;
        cursor++;
        history.push(changes);
      }
      lastDrag = dragKey;
      apply(changes);
    },
  };
}
