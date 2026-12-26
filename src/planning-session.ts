// 本地规划和 Agent 共用的无界面入口。只面向有权查看整份方案的编辑者。
// 坐标、距离与 Mark / HeightField 一致，使用引擎米。没有网络和持久化副作用。
import type { Environment } from "./environment.ts";
import { detectionRange, targetVisibility } from "./detection.ts";
import { HeightField, type LosResult, type VisionRules } from "./heightfield.ts";
import type { MapData } from "./maps.ts";
import { planningInputs } from "./scene-inputs.ts";
import { createScenario, type Scenario, type ScenarioCommand, type ScenarioSnapshot } from "./scenario.ts";
import type { Mark } from "./store.ts";
import { observer, type UnitCatalog, type UnitDef } from "./units.ts";

export interface PlanningEnvironment {
  readonly id: string;
  readonly catalog: UnitCatalog;
  readonly rules?: VisionRules;
}

export interface PlanningSession {
  observe(): ScenarioSnapshot & { readonly environmentId: string; readonly mapRevision: string };
  execute(command: ScenarioCommand): boolean;
  query(request: { type: "unit"; id: string }): UnitDef;
  query(request: VisibilityQuery): Visibility;
  fork(id: string): PlanningSession;
}

interface VisibilityQuery {
  type: "visibility";
  from: string;
  to: string;
  /** 仅本次查询假定目标正在开火。 */
  firing?: boolean;
}

interface Visibility {
  detected: boolean;
  distance: number;
  range: number;
  los: LosResult;
}

/** 地图数组由加载器持有并只读共享。场景仅复制自己的标记和动态遮挡。 */
export function createPlanningSession({ id, environment, map, mapRevision, marks = [] }: {
  id: string;
  environment: PlanningEnvironment | Environment;
  map: MapData;
  mapRevision: string;
  marks?: readonly Mark[];
}): PlanningSession {
  const { catalog, rules } = environment;
  const environmentId = "envId" in environment ? environment.envId : environment.id;
  if ("envId" in environment) {
    if (!environment.capabilities.planning) throw new Error("此环境未启用规划");
    if (environment.mapRevisions[map.info.slug] !== mapRevision) throw new Error("规划地图修订与环境不匹配");
  }
  if (!environmentId.trim() || !mapRevision.trim()) throw new Error("请指定游戏环境和地图修订");
  const terrain = new HeightField(map, rules);
  const scene = createScenario({ id, map: map.info.slug, marks });
  for (const mark of marks) validate(mark);
  return bind(scene, terrain);

  function validate(mark: Mark) {
    if (!mark.pts.length || mark.pts.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || !terrain.inside(x, y))) {
      throw new Error("标记坐标超出地图范围");
    }
    if (mark.type === "smoke" && mark.r !== undefined && (!Number.isFinite(mark.r) || mark.r <= 0)) {
      throw new Error("烟幕半径必须大于 0");
    }
    if (mark.type !== "unit") return;
    const def = catalog.unitDef(mark.unitId);
    if (!def) throw new Error(`当前目录没有单位 ${mark.unitId}`);
    for (const [slot, option] of Object.entries(mark.mods ?? {})) {
      const mod = def.mods?.find(m => String(m.id) === slot);
      if (!mod?.opts.some(o => o.id === option)) throw new Error(`无效改装 ${slot} → ${option}`);
    }
  }

  function bind(state: Scenario, hf: HeightField): PlanningSession {
    let revision = -1;
    const byId = new Map<string, Mark>();
    function sync() {
      const current = state.observe();
      if (current.revision === revision) return;
      byId.clear();
      for (const m of current.marks) byId.set(m.id, m);
      revision = current.revision;
    }
    function lookup(key: string) {
      const mark = byId.get(key);
      if (mark?.type !== "unit" || mark.unitId === undefined) throw new Error(`找不到单位标记 ${key}`);
      return { mark, unit: catalog.resolve(mark.unitId, mark.mods)! };
    }
    function sightPoint(key: string) {
      const { mark, unit } = lookup(key);
      const p = mark.pts[0];
      // 固定翼需要实录或模拟飞行高度，驻楼需要具体楼体的眼高和足迹。
      if (unit.type === "Plane") throw new Error("规划视野暂不支持固定翼");
      if (unit.type === "Infantry" && mark.garrison !== false && mark.roof) {
        throw new Error("驻楼视野需要建筑观察点");
      }
      const air = unit.type === "Helicopter";
      const altitude = air ? hf.helicopterAltitude(...p, mark.alt ?? "low") : undefined;
      const { eye } = observer(unit, hf, p, false, altitude)!;
      return { unit, p, eye, air };
    }
    let smokeRevision = -1;
    function query(request: { type: "unit"; id: string }): UnitDef;
    function query(request: VisibilityQuery): Visibility;
    function query(request: { type: "unit"; id: string } | VisibilityQuery) {
      sync();
      if (request.type === "unit") return lookup(request.id).unit;
      if (request.type !== "visibility") throw new Error("未知查询");
      if (smokeRevision !== revision) {
        hf.setSmokes(planningInputs(state.observe().marks).smokes);
        smokeRevision = revision;
      }
      const a = sightPoint(request.from);
      const b = sightPoint(request.to);
      const distance = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]);
      const factor = targetVisibility(hf, ...b.p, b.unit.stealth, b.air, false, request.firing ?? false);
      const range = detectionRange(hf.rules, a.unit.vision[b.air ? 1 : 0], factor);
      const los = hf.lineOfSight(a.p, b.p, a.eye, b.eye);
      const detected = range > 0 && distance <= range && los.visible && los.requiredOptics <= range;
      return { distance, range, los, detected };
    }
    return {
      observe: () => Object.freeze({ ...state.observe(), environmentId, mapRevision }),
      execute(command) {
        if (command.type === "put") validate(command.mark);
        return state.execute(command);
      },
      query,
      fork: newId => bind(state.fork(newId), new HeightField(map, hf.rules)),
    };
  }
}
