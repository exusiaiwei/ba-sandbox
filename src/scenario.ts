// 单张地图上的本地规划状态。与编辑器共用 Mark 格式，无需初始化房间或渲染器。
import type { Mark } from "./store.ts";

export type ScenarioCommand =
  | { type: "put"; mark: Mark }
  | { type: "remove"; id: string }
  | { type: "undo" }
  | { type: "redo" };

export interface ScenarioSnapshot {
  readonly id: string;
  readonly map: string;
  readonly revision: number;
  readonly marks: readonly Mark[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface Scenario {
  observe(): ScenarioSnapshot;
  /** put 只新增标记。删除不存在的标记或没有可撤销、重做的操作时返回 false。 */
  execute(command: ScenarioCommand): boolean;
  fork(newId: string): Scenario;
}

// Mark 由普通对象和数组组成。入场时复制并冻结，之后快照和撤销记录可共享嵌套数据。
function freezeTree(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeTree(child);
}

function checkId(id: string) {
  if (typeof id !== "string" || !id.trim()) throw new Error("ID 不能为空");
}

export function createScenario({ id, map, marks: initial = [] }: {
  id: string;
  map: string;
  marks?: readonly Mark[];
}): Scenario {
  checkId(id);
  if (!map.trim()) throw new Error("场景需要指定地图");

  const ids = new Set<string>();
  function copyMark(mark: Mark) {
    checkId(mark.id);
    if (mark.map !== map) throw new Error("标记与场景地图不一致");
    if (ids.has(mark.id)) throw new Error("标记 ID 重复");
    const copy = structuredClone(mark);
    freezeTree(copy);
    return copy;
  }
  const marks = initial.map(mark => {
    const copy = copyMark(mark);
    ids.add(copy.id);
    return copy;
  }).sort((a, b) => a.at - b.at);

  // 每次编辑只记一条标记及其位置。撤销时按原顺序恢复，包括同一时刻添加的标记。
  type Edit = { put: boolean; mark: Mark; index: number };
  const history: Edit[] = [];
  let cursor = 0;
  let revision = 0;
  let snapshot: ScenarioSnapshot | undefined;

  function apply({ put, mark, index }: Edit, reverse = false) {
    if (put !== reverse) {
      marks.splice(index, 0, mark);
      ids.add(mark.id);
    } else {
      marks.splice(index, 1);
      ids.delete(mark.id);
    }
    revision++;
    snapshot = undefined;
    return true;
  }

  return {
    observe() {
      return snapshot ??= Object.freeze({
        id, map, revision, marks: Object.freeze(marks.slice()),
        canUndo: cursor > 0, canRedo: cursor < history.length,
      });
    },
    execute(command) {
      if (command.type === "undo") return cursor > 0 && apply(history[--cursor], true);
      if (command.type === "redo") return cursor < history.length && apply(history[cursor++]);

      let edit: Edit;
      if (command.type === "put") {
        const mark = copyMark(command.mark);
        const index = marks.findIndex(m => m.at > mark.at);
        edit = { put: true, mark, index: index < 0 ? marks.length : index };
      } else if (command.type === "remove") {
        checkId(command.id);
        const index = marks.findIndex(m => m.id === command.id);
        if (index < 0) return false;
        edit = { put: false, mark: marks[index], index };
      } else {
        throw new Error("未知场景操作");
      }
      history.length = cursor;
      history.push(edit);
      cursor++;
      return apply(edit);
    },
    fork(newId) {
      if (newId === id) throw new Error("副本需要独立的场景 ID");
      return createScenario({ id: newId, map, marks });
    },
  };
}
