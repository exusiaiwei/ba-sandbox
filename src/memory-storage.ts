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
    // 删除从后往前做，恢复时从前往后插回。
    for (let i = 0; i < changes.length; i++) {
      const { index, before, after } = changes[reverse ? i : changes.length - 1 - i];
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
        const mark = edit.mark;
        if (!order.has(mark.id)) order.set(mark.id, order.size);
        const index = marks.findIndex(m => m.at > mark.at ||
          (m.at === mark.at && order.get(m.id)! > order.get(mark.id)!));
        changes.push({ index: index < 0 ? marks.length : index, after: edit.mark });
      } else if (edit.type === "replace") {
        const index = marks.findIndex(m => m.id === edit.mark.id);
        changes.push({ index, before: marks[index], after: edit.mark });
      } else {
        const ids = new Set(edit.ids);
        marks.forEach((before, index) => {
          if (ids.has(before.id)) changes.push({ index, before });
        });
      }
      const dragId = edit.type === "replace" ? edit.dragId : undefined;
      const previous = history[cursor - 1]?.[0];
      if (dragId && dragId === lastDrag && previous?.after?.id === changes[0].after?.id) {
        previous.after = changes[0].after;
      } else {
        history.length = cursor;
        cursor++;
        history.push(changes);
      }
      lastDrag = dragId;
      apply(changes);
    },
  };
}
