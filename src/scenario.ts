// 单图编辑入口。所有命令先核对作用域和权限，再把已验证的改动交给存储。
import type { Mark, MarkPatch, Scenario, ScenarioSnapshot, SceneStorage } from "./scene-contract.ts";
import { validateMark } from "./mark-validation.ts";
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

export interface ScenarioOptions {
  id: string;
  map: string;
  marks?: readonly Mark[];
  storage?: SceneStorage;
  annotations?: boolean;
  validate?: (mark: Mark) => void;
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
  function prepare(mark: Mark) {
    checkId(mark.id);
    if (mark.map !== map) throw new Error("标记与场景地图不一致");
    if (annotations && (mark.type === "unit" || mark.route)) throw new Error("回放批注不能放置单位或规划机动路线");
    const result = structuredClone(mark);
    freezeTree(result);
    frozen.set(result, result);
    validate?.(result);
    validateMark(result);
    return result;
  }
  const ids = new Set<string>();
  const backend = storage ?? memoryStorage(marks.map(mark => {
    if (ids.has(mark.id)) throw new Error("标记 ID 重复");
    ids.add(mark.id);
    return prepare(mark);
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
        case "put": {
          if (backend.get(command.mark.id)) throw new Error("标记 ID 重复");
          backend.commit({ type: "insert", mark: prepare(command.mark) });
          break;
        }
        case "update": {
          const before = here(command.id);
          if (!before) return false;
          const patch = command.patch;
          checkPatch(before, patch, annotations);
          const keys = Object.keys(patch) as (keyof MarkPatch)[];
          if (keys.every(k => Object.is(before[k], patch[k]))) return false;
          const mark = prepare({ ...before, ...patch });
          backend.commit({ type: "replace", mark, drag: !!patch.pts && keys.every(k => k === "pts" || k === "roof") });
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
