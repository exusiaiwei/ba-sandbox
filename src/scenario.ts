// 单图编辑入口。所有命令先核对作用域和权限，再把已验证的改动交给存储。
import type { Mark, MarkPatch, Scenario, ScenarioSnapshot, SceneStorage } from "./scene-contract.ts";
import { markProblem, validateMark } from "./mark-validation.ts";
import { memoryStorage } from "./memory-storage.ts";
export type { Scenario, ScenarioCommand, ScenarioSnapshot } from "./scene-contract.ts";

function freezeTree(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freezeTree(child);
  Object.freeze(value);
}
function checkId(id: string) {
  if (typeof id !== "string" || !id.trim()) throw new Error("ID 不能为空");
}

const editable = new Set(["label", "pts", "color", "mods", "yaw", "alt", "garrison", "roof"]);
function checkPatch(mark: Mark, patch: MarkPatch, annotations: boolean) {
  for (const key of Object.keys(patch)) {
    if (key === "label") continue;
    if (annotations || !editable.has(key) || mark.type !== "unit") throw new Error("不可更改此标记属性");
  }
}

function unchanged(before: Mark, patch: MarkPatch, key: keyof MarkPatch) {
  if (Object.is(before[key], patch[key])) return true;
  if (key === "pts" && Array.isArray(patch.pts) && patch.pts.length === before.pts.length) {
    return patch.pts.every((p, i) => Array.isArray(p) && p.length === 2 &&
      p[0] === before.pts[i][0] && p[1] === before.pts[i][1]);
  }
  if (key === "mods" && patch.mods && before.mods && typeof patch.mods === "object" && !Array.isArray(patch.mods)) {
    const mods = before.mods;
    return Object.keys(mods).length === Object.keys(patch.mods).length &&
      Object.entries(patch.mods).every(([slot, value]) => Object.hasOwn(mods, slot) && mods[Number(slot)] === value);
  }
  return false;
}

export interface ScenarioOptions {
  id: string;
  map: string;
  marks?: readonly Mark[];
  storage?: SceneStorage;
  annotations?: boolean;
  validate?: (mark: Mark, placing: boolean) => void;
}

export function createScenario({ id, map, marks = [], storage, annotations = false, validate }: ScenarioOptions): Scenario {
  checkId(id);
  if (!map.trim()) throw new Error("场景需要指定地图");
  if (storage && marks.length) throw new Error("不能用初始标记覆盖已有文档");
  const frozen = new WeakMap<Mark, Mark>();
  function immutable(mark: Mark) {
    let copy = frozen.get(mark);
    if (!copy) {
      copy = structuredClone(mark);
      freezeTree(copy);
      frozen.set(mark, copy);
    }
    return copy;
  }
  function prepare(mark: Mark, placing: boolean) {
    checkId(mark.id);
    if (mark.map !== map) throw new Error("标记与场景地图不一致");
    if (annotations && (mark.type === "unit" || mark.route)) throw new Error("回放批注不能放置单位或规划机动路线");
    const result = structuredClone(mark);
    freezeTree(result);
    frozen.set(result, result);
    validate?.(result, placing);
    validateMark(result);
    const reason = markProblem(result);
    if (reason) throw new Error(reason);
    return result;
  }
  const ids = new Set<string>();
  const backend = storage ?? memoryStorage(marks.map(mark => {
    if (ids.has(mark.id)) throw new Error("标记 ID 重复");
    ids.add(mark.id);
    return prepare(mark, false);
  }));
  function here(key: string) {
    checkId(key);
    const mark = backend.get(key);
    return mark?.map === map ? mark : undefined;
  }
  let snapshot: ScenarioSnapshot | undefined;
  function observe() {
    const canUndo = backend.writable && backend.canUndo(), canRedo = backend.writable && backend.canRedo();
    if (!snapshot || snapshot.revision !== backend.revision || snapshot.canUndo !== canUndo || snapshot.canRedo !== canRedo) {
      snapshot = Object.freeze({ id, map, revision: backend.revision, canUndo, canRedo,
        marks: Object.freeze(backend.list(map).map(immutable)) });
    }
    return snapshot;
  }
  return {
    observe,
    execute(command) {
      if (!backend.writable) return false;
      switch (command.type) {
        case "undo": return backend.undo();
        case "redo": return backend.redo();
        case "put":
        case "putMany": {
          const incoming = command.type === "put" ? [command.mark] : command.marks;
          if (!incoming.length) return false;
          const seen = new Set<string>();
          const marks = incoming.map(m => {
            if (seen.has(m.id) || backend.get(m.id)) throw new Error("标记 ID 重复");
            seen.add(m.id);
            return prepare(m, true);
          });
          backend.commit({ type: "insert", marks });
          break;
        }
        case "update":
        case "updateMany": {
          const updates = command.type === "update" ? [command] : command.updates;
          const { dragId } = command;
          if (dragId !== undefined) checkId(dragId);
          const targets = new Set<string>();
          const marks: Mark[] = [];
          // 任一成员已被移除或校验失败时，整组都不提交。
          for (const { id, patch: input } of updates) {
            if (targets.has(id)) throw new Error("标记 ID 重复");
            targets.add(id);
            const before = here(id);
            if (!before) return false;
            const patch = input.pts && !Object.hasOwn(input, "roof") && before.roof !== undefined
              ? { ...input, roof: undefined } : input;
            checkPatch(before, patch, annotations);
            const keys = Object.keys(patch) as (keyof MarkPatch)[];
            if (dragId && (!patch.pts || keys.some(k => k !== "pts" && k !== "roof"))) {
              throw new Error("拖动只能调整位置");
            }
            if (keys.every(k => unchanged(before, patch, k))) continue;
            marks.push(prepare({ ...before, ...patch }, keys.includes("pts") && !unchanged(before, patch, "pts")));
          }
          if (!marks.length) return false;
          // 步兵吸附时部分成员可能暂时不动。手势按完整选区识别，只写实际变化的标记。
          const dragKey = dragId && JSON.stringify([dragId, ...Array.from(targets).sort()]);
          backend.commit({ type: "replace", marks, dragKey });
          break;
        }
        case "remove":
        case "clear": {
          const keys = command.type === "clear" ? backend.list(map).map(m => m.id)
            : [...new Set("id" in command ? [command.id] : command.ids)].filter(here);
          if (!keys.length) return false;
          backend.commit({ type: "delete", ids: keys });
          break;
        }
        default: throw new Error("未知场景操作");
      }
      return true;
    },
    fork(newId) {
      if (newId === id) throw new Error("副本需要独立的场景 ID");
      return createScenario({ id: newId, map, marks: observe().marks, annotations, validate });
    },
  };
}
