// 浏览器和无头规划共用的单图入口。存储由调用方提供，默认仅在内存中编辑。
import { BuildingIndex, garrisonHeights, readBuildings, type BuildingData, type BuildingHit } from "./buildings.ts";
import { detectionRange, planeOptics, targetVisibility } from "./detection.ts";
import type { Environment } from "./environment.ts";
import { DEFAULT_VISION_RULES, HeightField, type VisionRules } from "./heightfield.ts";
import type { MapData } from "./maps.ts";
import { createScenario } from "./scenario.ts";
import type {
  Mark, ObserverQuery, PlanningObserver, PlanningSession, SceneStorage, SnapQuery, SnapResult, Visibility, VisibilityQuery,
} from "./scene-contract.ts";
import { planningInputs, rubbleIndex } from "./scene-inputs.ts";
import { altitudeOf, observer, type UnitCatalog, type UnitDef } from "./units.ts";
export type { PlanningSession } from "./scene-contract.ts";

export interface PlanningEnvironment {
  readonly id: string;
  readonly catalog: UnitCatalog;
  readonly rules?: VisionRules;
  readonly rulesRevision?: string;
}

/** 地图数组和 buildings.bin 由加载器持有并只读共享。 */
export function createPlanningSession({ id, environment, map, mapRevision, marks = [], storage, buildingData, signal, terrain }: {
  id: string;
  environment: PlanningEnvironment | Environment;
  map: MapData;
  mapRevision: string;
  marks?: readonly Mark[];
  storage?: SceneStorage;
  buildingData?: ArrayBuffer;
  /** 取消或切换地图后，旧句柄失效。内存副本独立存活。 */
  signal?: AbortSignal;
  /** 浏览器可让前台视图复用当前场景的地形。副本永不继承动态栅格。 */
  terrain?: HeightField;
}): PlanningSession {
  signal?.throwIfAborted();
  const { catalog, rules } = environment;
  const environmentId = "envId" in environment ? environment.envId : environment.id;
  if ("envId" in environment) {
    if (!environment.capabilities.planning) throw new Error("此环境未启用规划");
    if (environment.mapRevisions[map.info.slug] !== mapRevision) throw new Error("规划地图修订与环境不匹配");
  }
  if (!environmentId.trim() || !mapRevision.trim()) throw new Error("请指定游戏环境和地图修订");
  if (terrain) {
    const expected = rules ?? DEFAULT_VISION_RULES;
    const keys = Object.keys(DEFAULT_VISION_RULES) as (keyof VisionRules)[];
    if (terrain.data !== map || keys.some(k => terrain.rules[k] !== expected[k])) {
      throw new Error("地形与规划地图或视野规则不匹配");
    }
  }
  const data = buildingData && readBuildings(map.info, buildingData);
  return bind({ map, mapRevision, environmentId, rulesRevision: environment.rulesRevision, catalog, data }, terrain ?? new HeightField(map, rules), id, marks, storage, signal);
}

function mapPoint(hf: HeightField, x: number, y: number): [number, number] {
  return [Math.max(0, Math.min(hf.W, Math.round(x * 10) / 10)),
    Math.max(0, Math.min(hf.H, Math.round(y * 10) / 10))];
}

// 旧标记靠坐标定位驻楼。图边或重叠时，从同一建筑的体块里选一个能反查回原楼号的点。
function anchor(hf: HeightField, buildings: Pick<BuildingIndex, "garrisonAt">, b: BuildingHit) {
  const center = mapPoint(hf, b.x, b.y);
  if (buildings.garrisonAt(...center)?.idx === b.idx) return center;
  for (const f of b.footprints) {
    for (const dx of [0, -0.75 * f.hx, 0.75 * f.hx]) {
      for (const dz of [0, -0.75 * f.hz, 0.75 * f.hz]) {
        const p = mapPoint(hf, f.wx + f.c * dx + f.s * dz, f.wz - f.s * dx + f.c * dz);
        if (buildings.garrisonAt(...p)?.idx === b.idx) return p;
      }
    }
  }
}

function roof(b: BuildingHit) {
  return Math.max(0, Math.round(b.standH * 10) / 10);
}

export function snapInfantry(hf: HeightField, buildings: Pick<BuildingIndex, "findBuilding" | "garrisonAt">,
  point: [number, number]): SnapResult {
  const b = buildings.findBuilding(...point, 25);
  const p = b && anchor(hf, buildings, b);
  return b && p ? { p, roof: roof(b) } : { p: point };
}

export function validateUnit(mark: Mark, catalog: UnitCatalog) {
  const def = catalog.unitDef(mark.unitId);
  if (!def) throw new Error(`当前目录没有单位 ${mark.unitId}`);
  for (const [slot, option] of Object.entries(mark.mods ?? {})) {
    const mod = def.mods?.find(m => String(m.id) === slot);
    if (!mod?.opts.some(o => o.id === option)) throw new Error(`无效改装 ${slot} → ${option}`);
  }
}

interface Assets {
  map: MapData;
  mapRevision: string;
  environmentId: string;
  rulesRevision?: string;
  catalog: UnitCatalog;
  data?: BuildingData;
}

function bind(assets: Assets, hf: HeightField, id: string, marks: readonly Mark[], storage?: SceneStorage, signal?: AbortSignal): PlanningSession {
  const { map, mapRevision, environmentId, catalog, data } = assets;
  const buildings = data && new BuildingIndex(data, hf);
  const state = createScenario({ id, map: map.info.slug, marks, storage, validate });

  function checkPoint(p: [number, number]) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || !hf.inside(...p)) {
      throw new Error("标记坐标超出地图范围");
    }
  }

  function validate(mark: Mark, placing: boolean) {
    // 老版 2D 画笔和楼体吸附能留下图外点。原样读档、复制和改字可保留它们，
    // 只有新建或实际挪动时才要求全部坐标在图内。
    if (placing) {
      if (!Array.isArray(mark.pts) || !mark.pts.length) throw new Error("标记坐标超出地图范围");
      for (const p of mark.pts) checkPoint(p);
    }
    if (mark.type !== "unit") return;
    validateUnit(mark, catalog);
  }

  // 存储的 revision 包括来自房间的编辑。鼠标移动时重复吸附无需更新动态输入，
  // 只有实际查询通视时才让高度场复制并压低建筑栅格。
  let revision: number | undefined;
  let rubble: ReturnType<BuildingIndex["setDestroyed"]> | undefined;
  function syncInputs() {
    const current = state.observe();
    if (current.revision === revision) return;
    const inputs = planningInputs(current.marks, buildings);
    rubble = buildings?.setDestroyed(inputs.rubbleIds);
    hf.setSmokes(inputs.smokes);
    revision = current.revision;
  }

  const byId = new Map<string, Mark>();
  let unitRevision: number | undefined;
  function lookup(key: string) {
    const current = state.observe();
    if (current.revision !== unitRevision) {
      byId.clear();
      for (const m of current.marks) if (m.type === "unit") byId.set(m.id, m);
      unitRevision = current.revision;
    }
    const mark = byId.get(key);
    if (mark?.unitId === undefined) throw new Error(`找不到单位标记 ${key}`);
    const unit = catalog.resolve(mark.unitId, mark.mods);
    if (!unit) throw new Error(`当前目录没有单位 ${mark.unitId}`);
    return { mark, unit };
  }

  function sightPoint(key: string) {
    const { mark, unit } = lookup(key);
    const p = mark.pts[0];
    const stationed = unit.type === "Infantry" && mark.garrison !== false;
    if (stationed && mark.roof && !buildings) throw new Error("驻楼视野需要建筑观察点");
    const building = stationed ? garrisonHeights(buildings, mark) : undefined;
    const air = unit.type === "Helicopter" || unit.type === "Plane";
    const altitude = air ? altitudeOf(unit, mark, hf) : undefined;
    const { eye, inBuilding } = observer(unit, hf, p, stationed, altitude, building?.eye);
    return {
      unit, p, eye, air, inBuilding,
      clear: inBuilding ? hf.rules.selfClearance : hf.rules.openClearance,
      footprints: inBuilding ? building?.footprints : undefined,
    };
  }

  function query(request: { type: "unit"; id: string }): UnitDef;
  function query(request: VisibilityQuery): Visibility;
  function query(request: ObserverQuery): PlanningObserver;
  function query(request: SnapQuery): SnapResult;
  function query(request: { type: "unit"; id: string } | VisibilityQuery | SnapQuery | ObserverQuery):
    UnitDef | Visibility | SnapResult | PlanningObserver {
    signal?.throwIfAborted();
    if (request.type === "unit") return lookup(request.id).unit;
    if (request.type === "snap") {
      const { unitId, point } = request;
      checkPoint(point);
      const unit = catalog.unitDef(unitId);
      if (!unit) throw new Error(`当前目录没有单位 ${unitId}`);
      if (unit.type !== "Infantry" || !buildings) return { p: point };
      syncInputs();
      return snapInfantry(hf, buildings, point);
    }
    if (request.type !== "visibility" && request.type !== "observer") throw new Error("未知查询");
    syncInputs();
    hf.setRubble(rubble?.footprints ?? [], rubble?.sig ?? "");
    if (request.type === "observer") {
      const { eye, inBuilding, footprints } = sightPoint(request.id);
      return { eye, inBuilding, footprints };
    }
    const a = sightPoint(request.from);
    const b = sightPoint(request.to);
    const distance = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]);
    const factor = targetVisibility(hf, ...b.p, b.unit.stealth, b.air, b.inBuilding, request.firing ?? false);
    const plane = b.unit.type === "Plane";
    const [ground, low, high] = a.unit.vision;
    const range = detectionRange(hf.rules, plane ? planeOptics(low, high, b.eye) : b.air ? low : ground, factor);
    const los = hf.lineOfSight(a.p, b.p, a.eye, b.eye, {
      ignoreForest: plane, clearA: a.clear, clearB: b.clear, ignoreA: a.footprints, ignoreB: b.footprints,
    });
    const detected = range > 0 && distance <= range && los.visible && los.requiredOptics <= range;
    return { distance, range, los, detected };
  }

  let last: ReturnType<typeof state.observe> | undefined;
  let snapshot: ReturnType<PlanningSession["observe"]> | undefined;
  return {
    observe() {
      signal?.throwIfAborted();
      const current = state.observe();
      if (!snapshot || current !== last) {
        last = current;
        snapshot = Object.freeze({ ...current, environmentId, mapRevision, rulesRevision: assets.rulesRevision });
      }
      return snapshot;
    },
    execute(command) {
      signal?.throwIfAborted();
      if (storage && !storage.writable) return false;
      switch (command.type) {
        case "update":
          // 直接挪动坐标时清掉旧屋顶，避免离楼后仍按旧档回退为驻楼。
          if (command.patch.pts && !Object.hasOwn(command.patch, "roof")) {
            return state.execute({ ...command, patch: { ...command.patch, roof: undefined } });
          }
          return state.execute(command);
        case "garrison": {
          const { mark, unit } = lookup(command.unitId);
          if (unit.type !== "Infantry") throw new Error("只有步兵可以驻楼");
          if (!buildings) throw new Error("缺少该地图的建筑索引");
          syncInputs();
          const b = buildings.building(command.buildingId);
          if (!b?.canEnterNow) throw new Error("此建筑不存在或当前不可驻守");
          const p = anchor(hf, buildings, b);
          if (!p) throw new Error("无法按坐标定位指定的驻楼建筑");
          if (mark.garrison && mark.roof === roof(b) && mark.pts[0][0] === p[0] && mark.pts[0][1] === p[1]) return false;
          return state.execute({ type: "update", id: mark.id, patch: { pts: [p], roof: roof(b), garrison: true } });
        }
        case "toggleRubble": {
          checkPoint(command.point);
          if (!buildings) return false;
          const b = buildings.findBuilding(...command.point, 18, { includeNonEnterable: true, includeDestroyed: true });
          if (!b) return false;
          // 并发拆同一栋楼可能留下多个标记，复原也要能一次撤销。
          const ids = state.observe().marks.filter(m => m.type === "rubble" && rubbleIndex(m, buildings) === b.idx).map(m => m.id);
          if (ids.length) return state.execute({ type: "remove", ids });
          return state.execute({ type: "put", mark: {
            id: command.id, map: map.info.slug, type: "rubble", color: "warn", pts: [mapPoint(hf, b.x, b.y)], bldIdx: b.idx,
            at: command.at, by: command.by,
          } });
        }
        default: return state.execute(command);
      }
    },
    query,
    fork(newId) {
      signal?.throwIfAborted();
      if (newId === id) throw new Error("副本需要独立的场景 ID");
      return bind(assets, new HeightField(map, hf.rules), newId, state.observe().marks);
    },
  };
}
