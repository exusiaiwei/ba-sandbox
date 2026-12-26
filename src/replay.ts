// 《断箭》1.3+ .replay.zip 二进制流解析器、时间轴采样与战报统计。
// 协议由 GameAssembly.dll / GalaxyCoreCommon + fight_*.replay.zip 实测验证。
import { FOREST, MIN_DETECT_DIST, type HeightField, type RubbleFootprint } from "./heightfield";
import { helicopterEye } from "./helicopter";
import type { Cap, MapEntry } from "./maps";
import type { Scenery } from "./scenery";
import { CAT_ORDER, optionIdsToMods, replayUnitData, resolveUnit, SPEC_SHORT, unitDef, type UnitDef } from "./units";
import {
  activeRadar, FA_CREW, faConquestScores, faEquipment, faOptics, faOwnEvents, faSpotRange, faZoneWeights,
  flashAt, lastAt, recordFaShot, validFaMatch, type FaMatchRecord, type FaUnitState, type FreedomArrowRules,
} from "./replay-mechanics";
import { ZipReader } from "./zip";

export interface ReplayHeader {
  clientVersion?: string;
  fightId: number;
  mapSceneName: string;
  mapName: string;
  mapId: number;
  durationMs: number;
  savedUtc: string;
  lobbyType: string;
  winnerTeam: number;
  eloLow: number;
  eloHigh: number;
  /** ArrowReplay / Freedom Arrow 模组录制器标识（原版回放为空） */
  recorder?: string;
  recorderVersion?: string;
  recordingGameVersion?: string;
  scenarioName?: string;
  isFreedomArrow?: boolean;
  partialRecording?: boolean;
  faMatch?: FaMatchRecord;
}

/** 游戏内全部可玩专精 ID → 规范中文简写（统一复用 units.ts 的 SPEC_SHORT） */
export const SPEC_ZH: Record<number, string> = SPEC_SHORT;

export interface ReplayPlayer {
  id: number;
  name: string;
  /** 0 = Alpha, 1 = Bravo */
  team: 0 | 1;
  country: string;
  slotIdx: number;
  elo: number;
  specs: string[];
  unitsSpawned: number;
  kills: number;
  losses: number;
  killPts: number;
  lossPts: number;
}

export interface GarrisonEvent {
  t: number;
  inBuilding: boolean;
  inTransport: boolean;
}

export interface ReplayUnitTrack {
  fa?: FaUnitState;
  netId: number;
  unitId: number;
  /** 回放原始武器/装备改装选项 ID 列表（来自 replay_model.json Details.UnitInfos.Options 或 0xd2 cdata） */
  optionIds: number[];
  /** 已映射成沙盘 units.json 的改装覆盖表（modId -> optionId），供 resolveUnit 还原真实改型名/武器/观瞄/装甲 */
  mods?: Record<number, number>;
  clientId: number;
  team: 0 | 1;
  cost: number;
  maxHp: number;
  spawnMs: number;
  despawnMs: number;
  /** 0 = 存活至终局, 1 = 离场且未记战损（含退还）, 2 = 阵亡 */
  deathReason: number;
  killerNetId: number;
  /** 紧凑关键帧（沙盘坐标：x 向东, y = H - z 向南, elev = 世界高度, yaw = 沙盘绕 Y 朝向） */
  t: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  elev: Float32Array;
  yaw: Float32Array;
  garrison: GarrisonEvent[];
  /** 实时生命值关键帧（来自 0xdd 属性块 key=1 float32） */
  hpT?: Uint32Array;
  hpV?: Float32Array;
  /** 实时压力值关键帧（来自 0xdd 属性块 key=5 float32，满值 1000） */
  stressT?: Uint32Array;
  stressV?: Float32Array;
  /** 四部件损伤关键帧（来自 0x02 0x18 JSON，按 2-bit 打包：火控 | 装填<<2 | 观瞄<<4 | 机动<<6） */
  critT?: Uint32Array;
  critV?: Uint8Array;
  /** 步战车/装甲车随车步兵补给池容量与实时余量关键帧（来自 0xdd 属性块 key=8 float32） */
  ifvSupplyMax?: number;
  ifvSupplyT?: Uint32Array;
  ifvSupplyV?: Float32Array;
  /** 飞机/直升机热诱满载发数与实时余量关键帧（来自 0x02 0xaa ability=2） */
  flareMax?: number;
  flareT?: Uint32Array;
  flareV?: Uint16Array;
  /** 武器弹药槽总数与实时打空种数关键帧（来自开火 fn9 与 0xd1 code=181 补给回弹） */
  ammoSlots?: number;
  ammoT?: Uint32Array;
  ammoV?: Uint8Array;
}

export interface ReplayMissileTrack {
  netId: number;
  clientId: number;
  team: 0 | 1;
  spawnMs: number;
  despawnMs: number;
  t: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  elev: Float32Array;
}

export interface ReplayShot {
  t: number;
  shooterNetId: number;
  /** 0 表示对地射击（使用 gx, gy） */
  targetNetId: number;
  gx: number;
  gy: number;
  weaponSlot: number;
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

export interface ReplaySupply {
  netId: number;
  clientId: number;
  team: 0 | 1;
  spawnMs: number;
  despawnMs: number;
  /** 2 = 被摧毁, 其它 = 耗尽/收回或存至终局 */
  despawnReason: number;
  x: number;
  y: number;
  elev: number;
  initialPoints: number;
  /** 实时剩余补给点变化关键帧（来自 0xdd 同步包） */
  ptT: Uint32Array;
  ptV: Float32Array;
}

export interface SampledSupply {
  supply: ReplaySupply;
  points: number;
}

export interface ReplayKill {
  /** FA 的场景、友伤、自毁与无来源损失只呈现事件，不计入敌对阵营 K/D。 */
  unscored?: boolean;
  t: number;
  killerNetId: number;
  victimNetId: number;
  killerClientId: number | null;
  victimClientId: number;
  killerTeam: 0 | 1 | null;
  victimTeam: 0 | 1;
  victimCost: number;
  x: number;
  y: number;
}

export interface ReplayCapEvent {
  t: number;
  capIdx: number;
  /** -1 = 中立, 0 = Alpha, 1 = Bravo */
  owner: -1 | 0 | 1;
}

export interface ReplayScore {
  t: number;
  alpha: number;
  bravo: number;
}

export interface ReplayBuildingDestroy {
  t: number;
  bldHash: number;
  killerNetId: number;
  x: number;
  y: number;
}

export interface ReplayPlayerEcon {
  t: Uint32Array;
  /** 可用部署点数 */
  pts: Float32Array;
  /** 每秒净收入 */
  inc: Float32Array;
}

export type CritLevel = 0 | 1 | 2;
export type CritParts = [CritLevel, CritLevel, CritLevel, CritLevel];
/** 随车步兵补给档位：0 无随车补给 / 1 绿(充足) / 2 黄(快吃完 ≤30%) / 3 红(吃空) */
export type IfvSupplyTier = 0 | 1 | 2 | 3;
/** 热诱 / 弹药预警档位：0 充足(隐藏) / 1 黄(偏低或部分打光) / 2 红(打光) */
export type DepletionTier = 0 | 1 | 2;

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
  fa?: FreedomArrowRules;
  units: SampledUnit[];
  missiles: SampledMissile[];
  shots: SampledShot[];
  smokes: ReplaySmoke[];
  supplies: SampledSupply[];
  recentKills: ReplayKill[];
  capOwners: (-1 | 0 | 1)[];
  /** 原版 Victory Points 或 FA 征服积分。 */
  vp: { alpha: number; bravo: number };
  /** 当前阶段占点领先读条（来自 0x00 0x51 code 12，每阶段清零） */
  phaseTick: { alpha: number; bravo: number };
}

export interface ParsedReplay {
  fa?: FreedomArrowRules;
  /** FA 计时器开始，征服模式再加实际部署时长。中途录制可能没有此事件。 */
  battleStartMs?: number;
  conquest?: { durationSeconds: number; finalRecorded: boolean; canEstimate: boolean };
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
  /** 剧本的实际区域 UID。地图画点只使用能与标准地图多边形对应的索引。 */
  faZones?: { id: number; mapIndex?: number }[];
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

const resolvedTrackCache = new WeakMap<ReplayUnitTrack, UnitDef | null>();

/** 解析回放单位的真实改装后属性（带 WeakMap 缓存，60fps 零额外分配） */
export function trackUnitDef(track: ReplayUnitTrack | undefined): UnitDef | undefined {
  if (!track) return undefined;
  const cached = resolvedTrackCache.get(track);
  if (cached !== undefined) return cached ?? undefined;
  const base = unitDef(track.unitId);
  if (!base) return undefined;
  const res = resolveUnit(base, track.mods);
  resolvedTrackCache.set(track, res);
  return res;
}

// ---------- 二进制 & Protobuf 工具 ----------

function readVarint(buf: Uint8Array, pos: number): [number, number] {
  let val = 0;
  let mult = 1;
  while (pos < buf.length) {
    const b = buf[pos++];
    val += (b & 0x7f) * mult;
    if ((b & 0x80) === 0) return [val, pos];
    mult *= 128;
    if (mult > 2 ** 53) {
      // 跳过超高位 64-bit varint（如负 int64 建筑 ID）
      while (pos < buf.length && (buf[pos++] & 0x80) !== 0) { /* skip */ }
      return [val, pos];
    }
  }
  return [val, pos];
}

function zigzag(v: number): number {
  return (v >>> 1) ^ -(v & 1);
}

interface ProtoField {
  fn: number;
  wt: number;
  v?: number;
  f?: number;
  b?: Uint8Array;
}

function parseProto(buf: Uint8Array, start = 0, end = buf.length): ProtoField[] {
  const out: ProtoField[] = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = start;
  while (pos < end) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (wt === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      out.push({ fn, wt, v });
    } else if (wt === 2) {
      const [ln, p2] = readVarint(buf, pos);
      pos = p2;
      if (pos + ln > end) break;
      out.push({ fn, wt, b: buf.subarray(pos, pos + ln) });
      pos += ln;
    } else if (wt === 5) {
      if (pos + 4 > end) break;
      out.push({ fn, wt, f: dv.getFloat32(pos, true) });
      pos += 4;
    } else if (wt === 1) {
      if (pos + 8 > end) break;
      pos += 8;
    } else {
      break;
    }
  }
  return out;
}

function quatYaw(qx: number, qy: number, qz: number, qw: number): number {
  const siny = 2 * (qw * qy + qx * qz);
  const cosy = 1 - 2 * (qy * qy + qz * qz);
  // 游戏左手系绕 Y 的旋转镜像到沙盘坐标系方向相反
  return -Math.atan2(siny, cosy);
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
export function matchReplayMap(header: Pick<ReplayHeader, "mapSceneName" | "mapName">, maps: MapEntry[]): MapEntry | null {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const qScene = norm(header.mapSceneName || "");
  const qName = norm(header.mapName || "");
  const queries = [qScene, qName].filter((q, i, arr) => q.length > 0 && arr.indexOf(q) === i);

  // 1. 优先精确匹配 scene 字段或内置场景兜底表
  for (const q of queries) {
    const byScene = maps.find((m) => {
      const sc = norm(m.scene ?? "");
      return sc.length > 0 && sc === q;
    });
    if (byScene) return byScene;
    const mappedSlug = SCENE_TO_SLUG[q];
    if (mappedSlug) {
      const byTable = maps.find((m) => m.slug === mappedSlug);
      if (byTable) return byTable;
    }
  }

  // 2. 精确匹配英文名 / slug
  for (const q of queries) {
    const exact = maps.find((m) => norm(m.name) === q || norm(m.slug) === q);
    if (exact) return exact;
  }

  // 3. 安全子串兜底（禁止空串参与 includes，防止 scene 缺失时误命中 maps[0]）
  for (const q of queries) {
    if (q.length < 3) continue;
    const partial = maps.find((m) => {
      const nm = norm(m.name);
      const sc = norm(m.scene ?? "");
      return nm.includes(q) || (sc.length >= 3 && (sc.includes(q) || q.includes(sc)));
    });
    if (partial) return partial;
  }
  return null;
}

interface RawMeta {
  fightId?: number;
  mapId?: number;
  mapName?: string;
  mapSceneName?: string;
  matchDurationSeconds?: number;
  savedUtc?: string;
  lobbyType?: string;
  aaRecorder?: string;
  aaVersion?: string;
  aaGame?: string;
  scenarioName?: string;
  modName?: string;
  aaStart?: string;
  aaEnd?: boolean;
}

interface RawPlayers {
  players?: { id: number; name: string; teamSide: string; slotIdx: number; country: string }[];
}

interface RawModel {
  ClientVersion?: string;
  ScenarioName?: string;
  Id?: number;
  MapId?: number;
  Duration?: number;
  WinnerTeam?: number;
  EloLow?: number;
  EloHigh?: number;
  TeamMatchPoints?: string;
  ClientAlphaIds?: number[];
  ClientBravoIds?: number[];
  ClientNames?: string[];
  Summary?: {
    Participants?: {
      Id: number;
      Name?: string;
      TeamSide?: number;
      Country?: number | string;
      IsBot?: boolean;
      Specs?: string;
      OldRating?: number;
    }[];
  };
  Details?: {
    UnitInfos?: { UnitId: number; Cost: number; Options?: number[] }[];
    Units?: Record<string, { NetId: number; InfoIndex: number; ClientId: number }>;
    UnitDeaths?: { Time: number; KillerNetId: number; VictimNetId: number }[];
    FightStatistic?: { Data?: Record<string, { UnitData?: Record<string, { WasRefunded?: boolean }> }> };
  };
}

/** 版本后缀或模组名优先。旧 ArrowReplay 才使用卡组与单位特征，避免误判原版自定义场景。 */
export function isFreedomArrowReplay(meta: RawMeta, model: RawModel): boolean {
  const faName = /\bfreedom[ _-]*arrow(?:replay)?\b|自由之箭/i;
  if (faName.test(meta.modName ?? "") || meta.modName?.trim().toUpperCase() === "FA" || faName.test(meta.aaRecorder ?? "")) return true;
  if (/(?:^|[._-])fa(?:[._-]|\d|$)/i.test(meta.aaVersion ?? "")) return true;
  if (meta.aaRecorder?.trim().toLowerCase() !== "arrowreplay") return false;
  const scenario = meta.scenarioName || model.ScenarioName || "";
  if (faName.test(scenario) || /^\[FA\]/i.test(scenario.trim())) return true;
  for (const p of model.Summary?.Participants ?? []) {
    const country = Number(p.Country);
    if (decodeBase64Bytes(p.Specs).some(id =>
      (country === 2 && id === 23) || (country === 4 && ((id >= 17 && id <= 21) || id === 70)) ||
      (country === 5 && (id === 24 || id === 25 || id === 80)))) return true;
  }
  const faUnitIds = new Set<number>();
  for (const { UnitId: id } of model.Details?.UnitInfos ?? []) {
    if ((id >= 901 && id <= 1447) || (id >= 6000 && id <= 6027) || (id >= 7000 && id <= 7053)) faUnitIds.add(id);
  }
  return faUnitIds.size >= 2;
}

function decodeBase64Bytes(s: string | undefined): Uint8Array {
  if (!s) return new Uint8Array(0);
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

/** 第一阶段：快速读出回放头信息（用于自动切换对应地图后再解全流） */
export async function peekReplayZip(buf: ArrayBuffer): Promise<{ zip: ZipReader; header: ReplayHeader }> {
  const zip = new ZipReader(new Uint8Array(buf));
  const meta = zip.has("metadata.json") ? await zip.readJSON<RawMeta>("metadata.json") : {};
  const model = zip.has("replay_model.json") ? await zip.readJSON<RawModel>("replay_model.json") : {};
  const fightId = meta.fightId ?? model.Id ?? 0;
  let faMatch: FaMatchRecord | undefined;
  if (zip.has("freedom-arrow/match.json")) {
    // 附加结算文件可能随中断录制损坏，此时仍可按元数据识别并播放主流。
    const record = await zip.readJSON<FaMatchRecord>("freedom-arrow/match.json").catch(() => null);
    if (validFaMatch(record, fightId)) faMatch = record;
  }
  const isFreedomArrow = !!faMatch || isFreedomArrowReplay(meta, model);
  const header: ReplayHeader = {
    clientVersion: model.ClientVersion,
    fightId,
    mapSceneName: meta.mapSceneName ?? meta.mapName ?? "",
    mapName: meta.mapName ?? meta.mapSceneName ?? "",
    mapId: meta.mapId ?? model.MapId ?? 0,
    durationMs: Math.round(((meta.matchDurationSeconds ?? model.Duration ?? 0) as number) * 1000),
    savedUtc: meta.savedUtc ?? "",
    lobbyType: meta.lobbyType ?? "",
    winnerTeam: model.WinnerTeam ?? -1,
    eloLow: Math.round(model.EloLow ?? 0),
    eloHigh: Math.round(model.EloHigh ?? 0),
    recorder: meta.aaRecorder,
    recorderVersion: meta.aaVersion,
    recordingGameVersion: meta.aaGame,
    scenarioName: meta.scenarioName ?? (isFreedomArrow ? model.ScenarioName : undefined),
    isFreedomArrow,
    ...(faMatch && { faMatch }),
    ...(isFreedomArrow && (meta.aaStart === "InProcess" || meta.aaEnd === false) && { partialRecording: true }),
  };
  return { zip, header };
}

/** 回放标题附近显示的来源标签：识别 Freedom Arrow / ArrowReplay 模组录制包。 */
export function replaySourceLabel(header: Pick<ReplayHeader, "isFreedomArrow" | "recorder" | "recorderVersion">): string {
  if (header.isFreedomArrow) return `Freedom Arrow${header.recorderVersion ? ` ${header.recorderVersion}` : ""}`;
  return header.recorder && header.recorder !== "ArrowReplay" ? header.recorder : "";
}

interface MutableUnit {
  fa?: FaUnitState;
  netId: number;
  unitId: number;
  optionIds: number[];
  clientId: number;
  team: 0 | 1;
  cost: number;
  maxHp: number;
  spawnMs: number;
  /** 0xd4 实体回收包到达时间（游戏服务端在阵亡/RTB 后固定延迟 30 s 才发送 0xd4） */
  d4Ms: number;
  /** 单位最后一次产生实际位移（> 0.8 m）的时刻，用于精确裁掉击落残骸/RTB 卡边停滞 */
  lastMoveT: number;
  deathReason: number;
  killerNetId: number;
  deathTimeSec: number;
  px: number;
  py: number;
  pz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  lastT: number;
  lastX: number;
  lastY: number;
  lastElev: number;
  lastYaw: number;
  ts: number[];
  xs: number[];
  ys: number[];
  es: number[];
  yaws: number[];
  garrison: GarrisonEvent[];
  hpT: number[];
  hpV: number[];
  stressT: number[];
  stressV: number[];
  critT: number[];
  critV: number[];
  ifvSupplyMax: number;
  ifvSupplyT: number[];
  ifvSupplyV: number[];
  flareMax: number;
  flareT: number[];
  flareV: number[];
  ammoRem: Map<number, number>;
  ammoT: number[];
  ammoV: number[];
}

interface MutableMissile {
  netId: number;
  clientId: number;
  team: 0 | 1;
  spawnMs: number;
  despawnMs: number;
  px: number;
  py: number;
  pz: number;
  ts: number[];
  xs: number[];
  ys: number[];
  es: number[];
}

interface MutableSupply {
  netId: number;
  clientId: number;
  team: 0 | 1;
  spawnMs: number;
  despawnMs: number;
  despawnReason: number;
  x: number;
  y: number;
  elev: number;
  initialPoints: number;
  ptT: number[];
  ptV: number[];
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

/** 第二阶段：完整解码 stream/session.bin，按当前地图高度 mapH 将 Unity (x, z) 转换为沙盘 (x, mapH - z) */
export async function parseReplayStream(zip: ZipReader, header: ReplayHeader, mapH: number, caps: Cap[] = []): Promise<ParsedReplay> {
  const { defs, artillerySmoke, mechanics: fa, specs } = await replayUnitData(header.isFreedomArrow === true, header.clientVersion);
  const playersJson = zip.has("players.json") ? await zip.readJSON<RawPlayers>("players.json") : {};
  const model = zip.has("replay_model.json") ? await zip.readJSON<RawModel>("replay_model.json") : {};
  const sb = await zip.readBytes("stream/session.bin");

  const players = new Map<number, ReplayPlayer>();
  for (const p of playersJson.players ?? []) {
    const team: 0 | 1 = p.teamSide === "Bravo" ? 1 : 0;
    players.set(p.id, {
      id: p.id,
      name: p.name,
      team,
      country: p.country,
      slotIdx: p.slotIdx,
      elo: 0,
      specs: [],
      unitsSpawned: 0,
      kills: 0,
      losses: 0,
      killPts: 0,
      lossPts: 0,
    });
  }
  // 兜底：若 players.json 缺失则从 replay_model.json 补齐
  if (players.size === 0) {
    const alphas = model.ClientAlphaIds ?? [];
    const bravos = model.ClientBravoIds ?? [];
    const names = model.ClientNames ?? [];
    alphas.forEach((id, i) =>
      players.set(id, { id, name: names[i] ?? `Alpha ${i + 1}`, team: 0, country: "", slotIdx: i, elo: 0, specs: [], unitsSpawned: 0, kills: 0, losses: 0, killPts: 0, lossPts: 0 }));
    bravos.forEach((id, i) =>
      players.set(id, { id, name: names[alphas.length + i] ?? `Bravo ${i + 1}`, team: 1, country: "", slotIdx: i, elo: 0, specs: [], unitsSpawned: 0, kills: 0, losses: 0, killPts: 0, lossPts: 0 }));
  }
  // 从 Summary.Participants 补全精确 Elo 与卡组双专精
  for (const part of model.Summary?.Participants ?? []) {
    const pl = players.get(part.Id);
    if (!pl) continue;
    if (part.OldRating) pl.elo = Math.round(part.OldRating);
    const spBytes = decodeBase64Bytes(part.Specs);
    const spNames: string[] = [];
    for (const id of spBytes) {
      const zh = SPEC_ZH[id];
      if (zh && !spNames.includes(zh)) spNames.push(zh);
    }
    pl.specs = spNames;
  }
  // ArrowReplay / Freedom Arrow 录制包常没有 players.json，Participants 也包含负 ID 的 AI。
  // 仅在识别到 FA 录制器时补建这些玩家、国家与新增专精，原版回放保持上面的原始路径。
  if (fa) {
    const specNames = new Map(specs.map(s => [s.id, s.shortZh]));
    const countryLabel = (c: number | string | undefined): string => {
      const code = typeof c === "number" ? c : /^\d+$/.test(String(c ?? "").trim()) ? Number(c) : NaN;
      if (code === 1) return "俄罗斯";
      if (code === 2) return "美国";
      if (code === 4) return "中国";
      if (code === 5) return "欧洲预览";
      return typeof c === "string" ? c : "";
    };
    for (const part of model.Summary?.Participants ?? []) {
      let pl = players.get(part.Id);
      if (!pl) {
        const team: 0 | 1 = part.TeamSide === 1 ? 1 : 0;
        pl = {
          id: part.Id,
          name: part.Name ?? `Player ${part.Id}`,
          team,
          country: countryLabel(part.Country),
          slotIdx: [...players.values()].filter((p) => p.team === team).length,
          elo: 0,
          specs: [],
          unitsSpawned: 0,
          kills: 0,
          losses: 0,
          killPts: 0,
          lossPts: 0,
        };
        players.set(part.Id, pl);
      } else if (part.Name && /^(Alpha|Bravo) \d+$/.test(pl.name)) {
        pl.name = part.Name;
      }
      if (part.TeamSide === 0 || part.TeamSide === 1) pl.team = part.TeamSide;
      if (!pl.country) pl.country = countryLabel(part.Country);
      if (part.OldRating) pl.elo = Math.round(part.OldRating);
      const spNames: string[] = [];
      for (const id of decodeBase64Bytes(part.Specs)) {
        const zh = specNames.get(id);
        if (zh && !spNames.includes(zh)) spNames.push(zh);
      }
      pl.specs = spNames;
    }
  }
  const unitInfos = model.Details?.UnitInfos ?? [];
  const detailUnits = model.Details?.Units ?? {};
  const deathByVictim = new Map<number, { killerNetId: number; timeSec: number }>();
  for (const d of model.Details?.UnitDeaths ?? []) {
    deathByVictim.set(d.VictimNetId, { killerNetId: d.KillerNetId, timeSec: d.Time });
  }

  const teamOf = (clientId: number): 0 | 1 => players.get(clientId)?.team ?? 0;
  const faOwner = (id: number) => players.has(id) || id >= 1000 ? id : -id;

  const unitsMap = new Map<number, MutableUnit>();
  const missilesMap = new Map<number, MutableMissile>();
  const suppliesMap = new Map<number, MutableSupply>();
  const lastSmokeByUnit = new Map<number, { t: number; x: number; y: number; count: number }>();
  const shots: ReplayShot[] = [];
  const smokes: ReplaySmoke[] = [];
  const kills: ReplayKill[] = [];
  let vpScores: ReplayScore[] = [{ t: 0, alpha: 0, bravo: 0 }];
  const phaseScores: ReplayScore[] = [];
  const rawCaps: { t: number; zoneId: number; owner: -1 | 0 | 1; clientId: number }[] = [];
  const rawBldDestroys: { t: number; bldHash: number; killerNetId: number }[] = [];
  const seenBldHashes = new Set<number>();
  const econMut = new Map<number, { t: number[]; pts: number[]; inc: number[] }>();

  const td = new TextDecoder();
  let pos = 0;
  const n = sb.length;
  let records = 0;
  let transformFrames = 0;
  let artySmokes = 0;
  let maxT = header.durationMs;
  let waitingForBattle = false;
  let battleStartMs: number | undefined;
  let durationSeconds = 0;
  let nativeDuration = 0;
  const zoneIds = new Set<number>();
  const zoneTeams = new Map<number, 0 | 1>();

  // FA 联机剧本的 Team ID 并不固定。GameMode 消息 4 同步场景据点 UID 和 TeamSide。
  const readZoneSetup = (payload: Uint8Array, t: number) => {
    const ownership = new Map<number, number>();
    for (const field of parseProto(payload)) {
      if (!field.b) continue;
      const entry = parseProto(field.b);
      const id = entry.find(f => f.fn === 1)?.v;
      if (id === undefined) continue;
      if (field.fn === 1) {
        zoneIds.add(id);
        const zone = entry.find(f => f.fn === 2)?.b;
        const owner = zone && parseProto(zone).find(f => f.fn === 2)?.v;
        if (owner !== undefined) ownership.set(id, owner);
      }
      if (field.fn === 2) {
        const side = entry.find(f => f.fn === 2)?.v;
        if (side === 0 || side === 1) zoneTeams.set(id, side);
      }
    }
    for (const [zoneId, teamId] of ownership) {
      const owner = zoneTeams.get(teamId);
      if (owner !== undefined) rawCaps.push({ t, zoneId, owner, clientId: 0 });
    }
  };

  const readFaSetup = (code: number, payload: Uint8Array, t: number) => {
    if (code === 4) readZoneSetup(payload, t);
    if (code === 1) {
      const mode = parseProto(payload).find(f => f.fn === 2)?.b;
      if (mode) nativeDuration = parseProto(mode).find(f => f.fn === 1)?.v ?? 0;
    }
  };

  const pushUnitKf = (u: MutableUnit, tMs: number, force = false) => {
    const sx = u.px;
    const sy = mapH - u.pz;
    const elev = u.py;
    const yaw = quatYaw(u.qx, u.qy, u.qz, u.qw);
    if (!force && u.ts.length > 0) {
      const dt = tMs - u.lastT;
      const dist = Math.hypot(sx - u.lastX, sy - u.lastY);
      const de = Math.abs(elev - u.lastElev);
      // 服务端对车辆/步兵/直升机按 1 Hz（~1000 ms）发真实位移，中间穿插大量坐标未变的快照/转向心跳（d = 0）；
      // 必须忽略无位移包，否则会在 1 Hz 间隔内插入假静止关键帧，导致单位反复「急停→瞬移」卡顿。
      if (dist < 0.15 && de < 0.15) return;
      if (dt < 35) return;
      u.lastMoveT = tMs;
      // 仅在真正静止停顿（> 1.6 s 无位移）后重新起步时，在起步前 ~1 秒补保位帧避免提前漂移；
      // 若单步瞬移 > 120 m（如步兵乘载具下车），紧贴落点前 1 ms 切入，避免跨图拉丝。
      if (dt > 1600) {
        const holdT = dist > 120 ? Math.max(u.lastT + 1, tMs - 1) : Math.max(u.lastT + 1, tMs - 1000);
        if (holdT > u.lastT && holdT < tMs) {
          u.ts.push(holdT);
          u.xs.push(u.lastX);
          u.ys.push(u.lastY);
          u.es.push(u.lastElev);
          u.yaws.push(u.lastYaw);
        }
      }
    } else if (u.ts.length === 0) {
      u.lastMoveT = tMs;
    }
    u.lastT = tMs;
    u.lastX = sx;
    u.lastY = sy;
    u.lastElev = elev;
    u.lastYaw = yaw;
    u.ts.push(tMs);
    u.xs.push(sx);
    u.ys.push(sy);
    u.es.push(elev);
    u.yaws.push(yaw);
  };

  const recordAmmo = (u: MutableUnit | undefined, tMs: number, ammoId: number, rem: number) => {
    if (!u || !ammoId) return;
    const clamped = Math.max(0, rem);
    if (u.ammoRem.get(ammoId) === clamped) return;
    u.ammoRem.set(ammoId, clamped);
    let empty = 0;
    for (const v of u.ammoRem.values()) if (v === 0) empty++;
    const capped = Math.min(255, empty);
    const prev = u.ammoV.length ? u.ammoV[u.ammoV.length - 1] : 0;
    if (capped !== prev) {
      u.ammoT.push(tMs);
      u.ammoV.push(capped);
    }
  };

  // 弹药同步、直发和导弹生成都使用 WeaponMessage。原版只在直发包中生成弹道。
  const activeLocks = new Map<string, { t: number; end: number; shooter: number }>();
  const lastShots = new Map<string, { t: number; source: string }>();
  const parseWeaponEvent = (
    buf: Uint8Array, start: number, end: number, fallbackNet: number, tMs: number,
    source: "route" | "batch" | "missile" | "own",
  ) => {
    const pf = parseProto(buf, start, end);
    let code = 0, index = 0;
    let shooter = fallbackNet;
    let inner: Uint8Array | undefined;
    for (const f of pf) {
      if (f.fn === 1 && f.v !== undefined) code = f.v;
      else if (f.fn === 2 && f.v !== undefined) index = f.v;
      else if (f.fn === 3 && f.b) inner = f.b;
      else if (f.fn === 4 && f.v !== undefined && f.v > 0 && (fa || source !== "route")) shooter = f.v;
    }
    const u = unitsMap.get(shooter);
    if (fa && u && (code === 102 || code === 103 || code === 104)) {
      const key = shooter + "/" + index;
      const previous = activeLocks.get(key);
      if (previous) {
        previous.end = tMs;
        activeLocks.delete(key);
      }
      if (code === 102 && inner) {
        const target = parseProto(inner).find(f => f.fn === 2)?.b;
        const id = target && parseProto(target).find(f => f.fn === 2)?.v;
        const enemy = id ? unitsMap.get(id) : undefined;
        if (enemy?.fa && enemy.team !== u.team) {
          const lock = { t: tMs, end: Infinity, shooter };
          activeLocks.set(key, lock);
          enemy.fa.locks.push(lock);
        }
      }
      return;
    }
    if (code !== 101 || !inner) return;
    const shotBuf = parseProto(inner).find(f => f.fn === 1 && f.b)?.b;
    if (!shotBuf) return;
    let targetNetId = 0, weaponSlot = 0, ammoRem = 0, pitchDeg = 315;
    let gx = 0, gy = 0;
    for (const f of parseProto(shotBuf)) {
      if (f.fn === 1 && f.f !== undefined) pitchDeg = f.f;
      else if (f.fn === 3 && f.v !== undefined) weaponSlot = f.v;
      else if (f.fn === 5 && f.b?.length && (fa || source === "route")) {
        gx = 0;
        gy = mapH;
        for (const g of parseProto(f.b)) {
          if (g.fn === 1 && g.f !== undefined) gx = g.f;
          else if (g.fn === 3 && g.f !== undefined) gy = mapH - g.f;
        }
      } else if (f.fn === 6 && f.v !== undefined) targetNetId = f.v;
      else if (f.fn === 9 && f.v !== undefined) ammoRem = f.v;
    }
    if (fa && u?.fa) {
      // 跨通道回显只记一次，同通道连发、齐射完整保留。
      const key = [shooter, index, weaponSlot, ammoRem, targetNetId, gx, gy].join("/");
      const last = lastShots.get(key);
      if (last && last.source !== source && Math.abs(tMs - last.t) <= 500) return u;
      lastShots.set(key, { t: tMs, source });
      recordFaShot(fa, u.fa, u.unitId, weaponSlot, tMs);
    }
    if (weaponSlot > 0) recordAmmo(u, tMs, weaponSlot, ammoRem);
    if (!fa && source !== "route") return;
    if (targetNetId > 0 || (gx !== 0 && gy !== 0)) {
      shots.push({ t: tMs, shooterNetId: shooter, targetNetId, gx, gy, weaponSlot });
    }
    const smSpec = artillerySmoke[weaponSlot] ?? fa?.smoke[weaponSlot];
    if (smSpec && u && (!fa || smSpec.speed > 0) && gx !== 0 && gy !== 0) {
      const dist = Math.hypot(gx - u.px, gy - (mapH - u.pz));
      const elevDeg = Math.max(15, Math.min(78, pitchDeg > 180 ? 360 - pitchDeg : Math.abs(pitchDeg) || 45));
      const vHoriz = Math.max(45, smSpec.speed * Math.cos((elevDeg * Math.PI) / 180));
      const flightMs = Math.round(Math.max(1500, Math.min(24000, (dist / vHoriz) * 1000)));
      const landT = tMs + flightMs;
      smokes.push({
        t: landT, endT: landT + smSpec.durMs, x: gx, y: gy, r: smSpec.r,
        unitNetId: shooter, team: u.team, source: "arty",
      });
      artySmokes++;
    }
    return u;
  };

  const readFaCommand = (netId: number, code: number, data: Uint8Array, tMs: number) => {
    const u = unitsMap.get(netId);
    if (!u?.fa) return;
    if (code === 18 && data.length === 8) {
      u.fa.refundMs ??= tMs;
    } else if (code === 255 && data.length === 11 && (data[0] === 1 || data[0] === 2)) {
      if (u.fa.deathMs !== undefined) return;
      u.fa.deathMs = tMs;
      const killer = new DataView(data.buffer, data.byteOffset, data.length).getInt32(1, true);
      if (!deathByVictim.has(netId)) u.killerNetId = killer;
    } else if (code === 25 && data.length) {
      u.fa.holdFire.push({ t: tMs, active: (data[0] & 1) !== 0 });
    } else if (code === 10 && u.fa.equipment.radar) {
      const fields = parseProto(data);
      if (fields.find(f => f.fn === 1)?.v !== 22) return;
      // RemoteRadarSwitchCommand 读取两个位，第一位才是开关，第二位表示下发命令。
      const command = fields.find(f => f.fn === 2)?.b;
      if (!command?.length) return;
      const active = (command[0] & 1) !== 0;
      if (active !== u.fa.radar.at(-1)?.active) u.fa.radar.push({ t: tMs, active });
    }
  };

  const readVars = (netId: number, pkt: Uint8Array, oP: number, pEnd: number, tMs: number,
    pdv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength)) => {
    if (pEnd - oP >= 3 && pkt[oP] === 0xa2) {
      const sp = suppliesMap.get(netId);
      const u = sp ? undefined : unitsMap.get(netId);
      if (sp || u) {
        let j = oP + 1;
        while (j + 2 <= pEnd) {
          const key = pkt[j];
          const len = pkt[j + 1];
          j += 2;
          if (j + len > pEnd) break;
          if (u?.fa && key === 6 && len === 1) u.fa.lowAltitude.push({ t: tMs, active: pkt[j] !== 0 });
          if (len === 4) {
            const val = pdv.getFloat32(j, true);
            if (sp && key === 3 && Number.isFinite(val) && val >= 0 && val <= 100000) {
              const lastT = sp.ptT[sp.ptT.length - 1];
              const lastV = sp.ptV[sp.ptV.length - 1];
              if (Math.abs(val - lastV) >= 25 || tMs - lastT >= 1000) {
                sp.ptT.push(tMs);
                sp.ptV.push(val);
              }
            } else if (u && key === 1 && Number.isFinite(val) && val >= 0 && val <= 100000) {
              const prevV = u.hpV.length ? u.hpV[u.hpV.length - 1] : -1;
              if (prevV < 0 || Math.abs(val - prevV) >= 0.05 || (val === 0 && prevV !== 0)) {
                u.hpT.push(tMs);
                u.hpV.push(val);
              }
            } else if (u?.fa && key === 4 && Number.isFinite(val) && val >= 0) {
              u.fa.fuel.push({ t: tMs, seconds: val });
            } else if (u && key === 5 && Number.isFinite(val) && val >= 0 && val <= 10000) {
              const prevLen = u.stressV.length;
              const prevV = prevLen ? u.stressV[prevLen - 1] : 0;
              const prevT = prevLen ? u.stressT[prevLen - 1] : -1;
              const prevTier = prevV >= 800 ? 2 : prevV >= 500 ? 1 : 0;
              const curTier = val >= 800 ? 2 : val >= 500 ? 1 : 0;
              if (
                prevTier !== curTier
                || (val === 0 && prevV > 0)
                || (val > 0 && prevLen === 0)
                || Math.abs(val - prevV) >= 15
                || (prevT >= 0 && tMs - prevT >= 1000 && Math.abs(val - prevV) >= 1)
              ) {
                u.stressT.push(tMs);
                u.stressV.push(val);
              }
            } else if (u && key === 8 && Number.isFinite(val) && val >= -10 && val <= 100000) {
              // 步战车/装甲车随车步兵补给池（常见初值 250 / 400 / 800）
              const clamped = val <= 0.05 ? 0 : val;
              if (u.ifvSupplyMax <= 0 && clamped > 0) u.ifvSupplyMax = clamped;
              else if (clamped > u.ifvSupplyMax) u.ifvSupplyMax = clamped;
              const maxS = u.ifvSupplyMax;
              const prevLen = u.ifvSupplyV.length;
              const prevV = prevLen ? u.ifvSupplyV[prevLen - 1] : -1;
              const tierOf = (v: number) => (v <= 0.5 ? 3 : maxS > 0 && v <= maxS * 0.3 ? 2 : 1);
              if (prevLen === 0 || tierOf(clamped) !== tierOf(prevV) || Math.abs(clamped - prevV) >= 5) {
                u.ifvSupplyT.push(tMs);
                u.ifvSupplyV.push(clamped);
              }
            }
          }
          j += len;
        }
      }
    }
  };

  const readRoute = (netId: number, ext: number, pkt: Uint8Array, o2: number, plEnd: number, tMs: number,
    source: "route" | "own" | "spawn" = "route") => {
    if (fa && (ext === 10 || ext === 18 || ext === 25 || ext === 255)) {
      readFaCommand(netId, ext, pkt.subarray(o2, plEnd), tMs);
    } else if (ext === 0x18 && o2 < pkt.length) {
      // NetworkUnitService.SendUnitGetCriticalEffect：空串清零，非空为四部件损伤 JSON
      const u = unitsMap.get(netId);
      if (u) {
        const [jsonLen, jStart] = readVarint(pkt, o2);
        let bits = -1;
        if (jsonLen === 0) {
          bits = 0;
        } else if (jStart + jsonLen <= pkt.length) {
          try {
            const obj = JSON.parse(td.decode(pkt.subarray(jStart, jStart + jsonLen))) as Record<string, unknown>;
            bits = packCrit(obj.Targeting, obj.Loading, obj.Optics, obj.Mobility);
          } catch {
            bits = -1;
          }
        }
        if (bits >= 0) {
          const prev = u.critV.length ? u.critV[u.critV.length - 1] : 0;
          if (bits !== prev) {
            u.critT.push(tMs);
            u.critV.push(bits);
          }
        }
      }
    } else if (ext === 0x64) {
      if (source !== "spawn") parseWeaponEvent(pkt, o2, plEnd, netId, tMs, source);
    } else if (ext === 0xaa) {
      // UnitAbility -> Smoke (1)。注：单位在补给点补充烟幕弹时也会发 type=1，此时剩余数量 count 增加而非减少
      const pf = parseProto(pkt, o2, plEnd);
      const onlySync = source === "spawn" || (fa && pf.some(f => f.fn === 2 && f.v === 1));
      // FA 补给会把多种能力放在同一包，OnlySyncCount 只刷新库存。
      const abilities = pf.filter(f => f.fn === 1 && f.b);
      for (const field of fa ? abilities : abilities.slice(0, 1)) {
        const abBuf = field.b!;
        const ap = parseProto(abBuf);
        const ability = ap.find((f) => f.fn === 1)?.v ?? 0;
        const count = ap.find((f) => f.fn === 3)?.v ?? 0;
        const u = unitsMap.get(netId);
        if (!u) continue;
        if (u.fa) {
          const stock = ability === 1 ? u.fa.smoke : ability === 4 ? u.fa.aps : undefined;
          if (stock && stock.at(-1)?.count !== count) stock.push({ t: tMs, count });
          if (!onlySync || source === "spawn") {
            const active = ap.some(f => f.fn === 2 && f.v === 1);
            if (ability === 3) u.fa.sprint.push({ t: tMs, active });
            if (ability === 5) u.fa.afterburner.push({ t: tMs, active });
            if (ability === 6) u.fa.altitudeCommand.push({ t: tMs, active });
            if (!onlySync && (ability === 2 || ability === 7)) u.fa.decoy.push({ t: tMs, active: ability === 2 });
            if (ability === 8) u.fa.resupply.push({ t: tMs, active });
          }
        }
        if (ability === 1) {
          if (!onlySync) {
            const sx = u.px;
            const sy = mapH - u.pz;
            const prev = lastSmokeByUnit.get(netId);
            if (!fa && prev && count > prev.count) {
              // 烟幕弹药补给，不生成烟幕
              prev.count = count;
            } else if (!prev || tMs - prev.t >= 4000 || Math.hypot(sx - prev.x, sy - prev.y) >= 18) {
              lastSmokeByUnit.set(netId, { t: tMs, x: sx, y: sy, count });
              const def = defs?.get(u.unitId);
              const smoke = fa?.smoke[u.fa?.equipment.smoke ?? 0];
              smokes.push({
                t: tMs,
                endT: tMs + (smoke?.durMs ?? 30000),
                x: sx,
                y: sy,
                r: smoke?.r ?? (def?.type === "Infantry" ? 30 : 35),
                unitNetId: netId,
                team: u.team,
                source: "unit",
              });
            } else {
              prev.count = count;
            }
          }
        } else if (u.fa && ability === 8 && !u.ifvSupplyT.length && count > 0) {
          u.ifvSupplyMax = count;
          u.ifvSupplyT.push(tMs);
          u.ifvSupplyV.push(count);
        } else if (ability === 2) {
          // 飞机/直升机热诱（Flares）：fn3 为剩余发数，缺省为 0（打光）；首次释放即为满载 - 1
          if (u.flareMax <= 0) u.flareMax = onlySync ? count : count + 1;
          else if (count > u.flareMax) u.flareMax = count;
          const prev = u.flareV.length ? u.flareV[u.flareV.length - 1] : -1;
          if (count !== prev) {
            u.flareT.push(tMs);
            u.flareV.push(Math.min(65535, count));
          }
        }
      }
    } else if (ext === 0x32 || ext === 0x33) {
      // LoadUnit (0x32) / UnloadUnit (0x33)
      const u = unitsMap.get(netId);
      if (u) {
        if (ext === 0x33) {
          u.garrison.push({ t: tMs, inBuilding: false, inTransport: false });
        } else {
          const pf = parseProto(pkt, o2, plEnd);
          const cBuf = pf.find((f) => f.fn === 1 && f.b)?.b;
          const kind = cBuf ? (parseProto(cBuf).find((f) => f.fn === 2)?.v ?? 0) : 0;
          u.garrison.push({ t: tMs, inBuilding: kind === 2, inTransport: kind !== 2 });
        }
      }
    }
  };

  const own = fa && zip.has("aa/own.bin") ? faOwnEvents(await zip.readBytes("aa/own.bin")) : undefined;
  let nextOwn = own?.next().value;
  const drainOwn = (until: number) => {
    while (nextOwn && nextOwn.t <= until) {
      const { t, netId, code, data } = nextOwn;
      if (netId === -1) {
        const room = parseProto(data);
        const setup = room.find(f => f.fn === 2)?.b;
        if (setup) readFaSetup(room.find(f => f.fn === 1)?.v ?? 0, setup, t);
      } else if (code === 0) {
        readVars(netId, data, 0, data.length, t);
      } else {
        readRoute(netId, code, data, 0, data.length, t, "own");
      }
      nextOwn = own!.next().value;
    }
  };

  while (pos < n) {
    const [, pTag] = readVarint(sb, pos);
    const [recLen, pLen] = readVarint(sb, pTag);
    pos = pLen;
    const end = pos + recLen;
    if (end > n) break;

    let tMs = 0;
    let pkt: Uint8Array | null = null;
    while (pos < end) {
      const [ft, p1] = readVarint(sb, pos);
      pos = p1;
      const fn = ft >>> 3;
      const wt = ft & 7;
      if (wt === 0) {
        const [v, p2] = readVarint(sb, pos);
        pos = p2;
        if (fn === 2) tMs = v;
      } else if (wt === 2) {
        const [fl, p2] = readVarint(sb, pos);
        pos = p2;
        if (fn === 3) pkt = sb.subarray(pos, pos + fl);
        pos += fl;
      } else if (wt === 5) pos += 4;
      else if (wt === 1) pos += 8;
      else {
        pos = end;
        break;
      }
    }
    // 同毫秒先处理主流的实体生成，再投递延迟后的本地事件。
    if (nextOwn) drainOwn(tMs - 1);
    records++;
    if (tMs > maxT) maxT = tMs;
    if (!pkt || pkt.length < 4) continue;

    const op = pkt[0];
    const pdv = new DataView(pkt.buffer, pkt.byteOffset, pkt.byteLength);

    if (op === 0xd2 && pkt.length > 12) {
      // netEntityInstantiate
      const mask = pdv.getUint16(4, true);
      let off = 6;
      let prefab = "";
      if (mask & 1) {
        const [sl, o1] = readVarint(pkt, off);
        prefab = td.decode(pkt.subarray(o1, o1 + sl));
        off = o1 + sl;
      }
      if (prefab !== "Unit" && prefab !== "Missile" && prefab !== "Supply") continue;
      if (mask & 2) {
        // Missile / Supply 带前置 groupId/spawnType
        const [, oGrp] = readVarint(pkt, off);
        off = oGrp;
      }
      const [nidR, o2] = readVarint(pkt, off);
      const [cidR, o3] = readVarint(pkt, o2);
      const netId = zigzag(nidR);
      const clientId = zigzag(cidR);
      const [clen, o4] = readVarint(pkt, o3);
      const cdata = pkt.subarray(o4, o4 + clen);
      off = o4 + clen;

      const px = off + 12 <= pkt.length ? pdv.getFloat32(off, true) : 0;
      const py = off + 12 <= pkt.length ? pdv.getFloat32(off + 4, true) : 0;
      const pz = off + 12 <= pkt.length ? pdv.getFloat32(off + 8, true) : 0;
      const qx = off + 28 <= pkt.length ? pdv.getFloat32(off + 12, true) : 0;
      const qy = off + 28 <= pkt.length ? pdv.getFloat32(off + 16, true) : 0;
      const qz = off + 28 <= pkt.length ? pdv.getFloat32(off + 20, true) : 0;
      const qw = off + 28 <= pkt.length ? pdv.getFloat32(off + 24, true) : 1;

      if (prefab === "Unit") {
        const cf = parseProto(cdata);
        const det = detailUnits[String(netId)];
        const info = det ? unitInfos[det.InfoIndex] : undefined;
        let unitId = info?.UnitId ?? 0;
        let cost = info?.Cost ?? 0;
        let maxHp = 0;
        let inTransport = false;
        /** cdata 的 fn4 才是实体的实际归属（玩家 clientId，或 -BotId 的绝对值/场景 AI 编号）；包头的 clientId 只是生成者。 */
        let cdataOwner = 0;
        const cdataOpts: number[] = [];
        for (const f of cf) {
          if (f.fn === 1 && f.v !== undefined && !unitId) unitId = f.v;
          else if (f.fn === 4 && f.v !== undefined) cdataOwner = f.v;
          else if (f.fn === 6 && f.f !== undefined) maxHp = f.f;
          else if (f.fn === 7 && f.v !== undefined) cdataOpts.push(f.v);
          else if (f.fn === 9 && f.b && f.b.length > 0) inTransport = true;
          else if (f.fn === 30 && f.v !== undefined && !cost) cost = f.v;
        }
        const optionIds = info?.Options?.length ? [...info.Options] : cdataOpts;
        if (fa) {
          for (let i = 0; i < optionIds.length; i++) optionIds[i] = fa.optionMigration[optionIds[i]] ?? optionIds[i];
        }
        let owner = det?.ClientId ?? clientId;
        if (header.isFreedomArrow && !det && cdataOwner > 0) {
          // 原版回放的 Details.Units 直接给出 ClientId；ArrowReplay 的 Details 为空。
          // 实测服务器/主机代发的 AI 实体在包头写的是生成者（常为房主），cdata.fn4 才写真正的 AI 编号：
          // 人类玩家为自己 11 万多的正 clientId，Bot 为 |负数 Id|（如 8 → -8、6 → -6）。
          // 场景自带的平民/友军 AI 还可能使用不在参赛名单里的小编号，统一映射到负的内部归属。
          owner = faOwner(cdataOwner);
        } else if (fa && !det && cf.some(f => f.fn === 36 && f.v === 1)) {
          // 编辑器预置的无主单位省略 OwnerId，连接 ID 仍会写成房主。
          owner = 0;
        }
        const team = teamOf(owner);
        const death = deathByVictim.get(netId);
        const u: MutableUnit = {
          netId,
          unitId,
          optionIds,
          clientId: owner,
          team,
          cost,
          maxHp,
          spawnMs: tMs,
          d4Ms: -1,
          lastMoveT: tMs,
          deathReason: 0,
          killerNetId: death?.killerNetId ?? 0,
          deathTimeSec: death?.timeSec ?? 0,
          px, py, pz, qx, qy, qz, qw,
          lastT: -1, lastX: 0, lastY: 0, lastElev: 0, lastYaw: 0,
          ts: [], xs: [], ys: [], es: [], yaws: [],
          garrison: inTransport ? [{ t: tMs, inBuilding: false, inTransport: true }] : [],
          hpT: [], hpV: [],
          stressT: [], stressV: [],
          critT: [], critV: [],
          ifvSupplyMax: 0, ifvSupplyT: [], ifvSupplyV: [],
          flareMax: 0, flareT: [], flareV: [],
          ammoRem: new Map(), ammoT: [], ammoV: [],
        };
        if (fa) {
          const equipment = faEquipment(fa, unitId, optionIds, defs?.get(unitId));
          const active = cf.some(f => f.fn === 15 && f.v === 1);
          const hold = cf.some(f => f.fn === 21 && f.v === 1);
          const fuel = cf.find(f => f.fn === 10)?.f;
          u.fa = {
            equipment, scenario: !players.has(owner), radar: [{ t: tMs, active }],
            holdFire: [{ t: tMs, active: hold }], sprint: [], afterburner: [], resupply: [],
            smoke: [], aps: [], decoy: [], lowAltitude: [], altitudeCommand: [], shots: [], locks: [],
            fuel: fuel === undefined ? [] : [{ t: tMs, seconds: fuel }],
          };
          u.flareMax = equipment.flares ?? 0;
        }
        pushUnitKf(u, tMs, true);
        unitsMap.set(netId, u);
        const abilities = fa && cf.find(f => f.fn === 13)?.b;
        if (abilities) readRoute(netId, 170, abilities, 0, abilities.length, tMs, "spawn");
        const pl = players.get(owner);
        if (pl && !(fa && FA_CREW[unitId])) pl.unitsSpawned++;
      } else if (prefab === "Supply") {
        const cf = parseProto(cdata);
        let pts = 0;
        let owner = clientId;
        for (const f of cf) {
          if (f.fn === 1 && f.f !== undefined) pts = f.f;
          else if (f.fn === 9 && f.v !== undefined && f.v > 0) owner = fa ? faOwner(f.v) : f.v;
        }
        suppliesMap.set(netId, {
          netId,
          clientId: owner,
          team: teamOf(owner),
          spawnMs: tMs,
          despawnMs: -1,
          despawnReason: 0,
          x: px,
          y: mapH - pz,
          elev: py,
          initialPoints: pts,
          ptT: [tMs],
          ptV: [pts],
        });
      } else {
        // 导弹生成 cdata 中内嵌 WeaponMessage（fn4=发射者 netId，fn3->fn1->fn3=弹药ID / fn9=剩余发数）
        const shooter = cdata.length ? parseWeaponEvent(cdata, 0, cdata.length, 0, tMs, "missile") : undefined;
        const m: MutableMissile = {
          netId,
          clientId: shooter?.clientId ?? clientId,
          team: shooter?.team ?? teamOf(clientId),
          spawnMs: tMs,
          despawnMs: -1,
          px, py, pz,
          ts: [tMs],
          xs: [px],
          ys: [mapH - pz],
          es: [py],
        };
        missilesMap.set(netId, m);
      }
    } else if (op === 0xd1 && pkt.length >= 5 && pdv.getUint16(2, true) === pkt.length - 4) {
      // 批处理实体事件：捕获 code=100 开火余弹 与 code=181 补给回弹
      let off = 4;
      const [cnt, o1] = readVarint(pkt, off);
      off = o1;
      for (let i = 0; i < cnt && off < pkt.length; i++) {
        const [nidR, oN] = readVarint(pkt, off);
        const netId = zigzag(nidR);
        const [evCnt, oE] = readVarint(pkt, oN);
        off = oE;
        for (let e = 0; e < evCnt && off < pkt.length; e++) {
          const code = pkt[off++];
          if (code === 255) {
            if (off + 2 > pkt.length) { off = pkt.length; break; }
            off += 2;
          }
          const [sz, oS] = readVarint(pkt, off);
          const evEnd = oS + sz;
          if (evEnd > pkt.length) { off = pkt.length; break; }
          if (code === 100) {
            parseWeaponEvent(pkt, oS, evEnd, netId, tMs, "batch");
          } else if (code === 181) {
            for (const f of parseProto(pkt, oS, evEnd)) {
              if (f.fn !== 1 || !f.b) continue;
              let uNet = 0;
              const uFields = parseProto(f.b);
              for (const uf of uFields) {
                if (uf.fn === 1 && uf.v !== undefined) uNet = uf.v;
              }
              const u = unitsMap.get(uNet);
              if (!u) continue;
              for (const uf of uFields) {
                if (uf.fn !== 2 || !uf.b) continue;
                let aid = 0;
                let rem = 0;
                for (const af of parseProto(uf.b)) {
                  if (af.fn === 1 && af.v !== undefined) aid = af.v;
                  else if (af.fn === 2 && af.v !== undefined) rem = af.v;
                }
                if (aid > 0) recordAmmo(u, tMs, aid, rem);
              }
            }
          } else if (fa && (code === 10 || code === 18 || code === 24 || code === 25 ||
                           code === 50 || code === 51 || code === 170 || code === 255)) {
            readRoute(netId, code, pkt, oS, evEnd, tMs);
          }
          off = evEnd;
        }
      }
    } else if (op === 0xd6) {
      // netEntityFrameTransform（100% 精确位掩码解析）
      transformFrames++;
      let off = 3;
      const [, o1] = readVarint(pkt, off); // frameSeq
      const [, o2] = readVarint(pkt, o1); // serverTimeMs
      const [cnt, o3] = readVarint(pkt, o2);
      off = o3;
      for (let i = 0; i < cnt && off < pkt.length; i++) {
        const [nidR, oN] = readVarint(pkt, off);
        off = oN;
        const netId = zigzag(nidR);
        const bm = pkt[off++];
        const u = unitsMap.get(netId);
        const ms = u ? undefined : missilesMap.get(netId);

        if (bm === 0) {
          const sub = pdv.getUint16(off, true);
          off += 2;
          if (sub === 2 && off + 40 <= pkt.length) {
            if (u) {
              u.px = pdv.getFloat32(off, true);
              u.py = pdv.getFloat32(off + 4, true);
              u.pz = pdv.getFloat32(off + 8, true);
              u.qx = pdv.getFloat32(off + 12, true);
              u.qy = pdv.getFloat32(off + 16, true);
              u.qz = pdv.getFloat32(off + 20, true);
              u.qw = pdv.getFloat32(off + 24, true);
              pushUnitKf(u, tMs);
            } else if (ms) {
              ms.px = pdv.getFloat32(off, true);
              ms.py = pdv.getFloat32(off + 4, true);
              ms.pz = pdv.getFloat32(off + 8, true);
              ms.ts.push(tMs); ms.xs.push(ms.px); ms.ys.push(mapH - ms.pz); ms.es.push(ms.py);
            }
            off += 40;
          }
          continue;
        }
        let posChanged = false;
        if (bm & 1) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.px = v; else if (ms) ms.px = v; posChanged = true; }
        if (bm & 2) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.py = v; else if (ms) ms.py = v; posChanged = true; }
        if (bm & 4) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.pz = v; else if (ms) ms.pz = v; posChanged = true; }
        if (bm & 8) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.qx = v; }
        if (bm & 16) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.qy = v; }
        if (bm & 32) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.qz = v; }
        if (bm & 64) { const v = pdv.getFloat32(off, true); off += 4; if (u) u.qw = v; }
        if (bm & 128) off += 12; // scale Vector3

        if (u && posChanged) {
          pushUnitKf(u, tMs);
        } else if (ms && posChanged) {
          ms.ts.push(tMs);
          ms.xs.push(ms.px);
          ms.ys.push(mapH - ms.pz);
          ms.es.push(ms.py);
        }
      }
    } else if (op === 0xd4) {
      // netEntityDestroy
      const pf = parseProto(pkt, 4);
      let netId = 0;
      let reason = 0;
      for (const f of pf) {
        if (f.fn === 1 && f.v !== undefined) netId = f.v;
        else if (f.fn === 3 && f.v !== undefined) reason = f.v;
      }
      const u = unitsMap.get(netId);
      if (u && u.d4Ms < 0) {
        u.d4Ms = tMs;
        // 不在此处立即计击杀或直接把残骸拉满 30 s；等流解析结束后按 UnitDeaths 与真实 30 s 清理延迟精确结算
      } else {
        const ms = missilesMap.get(netId);
        if (ms && ms.despawnMs < 0) ms.despawnMs = tMs;
        else {
          const sp = suppliesMap.get(netId);
          if (sp && sp.despawnMs < 0) {
            sp.despawnMs = tMs;
            sp.despawnReason = reason;
          }
        }
      }
    } else if (op === 0xdd && pkt.length > 8) {
      // 实体属性同步包（0xa2 块：单位 HP=key1, 压力=key5；补给点=key3）
      let off = 6;
      const [cnt, o1] = readVarint(pkt, off);
      off = o1;
      for (let i = 0; i < cnt && off < pkt.length; i++) {
        const [nidR, oN] = readVarint(pkt, off);
        const [plen, oP] = readVarint(pkt, oN);
        const pEnd = Math.min(pkt.length, oP + plen);
        const netId = zigzag(nidR);
        readVars(netId, pkt, oP, pEnd, tMs, pdv);
        off = pEnd;
      }
    } else if (op === 0x02 && pkt.length > 6) {
      // RouteNetEntity: WeaponShot / UnitAbility / LoadUnit / UnloadUnit / CriticalEffect
      const ext = pkt[1];
      let off = 4;
      const [nidR, o1] = readVarint(pkt, off);
      const netId = zigzag(nidR);
      off = o1 + 1; // skip sub-byte 0x00
      const [plen, o2] = readVarint(pkt, off);
      const plEnd = Math.min(pkt.length, o2 + plen);

      if (ext !== 0x18 || pkt[o1] === 0) readRoute(netId, ext, pkt, o2, plEnd, tMs);
    } else if (op === 0x00 && pkt.length >= 6) {
      const ext = pkt[1];
      if (ext === 0x54) {
        // 建筑摧毁事件（fn1 = 场景建筑实例 ID, fn3 = 摧毁者 netId）
        const pf = parseProto(pkt, 4);
        const bldHash = pf.find((f) => f.fn === 1)?.v ?? 0;
        const killerNetId = pf.find((f) => f.fn === 3)?.v ?? 0;
        if (!seenBldHashes.has(bldHash)) {
          seenBldHashes.add(bldHash);
          rawBldDestroys.push({ t: tMs, bldHash, killerNetId });
        }
      } else if (ext === 0x78) {
        // 每 5 秒下发全员经济同步（fn1 重复: {fn1: clientId, fn2: {fn5: 可用点数 float, fn6: 每秒收入 float}}）
        const pf = parseProto(pkt, 4);
        for (const f of pf) {
          if (f.fn !== 1 || !f.b) continue;
          const ip = parseProto(f.b);
          const cid = ip.find((x) => x.fn === 1)?.v ?? 0;
          const sBuf = ip.find((x) => x.fn === 2 && x.b)?.b;
          if (!cid || !sBuf || sBuf.length === 0) continue;
          const sp = parseProto(sBuf);
          const pts = sp.find((x) => x.fn === 5)?.f;
          const inc = sp.find((x) => x.fn === 6)?.f;
          if (pts === undefined && inc === undefined) continue;
          let rec = econMut.get(cid);
          if (!rec) { rec = { t: [], pts: [], inc: [] }; econMut.set(cid, rec); }
          const lastPts = rec.pts.length ? rec.pts[rec.pts.length - 1] : 0;
          const lastInc = rec.inc.length ? rec.inc[rec.inc.length - 1] : 0;
          rec.t.push(tMs);
          rec.pts.push(pts ?? lastPts);
          rec.inc.push(inc ?? lastInc);
        }
      } else if (ext === 0x51) {
        const pf = parseProto(pkt, 4);
        const code = pf.find((f) => f.fn === 1)?.v ?? 0;
        if (fa && (code === 1 || code === 4)) {
          const setup = pf.find(f => f.fn === 2)?.b;
          if (setup) readFaSetup(code, setup, tMs);
        } else if (fa && code === 20 && battleStartMs === undefined) {
          const timer = pf.find(f => f.fn === 2)?.b;
          if (timer?.length === 10) {
            // TimerType.WaitLoadingPlayers = 10，DeploymentPhase = 20，GameMode = 1。
            if (timer[0] === 10 || timer[0] === 20) waitingForBattle = true;
            if (timer[0] === 1 && waitingForBattle) {
              battleStartMs = tMs;
              const seconds = new DataView(timer.buffer, timer.byteOffset).getFloat32(1, true);
              if (seconds > 0 && seconds <= 86400) durationSeconds = seconds;
            }
          }
        } else if (code === 3) {
          // 占领点归属变动（fn1: {fn1: zoneId, fn2: teamCode(1=Alpha, 4=Bravo)}, fn2: 1=占领 / 缺省=中立化, fn3: clientId）
          const b2 = pf.find((f) => f.fn === 2 && f.b)?.b;
          if (b2) {
            const inner = parseProto(b2);
            const zBuf = inner.find((f) => f.fn === 1 && f.b)?.b;
            const captured = (inner.find((f) => f.fn === 2)?.v ?? 0) === 1;
            const cid = inner.find((f) => f.fn === 3)?.v ?? 0;
            if (zBuf) {
              const zp = parseProto(zBuf);
              const zoneId = zp.find((f) => f.fn === 1)?.v ?? 0;
              const teamCode = zp.find((f) => f.fn === 2)?.v ?? 0;
              if (zoneId > 0) {
                const clientId = fa ? faOwner(cid) : cid;
                const team = zoneTeams.get(teamCode) ?? (teamCode === 4 ? 1 : teamCode === 1 ? 0 : teamOf(clientId));
                if (fa) zoneIds.add(zoneId);
                rawCaps.push({ t: tMs, zoneId, owner: captured ? team : -1, clientId });
              }
            }
          }
        } else if (code === 12) {
          // 当前阶段占点领先读条（每阶段结束归零）
          const b2 = pf.find((f) => f.fn === 2 && f.b)?.b;
          if (b2 && b2.length >= 8) {
            const sdv = new DataView(b2.buffer, b2.byteOffset, b2.byteLength);
            const alpha = sdv.getInt32(0, true);
            const bravo = sdv.getInt32(4, true);
            const prev = phaseScores[phaseScores.length - 1];
            if (!prev || prev.alpha !== alpha || prev.bravo !== bravo) {
              phaseScores.push({ t: tMs, alpha, bravo });
            }
          }
        } else if (code === 13) {
          // 真正的阶段结算大比分（Victory Points，与 replay_model.TeamMatchPoints 一致）
          const b2 = pf.find((f) => f.fn === 2 && f.b)?.b;
          if (b2 && b2.length >= 8) {
            const sdv = new DataView(b2.buffer, b2.byteOffset, b2.byteLength);
            const alpha = sdv.getInt32(0, true);
            const bravo = sdv.getInt32(4, true);
            vpScores.push({ t: tMs, alpha, bravo });
          }
        }
      }
    }
  }

  const finalDuration = Math.max(header.durationMs, maxT);
  if (nextOwn) drainOwn(finalDuration);
  header.durationMs = finalDuration;

  // 推算对局起始 Unix 时间戳（实测服务端在阵亡/RTB 后固定延迟 30.0 s 发 0xd4），用来补全终局最后 30 s 内的阵亡时间
  const startSamples: number[] = [];
  for (const u of unitsMap.values()) {
    if (u.killerNetId > 0 && u.deathTimeSec > 0 && u.d4Ms >= 30000) {
      startSamples.push(u.deathTimeSec - (u.d4Ms - 30000) / 1000);
    }
  }
  startSamples.sort((a, b) => a - b);
  const matchStartSec = startSamples.length ? startSamples[startSamples.length >> 1] : 0;

  const units: ReplayUnitTrack[] = [];
  const unitByNetId = new Map<number, ReplayUnitTrack>();
  const pendingKills: { u: MutableUnit; track: ReplayUnitTrack; killMs: number; impactMs: number }[] = [];

  for (const u of unitsMap.values()) {
    const baseDef = defs?.get(u.unitId);
    const mods = baseDef ? optionIdsToMods(baseDef, u.optionIds) : undefined;
    const def = baseDef ? resolveUnit(baseDef, mods) : undefined;
    const isAir = def?.type === "Plane" || def?.type === "Helicopter";
    let deathReason = 0;
    let despawnMs = finalDuration + 1000;
    let killMs = -1;

    if (u.fa?.deathMs !== undefined || deathByVictim.has(u.netId)) {
      // UnitDeaths 记录损失。即使击毁者缺失，也不能把它算作返航。
      deathReason = 2;
      killMs = u.fa?.deathMs ?? (u.d4Ms >= 0
        ? Math.max(u.spawnMs, u.d4Ms - 30000)
        : matchStartSec > 0 && u.deathTimeSec > 0
          ? Math.max(u.spawnMs, Math.min(finalDuration, Math.round((u.deathTimeSec - matchStartSec) * 1000)))
          : finalDuration);
      if (isAir) {
        // 飞机/直升机被击落后会继续坠落 2–5 秒再撞地：保留完整坠机动画，裁掉撞地后 25–28 s 的静态残骸
        const impactMs = Math.max(killMs, Math.min(u.d4Ms >= 0 ? u.d4Ms : finalDuration, u.lastMoveT + 250));
        despawnMs = impactMs;
      } else {
        despawnMs = killMs;
      }
    } else if (u.fa?.refundMs !== undefined) {
      deathReason = 1;
      despawnMs = u.fa.refundMs;
    } else if (u.d4Ms >= 0) {
      // 退还和少量其他移除都不计入战损。沿用清理延时估计离场时刻。
      deathReason = 1;
      const rtbExit = Math.max(u.d4Ms - 35000, Math.min(u.d4Ms - 30000, u.lastMoveT + 300));
      despawnMs = Math.max(u.spawnMs, rtbExit);
    } else if (model.Details?.FightStatistic?.Data?.[u.clientId]?.UnitData?.[u.netId]?.WasRefunded) {
      // 结算前来不及收到清理包。结算只确认已退还，不能用最后一次移动倒推离场时间。
      deathReason = 1;
      despawnMs = finalDuration;
    }

    const maxHp = u.maxHp || def?.arm?.[0] || u.hpV[0] || 0;
    const ammoSlots = Math.max(1, def?.weapons?.length ?? 1, u.ammoRem.size);
    const track: ReplayUnitTrack = {
      netId: u.netId,
      unitId: u.unitId,
      optionIds: u.optionIds,
      mods,
      clientId: u.clientId,
      team: u.team,
      cost: u.cost || def?.cost || 0,
      maxHp,
      spawnMs: u.spawnMs,
      despawnMs,
      deathReason,
      killerNetId: u.killerNetId,
      t: Uint32Array.from(u.ts),
      x: Float32Array.from(u.xs),
      y: Float32Array.from(u.ys),
      elev: Float32Array.from(u.es),
      yaw: Float32Array.from(u.yaws),
      garrison: u.garrison,
      hpT: u.hpT.length ? Uint32Array.from(u.hpT) : undefined,
      hpV: u.hpV.length ? Float32Array.from(u.hpV) : undefined,
      stressT: u.stressT.length ? Uint32Array.from(u.stressT) : undefined,
      stressV: u.stressV.length ? Float32Array.from(u.stressV) : undefined,
      critT: u.critT.length ? Uint32Array.from(u.critT) : undefined,
      critV: u.critV.length ? Uint8Array.from(u.critV) : undefined,
      ifvSupplyMax: u.ifvSupplyMax > 0 ? u.ifvSupplyMax : undefined,
      ifvSupplyT: u.ifvSupplyT.length ? Uint32Array.from(u.ifvSupplyT) : undefined,
      ifvSupplyV: u.ifvSupplyV.length ? Float32Array.from(u.ifvSupplyV) : undefined,
      flareMax: u.flareMax > 0 ? u.flareMax : undefined,
      flareT: u.flareT.length ? Uint32Array.from(u.flareT) : undefined,
      flareV: u.flareV.length ? Uint16Array.from(u.flareV) : undefined,
      ammoSlots,
      ammoT: u.ammoT.length ? Uint32Array.from(u.ammoT) : undefined,
      ammoV: u.ammoV.length ? Uint8Array.from(u.ammoV) : undefined,
    };
    if (u.fa) track.fa = u.fa;
    // 缺失的 ID 也要绑定到本局，防止切换数据集后按另一套单位表重新解释。
    if (defs) resolvedTrackCache.set(track, def ?? null);
    if (!fa || !FA_CREW[u.unitId]) units.push(track);
    unitByNetId.set(track.netId, track);
    if (killMs >= 0) pendingKills.push({ u, track, killMs, impactMs: despawnMs });
  }

  if (fa) {
    // 多名射手可同时锁定同一目标。保存截至每个起点的最远终点，回拖时只需一次二分。
    for (const u of units) {
      let end = 0;
      for (const lock of u.fa!.locks) {
        const shooter = unitByNetId.get(lock.shooter);
        const exit = shooter?.fa?.deathMs ?? shooter?.despawnMs ?? finalDuration;
        end = Math.max(end, Math.min(lock.end, exit));
        lock.end = end;
      }
    }
  }

  for (const pk of pendingKills) {
    const posAt = sampleUnitAt(pk.track, pk.impactMs) ?? {
      x: pk.track.x[pk.track.x.length - 1] ?? 0,
      y: pk.track.y[pk.track.y.length - 1] ?? 0,
    };
    const kTrack = unitByNetId.get(pk.u.killerNetId);
    const killerClientId = kTrack?.clientId ?? null;
    const killerTeam = kTrack?.team ?? null;
    const victimCost = pk.track.cost;
    const unscored = fa && (!kTrack || kTrack.team === pk.track.team ||
      !players.has(pk.u.clientId) || !players.has(kTrack.clientId));
    kills.push({
      ...(unscored && { unscored: true }),
      t: pk.killMs,
      killerNetId: pk.u.killerNetId,
      victimNetId: pk.u.netId,
      killerClientId,
      victimClientId: pk.u.clientId,
      killerTeam,
      victimTeam: pk.u.team,
      victimCost,
      x: posAt.x,
      y: posAt.y,
    });
    if (unscored) continue;
    const vPl = players.get(pk.u.clientId);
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
  const zoneToCap = new Map<number, number>();
  const groundByClient = new Map<number, ReplayUnitTrack[]>();
  const faZones: ParsedReplay["faZones"] = fa && zoneIds.size ? [...zoneIds].map(id => ({ id })) : undefined;
  if (caps.length > 0 && rawCaps.length > 0) {
    for (const tr of units) {
      if (tr.fa?.scenario) continue;
      const def = defs?.get(tr.unitId);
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
        if (fa ? row[ci] >= 10 : row[ci] > 0) pairs.push({ zid, ci, sc: row[ci] });
      }
    }
    pairs.sort((a, b) => b.sc - a.sc);
    const usedCap = new Set<number>();
    for (const p of pairs) {
      if (zoneToCap.has(p.zid) || usedCap.has(p.ci)) continue;
      zoneToCap.set(p.zid, p.ci);
      usedCap.add(p.ci);
    }
  }
  // FA 剧本与同名原版地图可有不同数量的据点。占点统计和计分只依赖实录 UID。
  if (faZones) {
    for (const zone of faZones) zone.mapIndex = zoneToCap.get(zone.id);
  }
  const capIndices = faZones ? new Map(faZones.map((z, i) => [z.id, i])) : zoneToCap;
  for (const ev of rawCaps) {
    const ci = capIndices.get(ev.zoneId);
    if (ci !== undefined) capEvents.push({ t: ev.t, capIdx: ci, owner: ev.owner });
  }
  capEvents.sort((a, b) => a.t - b.t);

  const missiles: ReplayMissileTrack[] = [];
  for (const m of missilesMap.values()) {
    missiles.push({
      netId: m.netId,
      clientId: m.clientId,
      team: m.team,
      spawnMs: m.spawnMs,
      despawnMs: m.despawnMs < 0 ? m.ts[m.ts.length - 1] + 500 : m.despawnMs,
      t: Uint32Array.from(m.ts),
      x: Float32Array.from(m.xs),
      y: Float32Array.from(m.ys),
      elev: Float32Array.from(m.es),
    });
  }

  const supplies: ReplaySupply[] = [];
  for (const s of suppliesMap.values()) {
    supplies.push({
      netId: s.netId,
      clientId: s.clientId,
      team: s.team,
      spawnMs: s.spawnMs,
      despawnMs: s.despawnMs < 0 ? finalDuration + 1000 : s.despawnMs,
      despawnReason: s.despawnReason,
      x: s.x,
      y: s.y,
      elev: s.elev,
      initialPoints: s.initialPoints,
      ptT: Uint32Array.from(s.ptT),
      ptV: Float32Array.from(s.ptV),
    });
  }

  // 合并并按落地/生效时刻排序（包含载具自烟与迫击炮/榴弹炮烟幕弹）
  smokes.sort((a, b) => a.t - b.t);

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

  // 紧凑打包每名玩家的 5 秒实时经济曲线
  const econ = new Map<number, ReplayPlayerEcon>();
  for (const [cid, rec] of econMut) {
    econ.set(cid, {
      t: Uint32Array.from(rec.t),
      pts: Float32Array.from(rec.pts),
      inc: Float32Array.from(rec.inc),
    });
  }

  // 若 code 13 缺失终局大比分但 replay_model.TeamMatchPoints 存在，则补齐终局点
  const finalVpBytes = decodeBase64Bytes(model.TeamMatchPoints);
  if (vpScores.length <= 1 && finalVpBytes.length >= 2) {
    vpScores.push({ t: finalDuration, alpha: finalVpBytes[0], bravo: finalVpBytes[1] });
  }
  vpScores.sort((a, b) => a.t - b.t);
  let conquest: ParsedReplay["conquest"];
  if (fa && (header.faMatch || /^\[FA\]/i.test(header.scenarioName?.trim() ?? ""))) {
    const settings = fa.conquest;
    const match = header.faMatch;
    const scenario = header.scenarioName?.trim() ?? "";
    const weights = faZoneWeights(settings, scenario, zoneIds);
    if (match || weights) {
      // 联机初始化时限包含完整部署期，提前就绪只影响开战时刻。缺初始化包时用首个战斗倒计时。
      if (nativeDuration > settings.deploySeconds && nativeDuration <= 86400) {
        durationSeconds = nativeDuration - settings.deploySeconds;
      }
      const deploy = match?.deploySeconds && match.deploySeconds > 0
        ? Math.min(match.deploySeconds, settings.deploySeconds) : settings.deploySeconds;
      if (battleStartMs !== undefined) battleStartMs += Math.round(deploy * 1000);
      const alpha = [...players.values()].filter(p => p.team === 0).length;
      const teamSize = Math.max(alpha, players.size - alpha);
      const final = !header.partialRecording && typeof match?.alpha === "number" && typeof match.bravo === "number"
        ? { t: finalDuration, alpha: match.alpha, bravo: match.bravo } : undefined;
      const canEstimate = !!weights && battleStartMs !== undefined && durationSeconds > 0;
      conquest = { durationSeconds, finalRecorded: !!final, canEstimate };
      // TeamsInside 未逐帧同步。仅当剧本点位能对应标准地图时，用双方在圈内的地面单位估计争夺。
      const contested = (id: number, time: number) => {
        const ci = zoneToCap.get(id);
        if (ci === undefined || zoneIds.size !== caps.length) return false;
        let sides = 0;
        for (const group of groundByClient.values()) {
          for (const track of group) {
            if (sides & (1 << track.team) || time >= track.despawnMs) continue;
            const pos = sampleUnitAt(track, time);
            if (!pos || pos.inTransport || !pointInPoly(pos.x, pos.y, caps[ci].poly)) continue;
            sides |= 1 << track.team;
            if (sides === 3) return true;
          }
        }
        return false;
      };
      vpScores = faConquestScores(settings, { scenario, weights, events: rawCaps, contested, kills, match,
        start: battleStartMs, end: finalDuration, duration: durationSeconds, teamSize });
      if (final) vpScores.push(final);
      phaseScores.length = 0;
    }
  }
  const phaseEndsMs = conquest ? [] : vpScores.filter((v) => v.t > 60000 && v.t < finalDuration - 10000).map((v) => v.t);
  if (!fa && phaseEndsMs.length === 0 && finalDuration > 960000) {
    if (finalDuration > 960000) phaseEndsMs.push(960000);
    if (finalDuration > 1860000) phaseEndsMs.push(1860000);
  }

  return {
    ...(fa && { fa, battleStartMs, conquest, faZones }),
    header,
    players,
    units,
    unitByNetId,
    missiles,
    shots,
    smokes,
    supplies,
    kills,
    capEvents,
    capCount: faZones?.length ?? caps.length,
    buildingDestroys,
    econ,
    vpScores,
    phaseScores,
    phaseEndsMs,
    stats: { records, transformFrames, buildingDestroys: rawBldDestroys.length, artySmokes },
  };
}

// ---------- O(log K) 时间轴采样 ----------

function upperBound(arr: Uint32Array, val: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid] <= val) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function clampCrit(v: unknown): CritLevel {
  return v === 2 ? 2 : v === 1 ? 1 : 0;
}

/** 将四部件损伤（火控 / 装填 / 观瞄 / 机动，各 0-2 级）打包进单字节。 */
export function packCrit(aim: unknown, load: unknown, opt: unknown, mob: unknown): number {
  return clampCrit(aim) | (clampCrit(load) << 2) | (clampCrit(opt) << 4) | (clampCrit(mob) << 6);
}

/** 解包单字节四部件损伤为 [火控, 装填, 观瞄, 机动]。 */
export function unpackCrit(bits: number): CritParts {
  return [
    (bits & 3) as CritLevel,
    ((bits >> 2) & 3) as CritLevel,
    ((bits >> 4) & 3) as CritLevel,
    ((bits >> 6) & 3) as CritLevel,
  ];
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

  return { tMs, ...(replay.fa && { fa: replay.fa }), units, missiles, shots: activeShots, smokes, supplies, recentKills, capOwners, vp, phaseTick };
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
    if (k.unscored) continue;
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
    if (u.spawnMs > tMs || u.fa?.scenario) continue;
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
  const unscored = new Set<number>();
  for (const k of replay.kills) {
    if (k.t > scopeMs) break;
    if (deadByNet.has(k.victimNetId)) continue;
    deadByNet.add(k.victimNetId);
    if (k.unscored) {
      unscored.add(k.victimNetId);
      continue;
    }
    if (k.killerTeam !== null && k.killerTeam !== k.victimTeam) {
      kCountByNet.set(k.killerNetId, (kCountByNet.get(k.killerNetId) ?? 0) + 1);
      kPtsByNet.set(k.killerNetId, (kPtsByNet.get(k.killerNetId) ?? 0) + k.victimCost);
    }
  }

  const map = new Map<string, SortieRow>();
  for (const tr of replay.units) {
    if (tr.spawnMs > scopeMs || tr.fa?.scenario) continue;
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
    if (deadByNet.has(tr.netId) && !unscored.has(tr.netId)) {
      row.losses++;
      row.lossPts += tr.cost || def.cost;
    }
    row.netIds.push(tr.netId);
  }

  const rows = [...map.values()].sort((a, b) => b.count - a.count || b.killPts - a.killPts || b.cost - a.cost);
  return { byCat, totalAlpha, totalBravo, rows };
}

// ---------- 固定阵营视角：全队真实 3D 探测判定 ----------

export interface TeamSpottingResult {
  spottedUnits: Set<number>;
  spottedSupplies: Set<number>;
}

/** AltitudeChange (能力 6) 是切换指令。AltitudeSystem 用实际离地高度判档，
 * 上升超过 100 + 0.4 × (400 - 100) 时切高空，下降到 0.3 档时切低空。
 * 过渡区回查此前最近的明确档位，保证拖动和连续播放的判定一致。 */
export function faHighPlane(track: ReplayUnitTrack, altitude: number, t: number, hf: HeightField): boolean {
  const low = track.fa && lastAt(track.fa.lowAltitude, t);
  if (low) return !low.active;
  if (altitude <= 190 || altitude > 220) return altitude > 220;
  let i = upperBound(track.t, t);
  while (altitude > 190 && altitude <= 220 && i > 0) {
    i--;
    altitude = track.elev[i] - hf.ground(track.x[i], track.y[i]);
  }
  return altitude > 220;
}

/** 计算 team（0=Alpha / 1=Bravo）在当前帧基于真实 3D 地形/建筑/林地/烟幕与改装观瞄发现的敌方单位与补给堆 */
export function computeTeamSpotted(
  frame: ReplayFrame,
  team: 0 | 1,
  hf: HeightField,
  scenery: Scenery,
  previous?: TeamSpottingResult,
): TeamSpottingResult {
  const spottedUnits = new Set<number>();
  const spottedSupplies = new Set<number>();
  const fa = frame.fa;
  const profile = fa?.detection;

  interface Obs {
    x: number;
    y: number;
    eye: number;
    inBuilding: boolean;
    footprints?: readonly RubbleFootprint[];
    vGround: number;
    vLow: number;
    vHigh: number;
    vHeli: number;
    highPlane: boolean;
  }
  const observers: Obs[] = [];
  for (const u of frame.units) {
    if (u.track.team !== team || u.inTransport || u.track.fa?.scenario) continue;
    if (u.track.fa?.deathMs !== undefined && u.track.fa.deathMs <= frame.tMs) continue;
    if (!hf.inside(u.x, u.y)) continue;
    const def = trackUnitDef(u.track);
    if (!def) continue;
    const vg = def.vision[0] || 0;
    const vl = def.vision[1] || 0;
    const vh = def.vision[2] || 0;
    if (vg <= 0 && vl <= 0 && vh <= 0) continue;
    let eye = Math.max(1.8, def.h || 2);
    let footprints: readonly RubbleFootprint[] | undefined;
    const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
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
    const air = fa && faOptics(fa, def, activeRadar(fa, u.track.fa, frame.tMs));
    observers.push({
      x: u.x, y: u.y, eye, inBuilding: u.inBuilding, footprints, vGround: vg,
      vLow: air?.low ?? vl, vHigh: air?.high ?? vh, vHeli: air?.heli ?? vl,
      highPlane: !!fa && def.type === "Plane" && faHighPlane(u.track, alt, frame.tMs, hf),
    });
  }
  if (observers.length === 0) return { spottedUnits, spottedSupplies };

  for (const e of frame.units) {
    if (e.track.team === team || e.inTransport) continue;
    if (e.track.fa?.deathMs !== undefined && e.track.fa.deathMs <= frame.tMs) continue;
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
    const baseStealth = def?.stealth ?? 1;
    const cover = isAir ? 1 : e.inBuilding ? profile?.buildingCover ?? 2
      : hf.cover(e.x, e.y) === FOREST ? profile?.forestCover ?? 2 : 1;
    const reveal = e.firing ? 1.5 : 1;
    const mult = Math.max(1 / 1.5, (baseStealth * cover) / reveal);
    const state = e.track.fa;
    const lastShot = state && lastAt(state.shots, frame.tMs);
    const flash = profile ? flashAt(profile, lastShot, frame.tMs) : 1;
    const lock = state && lastAt(state.locks, frame.tMs);
    const highPlane = fa && isPlane ? faHighPlane(e.track, alt, frame.tMs, hf) : alt > 65;
    // 首次发现前没有点亮惩罚。丢失视线后清除，跳转时由仍有效的锁定事件重建。
    let spotted = 1;
    if (profile && (previous?.spottedUnits.has(e.track.netId) || (lock && lock.end > frame.tMs))) {
      const penalty = e.inBuilding ? profile.buildingPenalty : profile.spottedPenalty;
      spotted = lastShot && frame.tMs - lastShot.t < profile.quietAfterMs
        ? penalty : Math.min(profile.quietSpottedPenalty, penalty);
    }

    for (const f of observers) {
      const high = f.highPlane || highPlane;
      const optics = isPlane ? (high ? f.vHigh || f.vLow : f.vLow || f.vHigh) : isHeli ? f.vHeli : f.vGround;
      if (optics <= 0) continue;
      const dist = Math.hypot(e.x - f.x, e.y - f.y);
      const maxR = profile
        ? faSpotRange(profile, optics, baseStealth, flash, spotted, cover, !isAir)
        : Math.max(MIN_DETECT_DIST, optics / mult);
      if (dist > maxR) continue;
      const los = hf.lineOfSight([f.x, f.y], [e.x, e.y], f.eye, eyeE, {
        clearA: f.inBuilding ? 30 : 8,
        clearB: e.inBuilding ? 30 : 8,
        ignoreA: f.footprints,
        ignoreB: eFootprints,
        ignoreForest: isPlane,
        mechanics: profile,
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
      const maxR = profile
        ? faSpotRange(profile, f.vGround, profile.supplyAntiVisible, 1,
          previous?.spottedSupplies.has(s.netId) ? profile.quietSpottedPenalty : 1,
          hf.cover(s.x, s.y) === FOREST ? profile.forestCover : 1)
        : Math.max(MIN_DETECT_DIST, f.vGround);
      if (dist > maxR) continue;
      const los = hf.lineOfSight([f.x, f.y], [s.x, s.y], f.eye, 1.8, {
        clearA: f.inBuilding ? 30 : 8,
        clearB: 8,
        ignoreA: f.footprints,
        mechanics: profile,
      });
      if (los.visible && los.requiredOptics <= maxR) {
        spottedSupplies.add(s.netId);
        break;
      }
    }
  }

  return { spottedUnits, spottedSupplies };
}
