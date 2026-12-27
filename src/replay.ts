// 《断箭》1.3+ .replay.zip 二进制流解析器、时间轴采样与战报统计。
// 协议由 GameAssembly.dll / GalaxyCoreCommon + fight_*.replay.zip 实测验证。
import type { HeightField, RubbleFootprint } from "./heightfield.ts";
import { detectionRange, planeOptics, targetVisibility } from "./detection.ts";
import { helicopterEye } from "./helicopter.ts";
import type { Cap, MapEntry } from "./maps.ts";
import {
  CAT_ORDER, optionIdsToMods, SPEC_SHORT,
  type Spec, type UnitCatalog, type UnitDef,
} from "./units.ts";
import type { ZipReader } from "./zip.ts";
import {
  decodeReplayRaw,
  type RawReplay, type RawMissile, type RawPlayer, type RawSupply,
  type ReplayHeader, type ReplayPlayerEcon, type ReplayScore, type ReplayUnitData,
} from "./replay-raw.ts";
import type { IfvSupplyTier, DepletionTier } from "./unit-status.ts";

export {
  decodeReplayRaw, peekReplayZip, type RawReplay,
  type GarrisonEvent, type ReplayHeader, type ReplayPlayerEcon, type ReplayScore,
} from "./replay-raw.ts";
export { packCrit, unpackCrit, type CritLevel, type CritParts, type IfvSupplyTier, type DepletionTier } from "./unit-status.ts";

/** 游戏内全部可玩专精 ID → 规范中文简写（统一复用 units.ts 的 SPEC_SHORT） */
export const SPEC_ZH: Record<number, string> = SPEC_SHORT;

export interface ReplayPlayer extends Omit<RawPlayer, "specIds"> {
  specs: string[];
  kills: number;
  losses: number;
  killPts: number;
  lossPts: number;
}

const boundDefinitions = Symbol("replayUnitDefinitions");

type Radar = readonly [low: number, high: number, warmupMs: number];
interface ReplaySensors {
  missileBand(ammoId: number): "low" | "high" | undefined;
  radars: ReadonlyMap<number, Radar>;
}

export interface ReplayUnitTrack extends ReplayUnitData {
  radar?: Radar;
  /** 缺失单位也记录已绑定，禁止在另一版本的默认目录里重新查找。 */
  readonly [boundDefinitions]?: { base?: UnitDef; resolved?: UnitDef };
  /** 已映射成沙盘 units.json 的改装覆盖表（modId -> optionId），供 resolveUnit 还原真实改型名/武器/观瞄/装甲 */
  mods?: Record<number, number>;
  /** 击落与坠机动画结束可能相隔数秒。 */
  lossMs?: number;
  despawnMs: number;
  /** 0 = 存活至终局, 1 = 离场且未记战损（含退还）, 2 = 阵亡 */
  deathReason: number;
  /** 沙盘纵坐标，向南为正。 */
  y: Float32Array;
}

export interface ReplayMissileTrack extends Omit<RawMissile, "z" | "terminal"> {
  terminal?: { x: number; y: number; elev: number; reason: number };
  /** 只有可作为独立视野目标的弹体才有高度档。 */
  band?: "low" | "high";
  y: Float32Array;
}

export interface ReplayShot {
  t: number;
  shooterNetId: number;
  /** 0 表示对地射击（使用 gx, gy） */
  targetNetId: number;
  gx: number;
  gy: number;
  weaponSlot: number;
  /** 101 发射消息中的炮口俯仰、方位角，沿用游戏坐标。 */
  pitchDeg?: number;
  yawDeg?: number;
}

export interface ReplaySmoke {
  t: number;
  endT: number;
  x: number;
  y: number;
  r: number;
  unitNetId: number;
  team: 0 | 1;
  /** "unit" = 载具/步兵自身放烟（0xaa）, "arty" = 迫击炮/榴弹炮/火箭炮烟幕弹（0x64） */
  source: "unit" | "arty";
}

export interface ReplaySupply extends Omit<RawSupply, "z"> {
  y: number;
}

export interface SampledSupply {
  supply: ReplaySupply;
  points: number;
}

export interface ReplayKill {
  t: number;
  killerNetId: number;
  victimNetId: number;
  killerClientId: number | null;
  victimClientId: number;
  killerTeam: 0 | 1 | null;
  victimTeam: 0 | 1;
  victimCost: number;
  /** 空中击毁可能早于坠地。此处保留击落位置，x/y 为最终落点。 */
  airborneLoss?: { x: number; y: number; elev: number };
  x: number;
  y: number;
}

export interface ReplayCapEvent {
  t: number;
  capIdx: number;
  /** -1 = 中立, 0 = Alpha, 1 = Bravo */
  owner: -1 | 0 | 1;
}

export interface ReplayBuildingDestroy {
  t: number;
  bldHash: number;
  killerNetId: number;
  x: number;
  y: number;
}

export interface SampledUnitStatus {
  hp: number;
  hpPct: number;
  stressPct: number;
  crit: number;
  ifvSupply: number;
  ifvSupplyTier: IfvSupplyTier;
  flares: number;
  flareTier: DepletionTier;
  ammoEmpty: number;
  ammoTier: DepletionTier;
}

export interface SampledUnit extends SampledUnitStatus {
  track: ReplayUnitTrack;
  x: number;
  y: number;
  elev: number;
  yaw: number;
  inBuilding: boolean;
  inTransport: boolean;
  firing: boolean;
}

export interface SampledShot {
  shot: ReplayShot;
  ax: number;
  ay: number;
  ae: number;
  bx: number;
  by: number;
  be: number;
  team: 0 | 1;
  ageMs: number;
}

export interface SampledMissile {
  track: ReplayMissileTrack;
  x: number;
  y: number;
  elev: number;
  px: number;
  py: number;
  pe: number;
}

export interface ReplayFrame {
  tMs: number;
  units: SampledUnit[];
  missiles: SampledMissile[];
  shots: SampledShot[];
  smokes: ReplaySmoke[];
  supplies: SampledSupply[];
  recentKills: ReplayKill[];
  capOwners: (-1 | 0 | 1)[];
  /** 真正大比分（Victory Points，来自 0x00 0x51 code 13） */
  vp: { alpha: number; bravo: number };
  /** 当前阶段占点领先读条（来自 0x00 0x51 code 12，每阶段清零） */
  phaseTick: { alpha: number; bravo: number };
}

export interface ParsedReplay {
  header: ReplayHeader;
  players: Map<number, ReplayPlayer>;
  units: ReplayUnitTrack[];
  unitByNetId: Map<number, ReplayUnitTrack>;
  missiles: ReplayMissileTrack[];
  shots: ReplayShot[];
  smokes: ReplaySmoke[];
  supplies: ReplaySupply[];
  kills: ReplayKill[];
  capEvents: ReplayCapEvent[];
  capCount: number;
  buildingDestroys: ReplayBuildingDestroy[];
  econ: Map<number, ReplayPlayerEcon>;
  vpScores: ReplayScore[];
  phaseScores: ReplayScore[];
  /** 阶段结算时间点（毫秒），用于时间轴 Phase 刻度线 */
  phaseEndsMs: number[];
  stats: {
    records: number;
    transformFrames: number;
    buildingDestroys: number;
    artySmokes: number;
  };
}

/** 原始轨迹和独立样本都必须显式绑定。缺项不能再去别的目录查同号单位。 */
export function trackDefinitions(catalog: Pick<UnitCatalog, "unitDef" | "resolve">, unitId: number, mods?: Record<number, number>) {
  const base = catalog.unitDef(unitId);
  return { [boundDefinitions]: { base, resolved: base ? catalog.resolve(unitId, mods) : undefined } };
}

export function trackBaseDef(track: ReplayUnitTrack | undefined): UnitDef | undefined {
  return track?.[boundDefinitions]?.base;
}

export function trackUnitDef(track: ReplayUnitTrack | undefined): UnitDef | undefined {
  return track?.[boundDefinitions]?.resolved;
}

/** 地图清单缺少 scene 时，按 Unity 场景名或地图别名匹配。 */
const SCENE_TO_SLUG: Record<string, string> = {
  ignalinapowerplant: "ignalina-powerplant",
  klaipeda: "klaipeda-rift",
  chernyakhovsk: "chernyakhovsky-district",
  kaliningrad: "kaliningrad",
  kadagamilitarybase: "kadaga-military-base",
  jelgava: "jelgavas-pils",
  airbase: "chkalovsk-airbase",
  tallinnharbour: "cold-harbor",
  centralvillage: "dead-center",
  frontiers: "highway-of-death",
  baltiisk: "baltiisk-peninsula",
  coalmountain: "coal-mountain",
  oilrefinery: "oil-rush",
  narva: "snow-castle",
  dam: "the-dam",
  suwalki: "suwalki-gap",
  river: "meandering-river",
  airport: "riga-airport",
  daugavpils: "daugavpils",
  parnu: "bay-of-winds",
  ruda: "ruda-forest",
  coast: "black-coast",
  tallinnfortress: "tallinn-fortress",
  nuclearlenin: "nuclear-lenin",
  leninpowerplant: "nuclear-lenin",
};

/** 根据 metadata.json 匹配沙盘里的地图 slug */
export function matchReplayMap(header: Pick<ReplayHeader, "mapSceneName" | "mapName">, maps: readonly MapEntry[]): MapEntry | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const qScene = norm(header.mapSceneName || "");
  const qName = norm(header.mapName || "");
  const queries = [qScene, qName].filter((q, i, arr) => q.length > 0 && arr.indexOf(q) === i);

  // 绑定会决定坐标系。局部重名不能用来猜地图，多个完整匹配也须一致。
  const matches = maps.filter(m => queries.some(q =>
    norm(m.scene ?? "") === q || norm(m.name) === q || norm(m.slug) === q || SCENE_TO_SLUG[q] === m.slug));
  return matches.length === 1 ? matches[0] : null;
}

function pointInPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi) inside = !inside;
  }
  return inside;
}

// 只声明绑定实际使用的目录能力。
type ReplayCatalog = Pick<UnitCatalog, "unitDef" | "resolve" | "replaySmokeAmmo"> & {
  readonly specs: readonly Pick<Spec, "id" | "shortZh">[];
};

/** 一步解析入口保留传入 header 的时长修正，调用方必须指明解释目录。 */
export async function parseReplayStream(zip: ZipReader, header: ReplayHeader, catalog: ReplayCatalog, mapH: number, caps: Cap[] = []): Promise<ParsedReplay> {
  const raw = await decodeReplayRaw(zip, header);
  header.durationMs = raw.header.durationMs;
  const parsed = bindReplay(raw, catalog, mapH, caps);
  parsed.header = header;
  return parsed;
}

function projectY(z: Float32Array, mapH: number): Float32Array {
  const y = new Float32Array(z.length);
  for (let i = 0; i < z.length; i++) y[i] = mapH - z[i];
  return y;
}

function bindShots(raw: RawReplay, catalog: ReplayCatalog, mapH: number, units: Map<number, ReplayUnitTrack>) {
  const shots: ReplayShot[] = [];
  for (const { t, shooterNetId, targetNetId, gx, gz, weaponSlot, pitchDeg, yawDeg } of raw.shots) {
    const gy = gz === undefined ? 0 : mapH - gz;
    if (targetNetId > 0 || (gx !== 0 && gy !== 0)) shots.push({ t, shooterNetId, targetNetId, gx, gy, weaponSlot, pitchDeg, yawDeg });
  }

  const artillerySmoke = catalog.replaySmokeAmmo(raw.header.clientVersion);
  const smokes: ReplaySmoke[] = [];
  let artySmokes = 0;
  for (const event of raw.smokeEvents) {
    if (event.source === "unit") {
      const def = trackUnitDef(units.get(event.unitNetId));
      smokes.push({
        source: "unit", t: event.t, endT: event.t + 30000,
        unitNetId: event.unitNetId, team: event.team,
        x: event.x, y: mapH - event.z, r: def?.type === "Infantry" ? 30 : 35,
      });
      continue;
    }
    // 炮击烟幕弹按发射时的位置、仰角与目录中的弹速推算落地时刻。
    const { shot, pitchDeg } = event;
    const smSpec = artillerySmoke[shot.weaponSlot];
    if (!smSpec || shot.gz === undefined || shot.gz === mapH) continue;
    const dist = Math.hypot(shot.gx - event.x, shot.gz - event.z);
    const elevDeg = Math.max(15, Math.min(78, pitchDeg > 180 ? 360 - pitchDeg : Math.abs(pitchDeg) || 45));
    const vHoriz = Math.max(45, smSpec.speed * Math.cos((elevDeg * Math.PI) / 180));
    const flightMs = Math.round(Math.max(1500, Math.min(24000, (dist / vHoriz) * 1000)));
    const t = shot.t + flightMs;
    smokes.push({
      source: "arty", t, endT: t + smSpec.durMs,
      unitNetId: shot.shooterNetId, team: event.team,
      x: shot.gx, y: mapH - shot.gz, r: smSpec.r,
    });
    artySmokes++;
  }
  smokes.sort((a, b) => a.t - b.t);
  return { shots, smokes, artySmokes };
}

export function checkReplayProfile(header: ReplayHeader) {
  if (header.modName || header.modVersion) throw new Error("录像声明了独立扩展，缺少匹配的复盘环境，不能沿用站点规则");
}

/** 用所选目录和地图绑定同一份解码数据。只共享只读关键帧，投影、玩家统计和单位查询各自独立。 */
export function bindReplay(raw: RawReplay, catalog: ReplayCatalog, mapH: number,
  caps: readonly Cap[] = [], sensors?: ReplaySensors): ParsedReplay {
  checkReplayProfile(raw.header);
  const { matchStartSec, records, transformFrames, caps: rawCaps, buildingDestroys: rawBldDestroys } = raw;
  const finalDuration = raw.header.durationMs;
  const specNames = new Map(catalog.specs.map(s => [s.id, s.shortZh]));
  const players = new Map<number, ReplayPlayer>();
  for (const [id, { specIds, ...p }] of raw.players) {
    const specs: string[] = [];
    for (const specId of specIds) {
      const name = specNames.get(specId);
      if (name && !specs.includes(name)) specs.push(name);
    }
    players.set(id, { ...p, specs, kills: 0, losses: 0, killPts: 0, lossPts: 0 });
  }

  const kills: ReplayKill[] = [];
  const units: ReplayUnitTrack[] = [];
  const unitByNetId = new Map<number, ReplayUnitTrack>();
  const pendingKills: { track: ReplayUnitTrack; killMs: number }[] = [];

  for (const { z, d4Ms, lastMoveT, deathTimeSec, lost, refunded, ...u } of raw.units) {
    const baseDef = catalog.unitDef(u.unitId);
    const mods = baseDef ? optionIdsToMods(baseDef, u.optionIds) : undefined;
    const definitions = trackDefinitions(catalog, u.unitId, mods);
    const def = definitions[boundDefinitions].resolved;
    const isAir = def?.type === "Plane" || def?.type === "Helicopter";
    let deathReason = 0;
    let despawnMs = finalDuration + 1000;
    let killMs = -1;

    if (lost) {
      // UnitDeaths 记录损失。即使击毁者缺失，也不能把它算作返航。
      deathReason = 2;
      killMs = d4Ms >= 0
        ? Math.max(u.spawnMs, d4Ms - 30000)
        : matchStartSec > 0 && deathTimeSec > 0
          ? Math.max(u.spawnMs, Math.min(finalDuration, Math.round((deathTimeSec - matchStartSec) * 1000)))
          : finalDuration;
      if (isAir) {
        // 飞机/直升机被击落后会继续坠落 2–5 秒再撞地：保留完整坠机动画，裁掉撞地后 25–28 s 的静态残骸
        const impactMs = Math.max(killMs, Math.min(d4Ms >= 0 ? d4Ms : finalDuration, lastMoveT + 250));
        despawnMs = impactMs;
      } else {
        despawnMs = killMs;
      }
    } else if (d4Ms >= 0) {
      // 退还和少量其他移除都不计入战损。沿用清理延时估计离场时刻。
      deathReason = 1;
      const rtbExit = Math.max(d4Ms - 35000, Math.min(d4Ms - 30000, lastMoveT + 300));
      despawnMs = Math.max(u.spawnMs, rtbExit);
    } else if (refunded) {
      // 结算前来不及收到清理包。结算只确认已退还，不能用最后一次移动倒推离场时间。
      deathReason = 1;
      despawnMs = finalDuration;
    }

    const track: ReplayUnitTrack = {
      ...u,
      ...definitions,
      radar: sensors?.radars.get(u.unitId),
      mods,
      cost: u.cost || def?.cost || 0,
      maxHp: u.maxHp || def?.arm?.[0] || u.hpV?.[0] || 0,
      ammoSlots: Math.max(1, def?.weapons?.length ?? 1, u.ammoSlots ?? 0),
      optionIds: [...u.optionIds],
      garrison: u.garrison.map(e => ({ ...e })),
      lossMs: killMs >= 0 ? killMs : undefined,
      despawnMs,
      deathReason,
      y: projectY(z, mapH),
    };
    units.push(track);
    unitByNetId.set(track.netId, track);
    if (killMs >= 0) pendingKills.push({ track, killMs });
  }

  for (const pk of pendingKills) {
    const down = pk.track.despawnMs > pk.killMs ? sampleUnitAt(pk.track, pk.killMs) : null;
    const posAt = sampleUnitAt(pk.track, pk.track.despawnMs) ?? {
      x: pk.track.x[pk.track.x.length - 1] ?? 0,
      y: pk.track.y[pk.track.y.length - 1] ?? 0,
    };
    const kTrack = unitByNetId.get(pk.track.killerNetId);
    const killerClientId = kTrack?.clientId ?? null;
    const killerTeam = kTrack?.team ?? null;
    const victimCost = pk.track.cost;
    kills.push({
      t: pk.killMs,
      killerNetId: pk.track.killerNetId,
      victimNetId: pk.track.netId,
      killerClientId,
      victimClientId: pk.track.clientId,
      killerTeam,
      victimTeam: pk.track.team,
      victimCost,
      airborneLoss: down ? { x: down.x, y: down.y, elev: down.elev } : undefined,
      x: posAt.x,
      y: posAt.y,
    });
    const vPl = players.get(pk.track.clientId);
    if (vPl) {
      vPl.losses++;
      vPl.lossPts += victimCost;
    }
    const kPl = kTrack && kTrack.team !== pk.track.team ? players.get(kTrack.clientId) : undefined;
    if (kPl) {
      kPl.kills++;
      kPl.killPts += victimCost;
    }
  }
  kills.sort((a, b) => a.t - b.t);

  // 自动将 0x00 0x51 code 3 的 zoneId 一对一映射到地图 caps（按占点时刻该玩家地面单位是否在多边形内打分）
  const capEvents: ReplayCapEvent[] = [];
  if (caps.length > 0 && rawCaps.length > 0) {
    const groundByClient = new Map<number, ReplayUnitTrack[]>();
    for (const tr of units) {
      const def = trackUnitDef(tr);
      if (def?.type === "Plane" || def?.type === "Helicopter") continue;
      let arr = groundByClient.get(tr.clientId);
      if (!arr) { arr = []; groundByClient.set(tr.clientId, arr); }
      arr.push(tr);
    }
    const scoresByZone = new Map<number, Float64Array>();
    for (const ev of rawCaps) {
      let row = scoresByZone.get(ev.zoneId);
      if (!row) { row = new Float64Array(caps.length); scoresByZone.set(ev.zoneId, row); }
      const gList = groundByClient.get(ev.clientId);
      if (!gList) continue;
      for (const tr of gList) {
        const s = sampleUnitAt(tr, ev.t);
        if (!s || s.inTransport) continue;
        for (let ci = 0; ci < caps.length; ci++) {
          const cap = caps[ci];
          if (cap.poly.length >= 3 && pointInPoly(s.x, s.y, cap.poly)) {
            row[ci] += 10;
          } else {
            const d = Math.hypot(s.x - cap.c[0], s.y - cap.c[1]);
            if (d < 190) row[ci] += (190 - d) / 190 * 2.5;
          }
        }
      }
    }
    const pairs: { zid: number; ci: number; sc: number }[] = [];
    for (const [zid, row] of scoresByZone) {
      for (let ci = 0; ci < caps.length; ci++) {
        if (row[ci] > 0) pairs.push({ zid, ci, sc: row[ci] });
      }
    }
    pairs.sort((a, b) => b.sc - a.sc);
    const zoneToCap = new Map<number, number>();
    const usedCap = new Set<number>();
    for (const p of pairs) {
      if (zoneToCap.has(p.zid) || usedCap.has(p.ci)) continue;
      zoneToCap.set(p.zid, p.ci);
      usedCap.add(p.ci);
    }
    for (const ev of rawCaps) {
      const ci = zoneToCap.get(ev.zoneId);
      if (ci !== undefined) capEvents.push({ t: ev.t, capIdx: ci, owner: ev.owner });
    }
    capEvents.sort((a, b) => a.t - b.t);
  }

  const missiles = raw.missiles.map(({ z, terminal, ...m }) => ({
    ...m, y: projectY(z, mapH), band: m.ammoId ? sensors?.missileBand(m.ammoId) : undefined,
    terminal: terminal && { x: terminal.x, y: mapH - terminal.z, elev: terminal.elev, reason: terminal.reason },
  }));
  const supplies = raw.supplies.map(({ z, ...s }) => ({ ...s, y: mapH - z }));
  const { shots, smokes, artySmokes } = bindShots(raw, catalog, mapH, unitByNetId);

  // 将 0x00 0x54 建筑摧毁事件（仅带场景 ID 与摧毁者 netId）反查为真实弹着点 (x, y)
  const shotsByShooter = new Map<number, ReplayShot[]>();
  for (const s of shots) {
    let arr = shotsByShooter.get(s.shooterNetId);
    if (!arr) { arr = []; shotsByShooter.set(s.shooterNetId, arr); }
    arr.push(s);
  }
  const buildingDestroys: ReplayBuildingDestroy[] = [];
  for (const ev of rawBldDestroys) {
    let bx = 0, by = 0, found = false;
    const kShots = shotsByShooter.get(ev.killerNetId);
    if (kShots) {
      // 1. 优先取摧毁前 25 s 内最近的对地轰炸/炮击弹着点
      for (let i = kShots.length - 1; i >= 0; i--) {
        const s = kShots[i];
        if (s.t > ev.t + 500) continue;
        if (ev.t - s.t > 25000) break;
        if (s.gx !== 0 && s.gy !== 0) {
          bx = s.gx; by = s.gy; found = true;
          break;
        }
        if (s.targetNetId > 0) {
          const tgt = unitByNetId.get(s.targetNetId);
          const tp = tgt ? sampleUnitAt(tgt, Math.min(ev.t, tgt.despawnMs)) : null;
          if (tp) { bx = tp.x; by = tp.y; found = true; break; }
        }
      }
    }
    if (!found) {
      // 2. 检查摧毁者所属玩家在 ±3 s 内落地的导弹/巡航弹
      const kTrack = unitByNetId.get(ev.killerNetId);
      if (kTrack) {
        for (const m of missiles) {
          if (m.clientId === kTrack.clientId && Math.abs(m.despawnMs - ev.t) <= 3000 && m.x.length > 0) {
            bx = m.x[m.x.length - 1];
            by = m.y[m.y.length - 1];
            found = true;
            break;
          }
        }
        if (!found) {
          const kp = sampleUnitAt(kTrack, ev.t);
          if (kp) { bx = kp.x; by = kp.y; found = true; }
        }
      }
    }
    if (found) {
      buildingDestroys.push({ t: ev.t, bldHash: ev.bldHash, killerNetId: ev.killerNetId, x: bx, y: by });
    }
  }
  buildingDestroys.sort((a, b) => a.t - b.t);

  return {
    header: { ...raw.header },
    players,
    units,
    unitByNetId,
    missiles,
    shots,
    smokes,
    supplies,
    kills,
    capEvents,
    capCount: caps.length,
    buildingDestroys,
    econ: new Map(Array.from(raw.econ, ([id, e]) => [id, { ...e }])),
    vpScores: raw.vpScores.map(s => ({ ...s })),
    phaseScores: raw.phaseScores.map(s => ({ ...s })),
    phaseEndsMs: [...raw.phaseEndsMs],
    stats: { records, transformFrames, buildingDestroys: rawBldDestroys.length, artySmokes },
  };
}

// ---------- O(log K) 时间轴采样 ----------

export function upperBound(arr: Uint32Array, val: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= val) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 按步兵满编人数与当前血量折算班组在场人数 [存活, 满编]。 */
export function squadAliveMen(def: UnitDef | undefined, hp: number, maxHp: number): [number, number] | null {
  if (!def || def.type !== "Infantry" || !def.men || def.men <= 0) return null;
  if (maxHp <= 0) return [def.men, def.men];
  const alive = hp <= 0 ? 0 : Math.min(def.men, Math.max(1, Math.ceil((hp / maxHp) * def.men - 1e-6)));
  return [alive, def.men];
}

/** O(log K) 采样单位在 tMs 时刻的血量、压力、四部件损、随车补给、热诱与弹药耗尽状态。 */
export function sampleUnitStatus(track: ReplayUnitTrack, tMs: number): SampledUnitStatus {
  const maxHp = track.maxHp > 0 ? track.maxHp : 0;
  let hp = maxHp;
  if (track.hpT && track.hpV && track.hpT.length > 0) {
    const hi = upperBound(track.hpT, tMs);
    if (hi > 0) hp = track.hpV[hi - 1];
  }
  const hpPct = maxHp > 0 ? Math.max(0, Math.min(100, (hp / maxHp) * 100)) : 100;

  let stress = 0;
  if (track.stressT && track.stressV && track.stressT.length > 0) {
    const si = upperBound(track.stressT, tMs);
    if (si > 0) stress = track.stressV[si - 1];
  }
  const stressPct = Math.max(0, Math.min(100, stress / 10));

  let crit = 0;
  if (track.critT && track.critV && track.critT.length > 0) {
    const ci = upperBound(track.critT, tMs);
    if (ci > 0) crit = track.critV[ci - 1];
  }

  let ifvSupply = -1;
  let ifvSupplyTier: IfvSupplyTier = 0;
  if (track.ifvSupplyMax && track.ifvSupplyMax > 0) {
    ifvSupply = track.ifvSupplyMax;
    if (track.ifvSupplyT && track.ifvSupplyV && track.ifvSupplyT.length > 0) {
      const vi = upperBound(track.ifvSupplyT, tMs);
      if (vi > 0) ifvSupply = track.ifvSupplyV[vi - 1];
    }
    ifvSupplyTier = ifvSupply <= 0.5 ? 3 : ifvSupply <= track.ifvSupplyMax * 0.3 ? 2 : 1;
  }

  let flares = -1;
  let flareTier: DepletionTier = 0;
  if (track.flareMax && track.flareMax > 0 && track.flareT && track.flareV && track.flareT.length > 0) {
    const fi = upperBound(track.flareT, tMs);
    if (fi > 0) {
      flares = track.flareV[fi - 1];
      const lowCap = Math.max(2, Math.floor(track.flareMax * 0.25));
      flareTier = flares === 0 ? 2 : flares <= lowCap ? 1 : 0;
    }
  }

  let ammoEmpty = 0;
  let ammoTier: DepletionTier = 0;
  if (track.ammoT && track.ammoV && track.ammoT.length > 0) {
    const ai = upperBound(track.ammoT, tMs);
    if (ai > 0) {
      ammoEmpty = track.ammoV[ai - 1];
      if (ammoEmpty > 0) {
        const slots = track.ammoSlots && track.ammoSlots > 0 ? track.ammoSlots : 1;
        ammoTier = ammoEmpty >= slots ? 2 : 1;
      }
    }
  }

  return { hp, hpPct, stressPct, crit, ifvSupply, ifvSupplyTier, flares, flareTier, ammoEmpty, ammoTier };
}

export function sampleUnitAt(track: ReplayUnitTrack, tMs: number): { x: number; y: number; elev: number; yaw: number; inBuilding: boolean; inTransport: boolean } | null {
  if (tMs < track.spawnMs || tMs > track.despawnMs || track.t.length === 0) return null;
  if (track.deathReason === 1 && tMs === track.despawnMs) return null;
  const idx = upperBound(track.t, tMs);
  let x: number, y: number, elev: number, yaw: number;
  if (idx <= 0) {
    x = track.x[0]; y = track.y[0]; elev = track.elev[0]; yaw = track.yaw[0];
  } else if (idx >= track.t.length) {
    const last = track.t.length - 1;
    x = track.x[last]; y = track.y[last]; elev = track.elev[last]; yaw = track.yaw[last];
  } else {
    const i0 = idx - 1;
    const i1 = idx;
    const dt = track.t[i1] - track.t[i0];
    const a = dt > 0 ? Math.min(1, Math.max(0, (tMs - track.t[i0]) / dt)) : 0;
    x = track.x[i0] + (track.x[i1] - track.x[i0]) * a;
    y = track.y[i0] + (track.y[i1] - track.y[i0]) * a;
    elev = track.elev[i0] + (track.elev[i1] - track.elev[i0]) * a;
    let dy = track.yaw[i1] - track.yaw[i0];
    if (dy > Math.PI) dy -= Math.PI * 2;
    else if (dy < -Math.PI) dy += Math.PI * 2;
    yaw = track.yaw[i0] + dy * a;
  }
  let inBuilding = false;
  let inTransport = false;
  for (let i = track.garrison.length - 1; i >= 0; i--) {
    if (track.garrison[i].t <= tMs) {
      inBuilding = track.garrison[i].inBuilding;
      inTransport = track.garrison[i].inTransport;
      break;
    }
  }
  return { x, y, elev, yaw, inBuilding, inTransport };
}

export function sampleReplayFrame(replay: ParsedReplay, tMs: number): ReplayFrame {
  const firingSet = new Set<number>();
  const activeShots: SampledShot[] = [];
  const shotWindow = 1400;

  // 二分定位 [tMs - shotWindow, tMs] 区间内的开火事件
  let lo = 0, hi = replay.shots.length;
  const tStart = Math.max(0, tMs - shotWindow);
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (replay.shots[mid].t < tStart) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < replay.shots.length && replay.shots[i].t <= tMs; i++) {
    const s = replay.shots[i];
    const shooter = replay.unitByNetId.get(s.shooterNetId);
    if (!shooter) continue;
    const sp = sampleUnitAt(shooter, s.t);
    if (!sp) continue;
    let bx = s.gx, by = s.gy, be = sp.elev;
    if (s.targetNetId > 0) {
      const tgt = replay.unitByNetId.get(s.targetNetId);
      const tp = tgt ? sampleUnitAt(tgt, s.t) : null;
      if (!tp) continue;
      bx = tp.x; by = tp.y; be = tp.elev;
    }
    firingSet.add(s.shooterNetId);
    activeShots.push({
      shot: s,
      ax: sp.x, ay: sp.y, ae: sp.elev,
      bx, by, be,
      team: shooter.team,
      ageMs: tMs - s.t,
    });
  }

  const units: SampledUnit[] = [];
  for (const track of replay.units) {
    const s = sampleUnitAt(track, tMs);
    if (!s) continue;
    const st = sampleUnitStatus(track, tMs);
    units.push({
      track,
      x: s.x,
      y: s.y,
      elev: s.elev,
      yaw: s.yaw,
      inBuilding: s.inBuilding,
      inTransport: s.inTransport,
      firing: firingSet.has(track.netId),
      ...st,
    });
  }

  const missiles: SampledMissile[] = [];
  for (const m of replay.missiles) {
    if (tMs < m.spawnMs || tMs > m.despawnMs || m.t.length === 0) continue;
    const idx = upperBound(m.t, tMs);
    let x: number, y: number, elev: number;
    if (idx <= 0) {
      x = m.x[0]; y = m.y[0]; elev = m.elev[0];
    } else if (idx >= m.t.length) {
      const last = m.t.length - 1;
      x = m.x[last]; y = m.y[last]; elev = m.elev[last];
    } else {
      const i0 = idx - 1, i1 = idx;
      const dt = m.t[i1] - m.t[i0];
      const a = dt > 0 ? Math.min(1, Math.max(0, (tMs - m.t[i0]) / dt)) : 0;
      x = m.x[i0] + (m.x[i1] - m.x[i0]) * a;
      y = m.y[i0] + (m.y[i1] - m.y[i0]) * a;
      elev = m.elev[i0] + (m.elev[i1] - m.elev[i0]) * a;
    }
    const prevIdx = Math.max(0, Math.min(m.t.length - 1, idx - 2));
    missiles.push({ track: m, x, y, elev, px: m.x[prevIdx], py: m.y[prevIdx], pe: m.elev[prevIdx] });
  }

  const smokes: ReplaySmoke[] = [];
  for (const sm of replay.smokes) {
    if (sm.t <= tMs && tMs <= sm.endT) smokes.push(sm);
  }

  const supplies: SampledSupply[] = [];
  for (const sp of replay.supplies) {
    if (tMs < sp.spawnMs || tMs > sp.despawnMs) continue;
    let pts = sp.initialPoints;
    if (sp.ptT.length > 0) {
      const idx = upperBound(sp.ptT, tMs);
      pts = sp.ptV[Math.max(0, Math.min(sp.ptV.length - 1, idx - 1))];
    }
    supplies.push({ supply: sp, points: pts });
  }

  const recentKills: ReplayKill[] = [];
  for (const k of replay.kills) {
    if (k.t <= tMs && tMs - k.t <= 5000) recentKills.push(k);
  }

  const capOwners: (-1 | 0 | 1)[] = new Array(replay.capCount).fill(-1);
  for (const ce of replay.capEvents) {
    if (ce.t > tMs) break;
    capOwners[ce.capIdx] = ce.owner;
  }

  let vp = { alpha: 0, bravo: 0 };
  for (let i = replay.vpScores.length - 1; i >= 0; i--) {
    if (replay.vpScores[i].t <= tMs) {
      vp = { alpha: replay.vpScores[i].alpha, bravo: replay.vpScores[i].bravo };
      break;
    }
  }

  let phaseTick = { alpha: 0, bravo: 0 };
  for (let i = replay.phaseScores.length - 1; i >= 0; i--) {
    if (replay.phaseScores[i].t <= tMs) {
      phaseTick = { alpha: replay.phaseScores[i].alpha, bravo: replay.phaseScores[i].bravo };
      break;
    }
  }

  return { tMs, units, missiles, shots: activeShots, smokes, supplies, recentKills, capOwners, vp, phaseTick };
}

/** 采样某玩家在 tMs 时刻的实时可用部署点数与每秒净收入 */
export function samplePlayerEcon(replay: ParsedReplay, clientId: number, tMs: number): { pts: number; inc: number } | null {
  const e = replay.econ.get(clientId);
  if (!e || e.t.length === 0) return null;
  const i = upperBound(e.t, tMs) - 1;
  if (i < 0) return null;
  return { pts: e.pts[i], inc: e.inc[i] };
}

export interface LivePlayerKD {
  kills: number;
  losses: number;
  killPts: number;
  lossPts: number;
  spawned: number;
  exited: number;
  alive: number;
  alivePts: number;
}

export interface LiveKDSummary {
  byTeam: [LivePlayerKD, LivePlayerKD];
  byPlayer: Map<number, LivePlayerKD>;
}

function emptyKD(): LivePlayerKD {
  return { kills: 0, losses: 0, killPts: 0, lossPts: 0, spawned: 0, exited: 0, alive: 0, alivePts: 0 };
}

/** 在场按出动实例计，含搭载中的单位。击落立即扣除，坠机动画可继续播放。 */
function onField(u: ReplayUnitTrack, tMs: number, dead: ReadonlySet<number>): boolean {
  return u.spawnMs <= tMs && tMs < u.despawnMs && !dead.has(u.netId);
}

/** 战报按同一个截止时刻重算，倒拖时间轴也能恢复当时的兵力。 */
export function computeLiveKD(replay: ParsedReplay, tMs: number): LiveKDSummary {
  const byPlayer = new Map<number, LivePlayerKD>();
  for (const id of replay.players.keys()) byPlayer.set(id, emptyKD());
  const byTeam: LiveKDSummary["byTeam"] = [emptyKD(), emptyKD()];
  const dead = new Set<number>();
  for (const k of replay.kills) {
    if (k.t > tMs) break;
    if (dead.has(k.victimNetId)) continue;
    dead.add(k.victimNetId);
    for (const row of [byTeam[k.victimTeam], byPlayer.get(k.victimClientId)]) {
      if (!row) continue;
      row.losses++;
      row.lossPts += k.victimCost;
    }
    if (k.killerTeam === null || k.killerTeam === k.victimTeam) continue;
    const killer = k.killerClientId === null ? undefined : byPlayer.get(k.killerClientId);
    for (const row of [byTeam[k.killerTeam], killer]) {
      if (!row) continue;
      row.kills++;
      row.killPts += k.victimCost;
    }
  }
  for (const u of replay.units) {
    if (u.spawnMs > tMs) continue;
    const active = onField(u, tMs, dead);
    for (const row of [byTeam[u.team], byPlayer.get(u.clientId)]) {
      if (!row) continue;
      row.spawned++;
      if (active) {
        row.alive++;
        row.alivePts += u.cost;
      } else if (u.deathReason === 1 && !dead.has(u.netId)) {
        row.exited++;
      }
    }
  }
  return { byTeam, byPlayer };
}

// ---------- 出勤统计（按兵种与具体改装单位汇总） ----------

export interface SortieRow {
  key: string;
  unitId: number;
  mods?: Record<number, number>;
  team: 0 | 1;
  name: string;
  cat: UnitDef["cat"];
  cost: number;
  count: number;
  alive: number;
  kills: number;
  losses: number;
  killPts: number;
  lossPts: number;
  netIds: number[];
}

export interface SortieSummary {
  byCat: Record<UnitDef["cat"], { alpha: number; bravo: number }>;
  totalAlpha: number;
  totalBravo: number;
  rows: SortieRow[];
}

export function computeSorties(
  replay: ParsedReplay,
  scopeMs: number,
  opts: { cat?: "all" | UnitDef["cat"]; playerId?: number | null; team?: "all" | 0 | 1 } = {},
): SortieSummary {
  const byCat = {} as Record<UnitDef["cat"], { alpha: number; bravo: number }>;
  for (const c of CAT_ORDER) byCat[c] = { alpha: 0, bravo: 0 };
  let totalAlpha = 0;
  let totalBravo = 0;

  // 预汇总每个单位实例在 scopeMs 内的击杀数与击杀点数
  const kCountByNet = new Map<number, number>();
  const kPtsByNet = new Map<number, number>();
  const deadByNet = new Set<number>();
  for (const k of replay.kills) {
    if (k.t > scopeMs) break;
    if (deadByNet.has(k.victimNetId)) continue;
    deadByNet.add(k.victimNetId);
    if (k.killerTeam !== null && k.killerTeam !== k.victimTeam) {
      kCountByNet.set(k.killerNetId, (kCountByNet.get(k.killerNetId) ?? 0) + 1);
      kPtsByNet.set(k.killerNetId, (kPtsByNet.get(k.killerNetId) ?? 0) + k.victimCost);
    }
  }

  const map = new Map<string, SortieRow>();
  for (const tr of replay.units) {
    if (tr.spawnMs > scopeMs) continue;
    if (opts.playerId !== null && opts.playerId !== undefined && tr.clientId !== opts.playerId) continue;
    if (opts.team !== undefined && opts.team !== "all" && tr.team !== opts.team) continue;
    const def = trackUnitDef(tr);
    if (!def) continue;
    if (tr.team === 0) {
      byCat[def.cat].alpha++;
      totalAlpha++;
    } else {
      byCat[def.cat].bravo++;
      totalBravo++;
    }
    if (opts.cat && opts.cat !== "all" && def.cat !== opts.cat) continue;
    const modsKey = tr.mods
      ? Object.entries(tr.mods)
          .sort((a, b) => Number(a[0]) - Number(b[0]))
          .map(([k, v]) => `${k}:${v}`)
          .join(",")
      : "";
    const key = `${tr.team}|${tr.unitId}|${def.name}|${modsKey}`;
    let row = map.get(key);
    if (!row) {
      row = {
        key,
        unitId: tr.unitId,
        mods: tr.mods,
        team: tr.team,
        name: def.name,
        cat: def.cat,
        cost: tr.cost || def.cost,
        count: 0,
        alive: 0,
        kills: 0,
        losses: 0,
        killPts: 0,
        lossPts: 0,
        netIds: [],
      };
      map.set(key, row);
    }
    row.count++;
    if (onField(tr, scopeMs, deadByNet)) row.alive++;
    row.kills += kCountByNet.get(tr.netId) ?? 0;
    row.killPts += kPtsByNet.get(tr.netId) ?? 0;
    if (deadByNet.has(tr.netId)) {
      row.losses++;
      row.lossPts += tr.cost || def.cost;
    }
    row.netIds.push(tr.netId);
  }

  const rows = [...map.values()].sort((a, b) => b.count - a.count || b.killPts - a.killPts || b.cost - a.cost);
  return { byCat, totalAlpha, totalBravo, rows };
}

// ---------- 固定阵营视角：全队真实 3D 探测判定 ----------

/** 点亮查询只依赖驻楼观察位置和建筑轮廓，不依赖渲染对象。 */
export interface ReplayGarrisons {
  garrisonAt(x: number, y: number): {
    canEnterNow: boolean;
    eye: number;
    footprints: readonly RubbleFootprint[];
  } | null;
}

function activeRadar(track: ReplayUnitTrack, tMs: number) {
  const { radar, radarOrders } = track;
  if (!radar || !radarOrders) return;
  for (let i = radarOrders.length - 1; i >= 0; i--) {
    const order = radarOrders[i];
    if (order.t <= tMs) return order.on && tMs - order.t >= radar[2] ? radar : undefined;
  }
}

// 从弹头向上一帧沿线段回溯，只保留当前观测球内连续可见的一段。
function visibleTail(m: SampledMissile, x: number, y: number, z: number, radius: number) {
  const dx = m.x - x, dy = m.y - y, dz = m.elev - z;
  const margin = radius * radius - dx * dx - dy * dy - dz * dz;
  if (margin < 0) return 0;
  const vx = m.px - m.x, vy = m.py - m.y, vz = m.pe - m.elev;
  const a = vx * vx + vy * vy + vz * vz;
  const b = dx * vx + dy * vy + dz * vz;
  if (a + 2 * b <= margin) return 1;
  return (Math.sqrt(b * b + a * margin) - b) / a;
}

export interface TeamSpottingResult {
  /** 敌方弹体 netId → 可绘制的尾迹比例，不能由此点亮射手。 */
  spottedMissiles: Map<number, number>;
  spottedUnits: Set<number>;
  spottedSupplies: Set<number>;
}

/** 点亮与迷雾共用。同帧损失仍能结算目击，之后的坠落只保留动画。 */
export function isReplayObserver(u: SampledUnit, team: 0 | 1, tMs: number) {
  return u.track.team === team && !u.inTransport && (u.track.lossMs === undefined || tMs <= u.track.lossMs);
}

/** 计算 team（0=Alpha / 1=Bravo）在当前帧基于真实 3D 地形/建筑/林地/烟幕与改装观瞄发现的敌方单位、弹体与补给堆 */
export function computeTeamSpotted(
  frame: ReplayFrame,
  team: 0 | 1,
  hf: HeightField,
  scenery: ReplayGarrisons,
): TeamSpottingResult {
  const spottedMissiles = new Map<number, number>();
  const spottedUnits = new Set<number>();
  const spottedSupplies = new Set<number>();

  interface Obs {
    x: number;
    y: number;
    eye: number;
    eyeElevation: number;
    inBuilding: boolean;
    footprints?: readonly RubbleFootprint[];
    vGround: number;
    vLow: number;
    vHigh: number;
  }
  const observers: Obs[] = [];
  for (const u of frame.units) {
    if (!isReplayObserver(u, team, frame.tMs)) continue;
    if (!hf.inside(u.x, u.y)) continue;
    const def = trackUnitDef(u.track);
    if (!def) continue;
    const vg = def.vision[0] || 0;
    const vl = def.vision[1] || 0;
    const vh = def.vision[2] || 0;
    if (vg <= 0 && vl <= 0 && vh <= 0) continue;
    let eye = Math.max(1.8, def.h || 2);
    let footprints: readonly RubbleFootprint[] | undefined;
    const ground = hf.ground(u.x, u.y);
    const alt = Math.max(0, u.elev - ground);
    if (def.type === "Helicopter") {
      eye = helicopterEye(alt, def.h);
    } else if (def.type === "Plane") {
      eye = Math.max(eye, alt);
    } else if (u.inBuilding) {
      const b = scenery.garrisonAt(u.x, u.y);
      if (b) {
        eye = b.canEnterNow ? b.eye : Math.max(eye, 1.6);
        footprints = b.footprints;
      } else {
        eye = Math.max(eye, alt);
      }
    }
    const radar = activeRadar(u.track, frame.tMs);
    observers.push({ x: u.x, y: u.y, eye, eyeElevation: ground + eye, inBuilding: u.inBuilding, footprints, vGround: vg,
      vLow: vl * (radar?.[0] ?? 1), vHigh: vh * (radar?.[1] ?? 1) });
  }
  if (observers.length === 0) return { spottedUnits, spottedSupplies, spottedMissiles };

  // 弹体使用固定高/低空档与 1 倍可见系数，忽略地表、林地和烟幕成本。
  for (const m of frame.missiles ?? []) {
    if (m.track.team === team || !m.track.band || !hf.inside(m.x, m.y)) continue;
    let tail = 0;
    for (const f of observers) {
      const optics = m.track.band === "high" ? f.vHigh : f.vLow;
      if (optics <= 0) continue;
      tail = Math.max(tail, visibleTail(m, f.x, f.y, f.eyeElevation, optics));
      if (tail === 1) break;
    }
    if (tail > 0) spottedMissiles.set(m.track.netId, tail);
  }

  for (const e of frame.units) {
    if (e.track.team === team || e.inTransport) continue;
    if (!hf.inside(e.x, e.y)) continue;
    const def = trackUnitDef(e.track);
    const isPlane = def?.type === "Plane";
    const isHeli = def?.type === "Helicopter";
    const isAir = isPlane || isHeli;
    const alt = Math.max(0, e.elev - hf.ground(e.x, e.y));
    let eyeE = isHeli ? helicopterEye(alt, def.h) : isPlane ? Math.max(60, alt) : Math.max(1.8, def?.h ?? 2);
    let eFootprints: readonly RubbleFootprint[] | undefined;
    if (!isAir && e.inBuilding) {
      const b = scenery.garrisonAt(e.x, e.y);
      if (b) {
        eyeE = b.canEnterNow ? b.eye : Math.max(eyeE, 1.6);
        eFootprints = b.footprints;
      }
    }
    const visibility = targetVisibility(hf, e.x, e.y, def?.stealth ?? 1, isAir, e.inBuilding, e.firing);

    for (const f of observers) {
      const optics = isPlane ? planeOptics(f.vLow, f.vHigh, alt) : isHeli ? f.vLow : f.vGround;
      if (optics <= 0) continue;
      const dist = Math.hypot(e.x - f.x, e.y - f.y);
      const maxR = detectionRange(hf.rules, optics, visibility);
      if (dist > maxR) continue;
      const los = hf.lineOfSight([f.x, f.y], [e.x, e.y], f.eye, eyeE, {
        clearA: f.inBuilding ? hf.rules.selfClearance : hf.rules.openClearance,
        clearB: e.inBuilding ? hf.rules.selfClearance : hf.rules.openClearance,
        ignoreA: f.footprints,
        ignoreB: eFootprints,
        ignoreForest: isPlane,
      });
      if (los.visible && los.requiredOptics <= maxR) {
        spottedUnits.add(e.track.netId);
        break;
      }
    }
  }

  for (const sp of frame.supplies) {
    const s = sp.supply;
    if (s.team === team) continue;
    if (!hf.inside(s.x, s.y)) continue;
    for (const f of observers) {
      if (f.vGround <= 0) continue;
      const dist = Math.hypot(s.x - f.x, s.y - f.y);
      const maxR = detectionRange(hf.rules, f.vGround, 1);
      if (dist > maxR) continue;
      const los = hf.lineOfSight([f.x, f.y], [s.x, s.y], f.eye, 1.8, {
        clearA: f.inBuilding ? hf.rules.selfClearance : hf.rules.openClearance,
        clearB: hf.rules.openClearance,
        ignoreA: f.footprints,
      });
      if (los.visible && los.requiredOptics <= maxR) {
        spottedSupplies.add(s.netId);
        break;
      }
    }
  }

  return { spottedUnits, spottedSupplies, spottedMissiles };
}
