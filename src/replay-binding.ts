// 绑定只解释一份录像。单位表切换不重读 ZIP，也不能改变地图几何或控制房间。
import { missileBand, radars, sensorVersion } from "./replay-sensors.ts";
import { crew } from "./replay-crew.ts";
import { sameVisionRules } from "./vision-rules.ts";
import type { Environment } from "./environment.ts";
import type { ReplayScope } from "./room-protocol.ts";
import type { MapInfo } from "./maps.ts";
import { bindReplay, checkReplayProfile, matchReplayMap, trackBaseDef, type ParsedReplay, type RawReplay, type ReplayHeader } from "./replay.ts";

export interface ReplayBinding {
  readonly environment: Environment;
  readonly map: MapInfo;
  readonly raw: RawReplay | null;
  readonly parsed: ParsedReplay;
  readonly missingUnits: number;
  readonly unmatchedLoadouts: number;
}

export function replayMap(header: ReplayHeader, env: Environment) {
  checkReplayProfile(header);
  if (!env.capabilities.replay) throw new Error("此环境不支持回放");
  const scene = matchReplayMap({ mapSceneName: header.mapSceneName, mapName: "" }, env.maps);
  const name = matchReplayMap({ mapSceneName: "", mapName: header.mapName }, env.maps);
  if (scene && name && scene.slug !== name.slug) throw new Error("录像的场景与地图名称冲突，无法确定坐标");
  const entry = scene ?? name;
  if (!entry || !env.mapRevisions[entry.slug]) throw new Error("无法确认录像地图，已保留当前场景");
  return entry;
}

export function bindReplayScene(raw: RawReplay, environment: Environment, map: MapInfo, privateOnly: boolean,
  scope?: ReplayScope): ReplayBinding {
  if (!privateOnly && !scope && environment.source !== "site") throw new Error("共享回放缺少已确认的环境");
  if (scope && (privateOnly || !environment.replayEnvId || scope.envId !== environment.replayEnvId || scope.mapSlug !== map.slug ||
      scope.mapRevision !== environment.mapRevisions[map.slug])) throw new Error("共享回放环境或地图修订不匹配");
  const entry = replayMap(raw.header, environment);
  if (map.slug !== entry.slug || entry.size.some((n, i) => n !== map.size[i])) {
    throw new Error("录像与地图坐标不匹配");
  }

  // 机组数据属于回放。历史表和其他环境不能按同号 ID 借用站点数据。
  const { catalog } = environment;
  const replayCatalog = environment.source === "site" && catalog.gameVersion === crew.gameVersion ? {
    ...catalog,
    unitDef: (id: number | undefined) => catalog.unitDef(id) ?? crew.unitDef(id),
    resolve: (id: number, mods?: Record<number, number>) =>
      catalog.unitDef(id) ? catalog.resolve(id, mods) : crew.unitDef(id),
  } : catalog;
  const sensors = environment.source === "site" && catalog.gameVersion === sensorVersion && !raw.header.modName
    ? { missileBand, radars } : undefined;
  const parsed = bindReplay(raw, replayCatalog, map.size[1], map.caps, sensors);
  const missing = new Set<number>();
  let unmatchedLoadouts = 0;
  for (const track of parsed.units) {
    const unit = trackBaseDef(track);
    if (!unit) missing.add(track.unitId);
    else if (track.optionIds.some(id => !unit.mods?.some(slot => slot.opts.some(opt => opt.id === id)))) {
      unmatchedLoadouts++;
    }
  }
  return { environment, map, raw: privateOnly ? raw : null, parsed, missingUnits: missing.size, unmatchedLoadouts };
}

export function rebindReplayUnits(current: ReplayBinding, next: Environment) {
  const { raw, map, environment } = current;
  if (!raw) throw new Error("请在本机复盘中切换单位表");
  if (environment.mapRevisions[map.slug] !== next.mapRevisions[map.slug]
    || !sameVisionRules(environment.rules, next.rules)
    || environment.rulesRevision !== next.rulesRevision || environment.decoderRevision !== next.decoderRevision
    || environment.decoderId !== next.decoderId || environment.rulesId !== next.rulesId) {
    throw new Error("切换单位表时不能更换地图、规则或录像协议");
  }
  return bindReplayScene(raw, next, map, true);
}
