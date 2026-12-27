// 规划内核的边界。无 DOM、Yjs 和网络依赖。距离均为引擎米。
import type { RoutePlan } from "./route.ts";
import type { UnitDef } from "./units.ts";
import type { LosResult, RubbleFootprint } from "./heightfield.ts";

export type MarkType = "pen" | "arrow" | "area" | "ring" | "mark" | "unit" | "smoke" | "supply" | "rubble";
export type MarkColor = "own" | "enemy" | "warn" | "route" | "neutral";

export interface Mark {
  id: string;
  map: string;
  type: MarkType;
  color: MarkColor;
  /** 米，原点地图左上，y 向南 */
  pts: [number, number][];
  /** area / ring / smoke 的半径（米） */
  r?: number;
  label?: string;
  /** 机动路线沿用箭头，保存采样结果与速度，旧客户端仍可显示折线。 */
  route?: RoutePlan;
  /** type = unit 时的单位 id（对应 public/units.json） */
  unitId?: number;
  /** 单位武器/装备改装（modId -> optionId，仅存非默认覆盖项，Yjs 房间同步） */
  mods?: Record<number, number>;
  /** 单位朝向（弧度，0 = 面朝北，顺时针为负——与 three.js 绕 +Y 一致） */
  yaw?: number;
  /** 直升机/飞机的飞行高度档 */
  alt?: "low" | "high";
  /** 步兵在建筑上时是否站楼顶观察（默认是） */
  garrison?: boolean;
  /** 步兵吸附进楼时记录的楼顶离地高度（米）；没在楼里则没有 */
  roof?: number;
  /** type = rubble 时的建筑实例序号（对应 buildings.bin） */
  bldIdx?: number;
  by?: string;
  at: number;
}

/** 增量编辑不能换标记身份、地图、时间或单位类型。 */
export type MarkPatch = Partial<Pick<Mark, "label" | "pts" | "color" | "mods" | "yaw" | "alt" | "garrison" | "roof">>;

export type MarkUpdate = { id: string; patch: MarkPatch };

export type ScenarioCommand =
  | { type: "put"; mark: Mark }
  | { type: "putMany"; marks: readonly Mark[] }
  | { type: "updateMany"; updates: readonly MarkUpdate[]; dragId?: string }
  | { type: "remove"; id: string }
  | { type: "remove"; ids: readonly string[] }
  | { type: "update"; id: string; patch: MarkPatch; dragId?: string }
  | { type: "clear" }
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
  /** put 只新增标记，update 不能改变标记身份。没有实际变化时返回 false。 */
  execute(command: ScenarioCommand): boolean;
  fork(newId: string): Scenario;
}

/** 一次提交是一个撤销步骤。只有同一手势连续拖动同一组单位才合并。 */
export type SceneEdit =
  | { type: "insert"; marks: readonly Mark[] }
  | { type: "replace"; marks: readonly Mark[]; dragKey?: string }
  | { type: "delete"; ids: readonly string[] };

/** 每个后端绑定一个文档。场景负责单图作用域和业务校验，存储负责事务及本地历史。 */
export interface SceneStorage {
  readonly writable: boolean;
  readonly revision: number;
  get(id: string): Mark | undefined;
  list(map: string): readonly Mark[];
  commit(edit: SceneEdit): void;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): boolean;
  redo(): boolean;
}

export type PlanningCommand = ScenarioCommand
  | { type: "garrison"; unitId: string; buildingId: number }
  | { type: "toggleRubble"; point: [number, number]; id: string; at: number; by?: string };

export interface VisibilityQuery {
  type: "visibility";
  from: string;
  to: string;
  /** 仅本次查询假定目标正在开火。 */
  firing?: boolean;
}

export interface Visibility {
  detected: boolean;
  distance: number;
  range: number;
  los: LosResult;
}

export type ObserverQuery = { type: "observer"; id: string };
export interface PlanningObserver {
  eye: number;
  inBuilding: boolean;
  footprints?: readonly RubbleFootprint[];
}

export type SnapQuery = { type: "snap"; unitId: number; point: [number, number] };
export type SnapResult = { p: [number, number]; roof?: number };

export interface PlanningSession extends Scenario {
  observe(): ScenarioSnapshot & { readonly environmentId: string; readonly mapRevision: string; readonly rulesRevision?: string };
  execute(command: PlanningCommand): boolean;
  query(request: { type: "unit"; id: string }): UnitDef;
  query(request: ObserverQuery): PlanningObserver;
  query(request: VisibilityQuery): Visibility;
  query(request: SnapQuery): SnapResult;
  fork(id: string): PlanningSession;
}
