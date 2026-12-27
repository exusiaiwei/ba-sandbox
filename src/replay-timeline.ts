// 一次绑定对应一条时间轴。浏览器和无头查询都先还原该时刻的物理状态，再判断点亮。
import { BuildingIndex } from "./buildings.ts";
import { HeightField, type RubbleFootprint, type SmokePuff } from "./heightfield.ts";
import {
  computeTeamSpotted, sampleReplayFrame, type ParsedReplay, type ReplayFrame, type ReplayKill,
  type ReplayGarrisons, type TeamSpottingResult,
} from "./replay.ts";

export interface ReplayBuildings extends ReplayGarrisons {
  readonly buildingData?: BuildingIndex["data"];
  findBuilding(x: number, y: number, radius: number, options: {
    includeNonEnterable: boolean;
    includeDestroyed: boolean;
    exclude: ReadonlySet<number>;
  }): { idx: number; x?: number; y?: number; footprints?: readonly RubbleFootprint[] } | null;
  setDestroyed(indices: Iterable<number>): {
    changed: boolean;
    footprints: RubbleFootprint[];
    sig: string;
  };
}

interface Collapse { t: number; idx: number; x?: number; y?: number; footprints?: readonly RubbleFootprint[] }

interface BattleFrame extends ReplayFrame {
  readonly collapses: readonly Collapse[];
  readonly destroyedBuildings: readonly number[];
}

/** 仅渲染端需要知道是否该刷新阴影或迷雾。查询结果不带依赖上次绘制的标记。 */
export interface ReplayTimelineFrame extends BattleFrame {
  readonly rubbleChanged: boolean;
  readonly environmentChanged: boolean;
}

export interface ReplayTimeline {
  sample(tMs: number): ReplayTimelineFrame;
  /** 爆炸沿用阵亡当刻的视野，不依赖当前帧还剩哪些单位。 */
  lossVisible(kill: ReplayKill, team: 0 | 1): boolean;
  spotted(tMs: number, team: 0 | 1): TeamSpottingResult;
  /** frame 保留完整的录像数据，点亮集合单独描述给定阵营能看到的敌方实体。 */
  query(tMs: number, team: 0 | 1): { frame: BattleFrame } & TeamSpottingResult;
}

/** 沿用原有的建筑匹配顺序：优先可进人的楼，同栋建筑只匹配一次。 */
function resolveBuildings(replay: ParsedReplay, buildings: ReplayBuildings) {
  const used = new Set<number>();
  const resolved: Collapse[] = [];
  for (const ev of replay.buildingDestroys) {
    const opts = { includeNonEnterable: false, includeDestroyed: true, exclude: used };
    const hit = buildings.findBuilding(ev.x, ev.y, 180, opts)
      ?? buildings.findBuilding(ev.x, ev.y, 180, { ...opts, includeNonEnterable: true });
    if (hit) {
      used.add(hit.idx);
      resolved.push({ t: ev.t, idx: hit.idx, x: hit.x, y: hit.y,
        ...(hit.footprints?.length ? { footprints: hit.footprints } : {}) });
    }
  }
  return resolved;
}

/**
 * hf 和 buildings 属于这个场景，静态地图和录像轨迹可共享。返回的帧和轨迹按只读使用。
 * 每次定位都从录像按绝对时间取样，同一帧切视角或更新显示选项时复用点亮计算。
 */
export function createReplayTimeline(replay: ParsedReplay, hf: HeightField, buildings: ReplayBuildings): ReplayTimeline {
  const events = resolveBuildings(replay, buildings);
  const current = createSampler(replay, hf, buildings, events);
  const losses = new WeakMap<ReplayKill, boolean>();
  let history: ReturnType<typeof createSampler> | undefined;
  return {
    ...current,
    lossVisible(kill, team) {
      if (kill.victimTeam === team) return true;
      // 只有另一方需要判断点亮。历史采样器按需创建，共用静态栅格和已匹配的倒楼事件。
      const known = losses.get(kill);
      if (known !== undefined) return known;
      if (!history) {
        const terrain = new HeightField(hf.data, hf.rules);
        const data = buildings instanceof BuildingIndex ? buildings.data : buildings.buildingData;
        const index = data ? new BuildingIndex(data, terrain) : {
          garrisonAt: () => null,
          setDestroyed: () => ({ sig: "", footprints: [], changed: false }),
        };
        history = createSampler(replay, terrain, index, events, true);
      }
      const seen = history.spotted(kill.t, team).spottedUnits.has(kill.victimNetId);
      losses.set(kill, seen);
      return seen;
    },
  };
}

function createSampler(replay: ParsedReplay, hf: HeightField,
  buildings: Pick<ReplayBuildings, "garrisonAt" | "setDestroyed">, events: Collapse[],
  lossesOnly = false): Omit<ReplayTimeline, "lossVisible"> {
  let frame: BattleFrame | undefined;
  let puffs: SmokePuff[] | undefined;
  let rubbleSig: string | undefined;
  const byTeam: [TeamSpottingResult?, TeamSpottingResult?] = [];

  function locate(tMs: number) {
    if (!Number.isFinite(tMs)) throw new RangeError("回放时间必须是有限值");
    const time = Math.max(0, Math.min(tMs, replay.header.durationMs));
    if (time === frame?.tMs && puffs === hf.smokePuffs && rubbleSig === hf.rubbleSignature) {
      return { frame, rubbleChanged: false, environmentChanged: false };
    }

    const next = sampleReplayFrame(replay, time);
    // 摧毁事件已在绑定时排序。二分查找包含同一时刻所有事件的前缀，回拖时也能恢复楼体。
    let lo = 0, hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (events[mid].t <= time) lo = mid + 1;
      else hi = mid;
    }
    let destroyed = frame?.destroyedBuildings;
    let rubbleChanged = false;
    if (!destroyed || destroyed.length !== lo || rubbleSig !== hf.rubbleSignature) {
      destroyed = Object.freeze(events.slice(0, lo).map(e => e.idx));
      const rubble = buildings.setDestroyed(destroyed);
      rubbleSig = rubble.sig;
      rubbleChanged = hf.setRubble(rubble.footprints, rubble.sig) || rubble.changed;
    }

    // 各帧引用原始烟幕事件。只按发射单位与时间拼接键会混淆同刻的多发烟幕弹。
    const previous = frame?.smokes;
    const smokeChanged = puffs !== hf.smokePuffs || !previous || next.smokes.length !== previous.length
      || next.smokes.some((s, i) => s !== previous[i]);
    if (smokeChanged) {
      puffs = next.smokes.map(({ x, y, r }) => ({ x, y, r }));
      hf.setSmokes(puffs);
    }

    // 与同一帧的废墟共用匹配结果，不在推算的瞄准点另画一次倒塌。
    const collapses = frame && frame.destroyedBuildings === destroyed
      ? frame.collapses : Object.freeze(events.slice(0, lo));
    frame = { ...next, destroyedBuildings: destroyed, collapses };
    byTeam.length = 0;
    return { frame, rubbleChanged, environmentChanged: rubbleChanged || smokeChanged };
  }

  function sample(tMs: number): ReplayTimelineFrame {
    const { frame, rubbleChanged, environmentChanged } = locate(tMs);
    return { ...frame, rubbleChanged, environmentChanged };
  }

  function visibility(at: BattleFrame, team: 0 | 1): TeamSpottingResult {
    let result = byTeam[team];
    if (!result) {
      // 历史帧只需保留本方观察者、同刻损失的目标和已还原的地形，不必重算整场点亮。
      const targets = lossesOnly ? {
        ...at, missiles: [], supplies: [],
        units: at.units.filter(u => u.track.team === team ||
          at.recentKills.some(k => k.t === at.tMs && k.victimNetId === u.track.netId)),
      } : at;
      result = byTeam[team] = computeTeamSpotted(targets, team, hf, buildings);
    }
    // 播放器可能在切回全局视角时清空自己的集合，不能因此破坏同帧缓存。
    return {
      spottedUnits: new Set(result.spottedUnits), spottedSupplies: new Set(result.spottedSupplies),
      spottedMissiles: new Map(result.spottedMissiles),
    };
  }

  return {
    sample,
    spotted(tMs, team) {
      return visibility(locate(tMs).frame, team);
    },
    query(tMs, team) {
      const { frame } = locate(tMs);
      return { frame, ...visibility(frame, team) };
    },
  };
}
