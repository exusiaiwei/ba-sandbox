// 《断箭》1.3+ .replay.zip 二进制流解析器、时间轴采样引擎与可疑直瞄射击审计。
// 协议由 GameAssembly.dll / GalaxyCoreCommon + fight_*.replay.zip 实测验证。
import { FOREST, FOREST_HEIGHT, MIN_DETECT_DIST, type HeightField, type LosResult, type RubbleFootprint, type SmokePuff } from "./heightfield";
import type { Cap, MapEntry } from "./maps";
import type { Scenery } from "./scenery";
import { CAT_ORDER, optionIdsToMods, resolveUnit, SPEC_SHORT, unitDef, type UnitDef } from "./units";
import { ZipReader } from "./zip";

export interface ReplayHeader {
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
}

/** 同队玩家区分调色板：Alpha 蓝方使用冷色调家族，Bravo 红方使用暖色调家族，一眼分辨阵营与具体玩家 */
export const ALPHA_PALETTE = ["#3b82f6", "#22d3ee", "#818cf8", "#34d399", "#38bdf8", "#a78bfa", "#2dd4bf"] as const;
export const BRAVO_PALETTE = ["#ef4444", "#fb923c", "#f472b6", "#facc15", "#e879f9", "#fb7185", "#f59e0b"] as const;

/** 游戏内全部可玩专精 ID → 规范中文简写（统一复用 units.ts 的 SPEC_SHORT） */
export const SPEC_ZH: Record<number, string> = SPEC_SHORT;

/** 全部间接火力烟幕弹药 ID（迫击炮 / 榴弹炮 / 火箭炮烟幕弹，来源：database.json Ammunitions GenerateSmoke=true） */
const ARTY_SMOKE_AMMO: Record<number, { r: number; durMs: number; speed: number }> = {
  68: { r: 50, durMs: 60000, speed: 300 },  // 152mm 2A64 M1 SMK
  73: { r: 30, durMs: 60000, speed: 280 },  // 122mm Grad SMK
  87: { r: 50, durMs: 60000, speed: 400 },  // 120mm M121 SMK
  132: { r: 50, durMs: 60000, speed: 300 }, // 81mm M252 SMK
  136: { r: 50, durMs: 60000, speed: 300 }, // 82mm Obus SMK
  149: { r: 50, durMs: 60000, speed: 300 }, // 155mm M109A6 SMK
  152: { r: 50, durMs: 60000, speed: 300 }, // 155mm M109A7 SMK
  192: { r: 50, durMs: 60000, speed: 400 }, // 120mm 2A51 SMK
  193: { r: 50, durMs: 60000, speed: 400 }, // 120mm 2A51M SMK
  237: { r: 50, durMs: 60000, speed: 300 }, // 152mm 2A33 SMK
  349: { r: 50, durMs: 60000, speed: 300 }, // 152mm 2A64 M2 SMK
  414: { r: 50, durMs: 60000, speed: 400 }, // 120mm 2A80 Vena SMK
  420: { r: 50, durMs: 60000, speed: 405 }, // 105mm M20 SMK
  606: { r: 50, durMs: 60000, speed: 300 }, // 155mm M109A5O SMK
  612: { r: 50, durMs: 60000, speed: 300 }, // 155mm K9EST SMK
};

export interface ReplayPlayer {
  id: number;
  name: string;
  /** 0 = Alpha（蓝）, 1 = Bravo（红） */
  team: 0 | 1;
  /** 玩家专属识别色（同队内彼此区分） */
  color: string;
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
  /** 0 = 存活至终局, 1 = 撤离/退还, 2 = 阵亡 */
  deathReason: number;
  killerNetId: number;
  /** 紧凑关键帧（沙盘坐标：x 向东, y = H - z 向南, elev = 世界高度, yaw = 沙盘绕 Y 朝向） */
  t: Uint32Array;
  x: Float32Array;
  y: Float32Array;
  elev: Float32Array;
  yaw: Float32Array;
  garrison: GarrisonEvent[];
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
  t: number;
  killerNetId: number;
  victimNetId: number;
  killerClientId: number;
  victimClientId: number;
  killerTeam: 0 | 1;
  victimTeam: 0 | 1;
  victimCost: number;
  x: number;
  y: number;
}

export interface ReplayCapEvent {
  t: number;
  capIdx: number;
  /** -1 = 中立, 0 = Alpha 蓝方, 1 = Bravo 红方 */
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

export interface ReplayAnomaly {
  id: number;
  t: number;
  kind: "smoke" | "forest";
  shooterNetId: number;
  targetNetId: number;
  shooterPos: [number, number];
  targetPos: [number, number];
  shooterEye: number;
  targetEye: number;
  dist: number;
  smokeMeters: number;
  forestMeters: number;
  requiredOptics: number;
  shooterOptics: number;
  shotCount: number;
  los: LosResult;
}

export interface SampledUnit {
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

export function playerColor(replay: ParsedReplay, clientId: number, team: 0 | 1): string {
  return replay.players.get(clientId)?.color ?? (team === 0 ? ALPHA_PALETTE[0] : BRAVO_PALETTE[0]);
}

const resolvedTrackCache = new WeakMap<ReplayUnitTrack, UnitDef>();

/** 解析回放单位的真实改装后属性（带 WeakMap 缓存，60fps 零额外分配） */
export function trackUnitDef(track: ReplayUnitTrack | undefined): UnitDef | undefined {
  if (!track) return undefined;
  const cached = resolvedTrackCache.get(track);
  if (cached) return cached;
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

/** 内置全部 22 张对战地图 Unity 场景名 → slug 兜底表（即使客户端缓存了旧版不含 scene 字段的 maps/index.json 也能 100% 精准匹配） */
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
}

interface RawPlayers {
  players?: { id: number; name: string; teamSide: string; slotIdx: number; country: string }[];
}

interface RawModel {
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
      Specs?: string;
      OldRating?: number;
    }[];
  };
  Details?: {
    UnitInfos?: { UnitId: number; Cost: number; Options?: number[] }[];
    Units?: Record<string, { NetId: number; InfoIndex: number; ClientId: number }>;
    UnitDeaths?: { Time: number; KillerNetId: number; VictimNetId: number }[];
  };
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
  const header: ReplayHeader = {
    fightId: meta.fightId ?? model.Id ?? 0,
    mapSceneName: meta.mapSceneName ?? meta.mapName ?? "",
    mapName: meta.mapName ?? meta.mapSceneName ?? "",
    mapId: meta.mapId ?? model.MapId ?? 0,
    durationMs: Math.round(((meta.matchDurationSeconds ?? model.Duration ?? 0) as number) * 1000),
    savedUtc: meta.savedUtc ?? "",
    lobbyType: meta.lobbyType ?? "",
    winnerTeam: model.WinnerTeam ?? -1,
    eloLow: Math.round(model.EloLow ?? 0),
    eloHigh: Math.round(model.EloHigh ?? 0),
  };
  return { zip, header };
}

interface MutableUnit {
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
      color: team === 0 ? ALPHA_PALETTE[0] : BRAVO_PALETTE[0],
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
      players.set(id, { id, name: names[i] ?? `Alpha ${i + 1}`, team: 0, color: ALPHA_PALETTE[0], country: "", slotIdx: i, elo: 0, specs: [], unitsSpawned: 0, kills: 0, losses: 0, killPts: 0, lossPts: 0 }));
    bravos.forEach((id, i) =>
      players.set(id, { id, name: names[alphas.length + i] ?? `Bravo ${i + 1}`, team: 1, color: BRAVO_PALETTE[0], country: "", slotIdx: i, elo: 0, specs: [], unitsSpawned: 0, kills: 0, losses: 0, killPts: 0, lossPts: 0 }));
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
  // 同队内按 slotIdx 依次分配区分色
  for (const team of [0, 1] as const) {
    const pal = team === 0 ? ALPHA_PALETTE : BRAVO_PALETTE;
    const list = [...players.values()].filter((p) => p.team === team).sort((a, b) => a.slotIdx - b.slotIdx || a.id - b.id);
    list.forEach((p, idx) => {
      p.color = pal[idx % pal.length];
    });
  }

  const unitInfos = model.Details?.UnitInfos ?? [];
  const detailUnits = model.Details?.Units ?? {};
  const deathByVictim = new Map<number, { killerNetId: number; timeSec: number }>();
  for (const d of model.Details?.UnitDeaths ?? []) {
    deathByVictim.set(d.VictimNetId, { killerNetId: d.KillerNetId, timeSec: d.Time });
  }

  const teamOf = (clientId: number): 0 | 1 => players.get(clientId)?.team ?? 0;

  const unitsMap = new Map<number, MutableUnit>();
  const missilesMap = new Map<number, MutableMissile>();
  const suppliesMap = new Map<number, MutableSupply>();
  const lastSmokeByUnit = new Map<number, { t: number; x: number; y: number; count: number }>();
  const shots: ReplayShot[] = [];
  const smokes: ReplaySmoke[] = [];
  const kills: ReplayKill[] = [];
  const vpScores: ReplayScore[] = [{ t: 0, alpha: 0, bravo: 0 }];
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
        const cdataOpts: number[] = [];
        for (const f of cf) {
          if (f.fn === 1 && f.v !== undefined && !unitId) unitId = f.v;
          else if (f.fn === 6 && f.f !== undefined) maxHp = f.f;
          else if (f.fn === 7 && f.v !== undefined) cdataOpts.push(f.v);
          else if (f.fn === 9 && f.b && f.b.length > 0) inTransport = true;
          else if (f.fn === 30 && f.v !== undefined && !cost) cost = f.v;
        }
        const optionIds = info?.Options?.length ? [...info.Options] : cdataOpts;
        const owner = det?.ClientId ?? clientId;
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
        };
        pushUnitKf(u, tMs, true);
        unitsMap.set(netId, u);
        const pl = players.get(owner);
        if (pl) pl.unitsSpawned++;
      } else if (prefab === "Supply") {
        const cf = parseProto(cdata);
        let pts = 0;
        let owner = clientId;
        for (const f of cf) {
          if (f.fn === 1 && f.f !== undefined) pts = f.f;
          else if (f.fn === 9 && f.v !== undefined && f.v > 0) owner = f.v;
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
        const m: MutableMissile = {
          netId,
          clientId,
          team: teamOf(clientId),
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
    } else if (op === 0xdd && pkt.length > 8 && suppliesMap.size > 0) {
      // 实体属性同步包：捕获补给堆剩余补给点实时消耗（a2 03 04 <float32>）
      let off = 6;
      const [cnt, o1] = readVarint(pkt, off);
      off = o1;
      for (let i = 0; i < cnt && off < pkt.length; i++) {
        const [nidR, oN] = readVarint(pkt, off);
        const [plen, oP] = readVarint(pkt, oN);
        const pEnd = Math.min(pkt.length, oP + plen);
        const netId = zigzag(nidR);
        const sp = suppliesMap.get(netId);
        if (sp && plen >= 7 && oP + 7 <= pkt.length && pkt[oP] === 0xa2 && pkt[oP + 1] === 0x03 && pkt[oP + 2] === 0x04) {
          const val = pdv.getFloat32(oP + 3, true);
          if (Number.isFinite(val) && val >= 0 && val <= 100000) {
            const lastT = sp.ptT[sp.ptT.length - 1];
            const lastV = sp.ptV[sp.ptV.length - 1];
            if (Math.abs(val - lastV) >= 25 || tMs - lastT >= 1000) {
              sp.ptT.push(tMs);
              sp.ptV.push(val);
            }
          }
        }
        off = pEnd;
      }
    } else if (op === 0x02 && pkt.length > 6) {
      // RouteNetEntity: WeaponShot / UnitAbility / LoadUnit / UnloadUnit
      const ext = pkt[1];
      let off = 4;
      const [nidR, o1] = readVarint(pkt, off);
      const netId = zigzag(nidR);
      off = o1 + 1; // skip sub-byte 0x00
      const [plen, o2] = readVarint(pkt, off);
      const plEnd = Math.min(pkt.length, o2 + plen);

      if (ext === 0x64) {
        // WeaponEvent -> WeaponShot (101)
        const pf = parseProto(pkt, o2, plEnd);
        let code = 0;
        let inner: Uint8Array | undefined;
        for (const f of pf) {
          if (f.fn === 1 && f.v !== undefined) code = f.v;
          else if (f.fn === 3 && f.b) inner = f.b;
        }
        if (code === 101 && inner) {
          const i1 = parseProto(inner);
          const shotBuf = i1.find((f) => f.fn === 1 && f.b)?.b;
          if (shotBuf) {
            const sp = parseProto(shotBuf);
            let targetNetId = 0;
            let weaponSlot = 0;
            let pitchDeg = 315;
            let gx = 0;
            let gy = 0;
            let gBuf: Uint8Array | undefined;
            for (const f of sp) {
              if (f.fn === 1 && f.f !== undefined) pitchDeg = f.f;
              else if (f.fn === 3 && f.v !== undefined) weaponSlot = f.v;
              else if (f.fn === 5 && f.b && f.b.length > 0) gBuf = f.b;
              else if (f.fn === 6 && f.v !== undefined) targetNetId = f.v;
            }
            if (gBuf) {
              const gp = parseProto(gBuf);
              let rawX = 0;
              let rawZ = 0;
              for (const gf of gp) {
                if (gf.fn === 1 && gf.f !== undefined) rawX = gf.f;
                else if (gf.fn === 3 && gf.f !== undefined) rawZ = gf.f;
              }
              gx = rawX;
              gy = mapH - rawZ;
            }
            if (targetNetId > 0 || (gx !== 0 && gy !== 0)) {
              shots.push({ t: tMs, shooterNetId: netId, targetNetId, gx, gy, weaponSlot });
            }
            // 识别迫击炮/榴弹炮/火箭炮烟幕弹（fn3 = Ammunition.Id），按射程与仰角估算落地时刻生成完整炮击烟幕墙
            const smSpec = ARTY_SMOKE_AMMO[weaponSlot];
            if (smSpec && gx !== 0 && gy !== 0) {
              const u = unitsMap.get(netId);
              if (u) {
                const dist = Math.hypot(gx - u.px, gy - (mapH - u.pz));
                const elevDeg = Math.max(15, Math.min(78, pitchDeg > 180 ? 360 - pitchDeg : Math.abs(pitchDeg) || 45));
                const vHoriz = Math.max(45, smSpec.speed * Math.cos((elevDeg * Math.PI) / 180));
                const flightMs = Math.round(Math.max(1500, Math.min(24000, (dist / vHoriz) * 1000)));
                const landT = tMs + flightMs;
                smokes.push({
                  t: landT,
                  endT: landT + smSpec.durMs,
                  x: gx,
                  y: gy,
                  r: smSpec.r,
                  unitNetId: netId,
                  team: u.team,
                  source: "arty",
                });
                artySmokes++;
              }
            }
          }
        }
      } else if (ext === 0xaa) {
        // UnitAbility -> Smoke (1)。注：单位在补给点补充烟幕弹时也会发 type=1，此时剩余数量 count 增加而非减少
        const pf = parseProto(pkt, o2, plEnd);
        const abBuf = pf.find((f) => f.fn === 1 && f.b)?.b;
        if (abBuf) {
          const ap = parseProto(abBuf);
          const ability = ap.find((f) => f.fn === 1)?.v ?? 0;
          if (ability === 1) {
            const count = ap.find((f) => f.fn === 3)?.v ?? 0;
            const u = unitsMap.get(netId);
            if (u) {
              const sx = u.px;
              const sy = mapH - u.pz;
              const prev = lastSmokeByUnit.get(netId);
              if (prev && count > prev.count) {
                // 烟幕弹药补给，不生成烟幕
                prev.count = count;
              } else if (!prev || tMs - prev.t >= 4000 || Math.hypot(sx - prev.x, sy - prev.y) >= 18) {
                lastSmokeByUnit.set(netId, { t: tMs, x: sx, y: sy, count });
                const def = unitDef(u.unitId);
                smokes.push({
                  t: tMs,
                  endT: tMs + 30000, // 游戏 database.json: SmokeDuration = 30s
                  x: sx,
                  y: sy,
                  r: def?.type === "Infantry" ? 30 : 35, // database.json: 步兵 30 m / 载具 35 m（引擎米）
                  unitNetId: netId,
                  team: u.team,
                  source: "unit",
                });
              } else {
                prev.count = count;
              }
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
        if (code === 3) {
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
                const team: 0 | 1 = teamCode === 4 ? 1 : teamCode === 1 ? 0 : teamOf(cid);
                rawCaps.push({ t: tMs, zoneId, owner: captured ? team : -1, clientId: cid });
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
    const baseDef = unitDef(u.unitId);
    const mods = baseDef ? optionIdsToMods(baseDef, u.optionIds) : undefined;
    const def = baseDef ? resolveUnit(baseDef, mods) : undefined;
    const isAir = def?.type === "Plane" || def?.type === "Helicopter";
    let deathReason = 0;
    let despawnMs = finalDuration + 1000;
    let killMs = -1;

    if (u.killerNetId > 0) {
      // 真实被击毁（位于 Details.UnitDeaths）
      deathReason = 2;
      killMs = u.d4Ms >= 0
        ? Math.max(u.spawnMs, u.d4Ms - 30000)
        : matchStartSec > 0 && u.deathTimeSec > 0
          ? Math.max(u.spawnMs, Math.min(finalDuration, Math.round((u.deathTimeSec - matchStartSec) * 1000)))
          : finalDuration;
      if (isAir) {
        // 飞机/直升机被击落后会继续坠落 2–5 秒再撞地：保留完整坠机动画，裁掉撞地后 25–28 s 的静态残骸
        const impactMs = Math.max(killMs, Math.min(u.d4Ms >= 0 ? u.d4Ms : finalDuration, u.lastMoveT + 250));
        despawnMs = impactMs;
      } else {
        despawnMs = killMs;
      }
    } else if (u.d4Ms >= 0) {
      // 返回基地 / 撤出战场（不在 UnitDeaths 中）：绝不计入击杀或战损，并裁掉离场后 30–34 s 的边缘滞留
      deathReason = 1;
      const rtbExit = Math.max(u.d4Ms - 35000, Math.min(u.d4Ms - 30000, u.lastMoveT + 300));
      despawnMs = Math.max(u.spawnMs, rtbExit);
    }

    const track: ReplayUnitTrack = {
      netId: u.netId,
      unitId: u.unitId,
      optionIds: u.optionIds,
      mods,
      clientId: u.clientId,
      team: u.team,
      cost: u.cost || def?.cost || 0,
      maxHp: u.maxHp,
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
    };
    units.push(track);
    unitByNetId.set(track.netId, track);
    if (killMs >= 0) pendingKills.push({ u, track, killMs, impactMs: despawnMs });
  }

  for (const pk of pendingKills) {
    const posAt = sampleUnitAt(pk.track, pk.impactMs) ?? {
      x: pk.track.x[pk.track.x.length - 1] ?? 0,
      y: pk.track.y[pk.track.y.length - 1] ?? 0,
    };
    const kTrack = unitByNetId.get(pk.u.killerNetId);
    const killerClientId = kTrack?.clientId ?? 0;
    const killerTeam: 0 | 1 = kTrack ? kTrack.team : pk.u.team === 0 ? 1 : 0;
    const victimCost = pk.track.cost;
    kills.push({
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
    const vPl = players.get(pk.u.clientId);
    if (vPl) {
      vPl.losses++;
      vPl.lossPts += victimCost;
    }
    const kPl = players.get(killerClientId);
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
      const def = unitDef(tr.unitId);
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
  const phaseEndsMs = vpScores.filter((v) => v.t > 60000 && v.t < finalDuration - 10000).map((v) => v.t);
  if (phaseEndsMs.length === 0 && finalDuration > 960000) {
    if (finalDuration > 960000) phaseEndsMs.push(960000);
    if (finalDuration > 1860000) phaseEndsMs.push(1860000);
  }

  return {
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
    capCount: caps.length,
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

export function sampleUnitAt(track: ReplayUnitTrack, tMs: number): { x: number; y: number; elev: number; yaw: number; inBuilding: boolean; inTransport: boolean } | null {
  if (tMs < track.spawnMs || tMs > track.despawnMs || track.t.length === 0) return null;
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
    units.push({
      track,
      x: s.x,
      y: s.y,
      elev: s.elev,
      yaw: s.yaw,
      inBuilding: s.inBuilding,
      inTransport: s.inTransport,
      firing: firingSet.has(track.netId),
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
  const idx = upperBound(e.t, tMs);
  const i = Math.max(0, Math.min(e.t.length - 1, idx - 1));
  return { pts: e.pts[i], inc: e.inc[i] };
}

export interface LivePlayerKD {
  kills: number;
  losses: number;
  killPts: number;
  lossPts: number;
  spawned: number;
}

export interface LiveKDSummary {
  alphaKillPts: number;
  bravoKillPts: number;
  alphaKills: number;
  bravoKills: number;
  byPlayer: Map<number, LivePlayerKD>;
}

/** 计算截至 tMs 的双方实时点数战损比（K/D 占比），用于衡量各阶段优势 */
export function computeLiveKD(replay: ParsedReplay, tMs: number): LiveKDSummary {
  const byPlayer = new Map<number, LivePlayerKD>();
  for (const p of replay.players.values()) {
    byPlayer.set(p.id, { kills: 0, losses: 0, killPts: 0, lossPts: 0, spawned: 0 });
  }
  for (const u of replay.units) {
    if (u.spawnMs <= tMs) {
      const row = byPlayer.get(u.clientId);
      if (row) row.spawned++;
    }
  }
  let alphaKillPts = 0;
  let bravoKillPts = 0;
  let alphaKills = 0;
  let bravoKills = 0;
  for (const k of replay.kills) {
    if (k.t > tMs) break;
    if (k.killerTeam === 0 && k.victimTeam === 1) {
      alphaKillPts += k.victimCost;
      alphaKills++;
    } else if (k.killerTeam === 1 && k.victimTeam === 0) {
      bravoKillPts += k.victimCost;
      bravoKills++;
    }
    const kp = byPlayer.get(k.killerClientId);
    if (kp && k.killerTeam !== k.victimTeam) {
      kp.kills++;
      kp.killPts += k.victimCost;
    }
    const vp = byPlayer.get(k.victimClientId);
    if (vp) {
      vp.losses++;
      vp.lossPts += k.victimCost;
    }
  }
  return { alphaKillPts, bravoKillPts, alphaKills, bravoKills, byPlayer };
}

/**
 * 异常射击审计（基于逆向确认的 IsTargetShootable 规则）：
 * 游戏正常规则下，若射手自身未看见目标，即使有队友点亮，穿过烟幕（>0.5 m）或超过 45 引擎米（界面 90 m）树林也禁止直瞄射击；
 * 若外挂拉高视野上限使 TargetVisible 恒为真，就会绕过这两个检查，产生「穿烟直瞄」或「超深林直瞄」。
 */
export function scanReplayAnomalies(replay: ParsedReplay, hf: HeightField, scenery: Scenery): ReplayAnomaly[] {
  const isIndirectRole = (u: UnitDef | undefined) => {
    if (!u) return true;
    if (u.type === "Plane" || u.type === "Helicopter") return true;
    const r = (u.role ?? "").toLowerCase();
    return r.includes("artillery") || r.includes("mortar") || r.includes("mlrs") || r.includes("air defense") || r.includes("aa") || u.cat === "Support";
  };

  // 按 (shooter, target, 10s 时间窗) 聚类，避免连射机炮刷屏
  const grouped = new Map<string, ReplayAnomaly>();
  let nextId = 1;
  let smStart = 0;

  for (const s of replay.shots) {
    if (s.targetNetId <= 0) continue;
    while (smStart < replay.smokes.length && replay.smokes[smStart].endT - 3000 < s.t) smStart++;
    const shooter = replay.unitByNetId.get(s.shooterNetId);
    const target = replay.unitByNetId.get(s.targetNetId);
    if (!shooter || !target || shooter.team === target.team) continue;

    const uS = trackUnitDef(shooter);
    const uT = trackUnitDef(target);
    if (isIndirectRole(uS)) continue;
    if (uT && (uT.type === "Plane" || uT.type === "Helicopter")) continue;

    const sp = sampleUnitAt(shooter, s.t);
    const tp = sampleUnitAt(target, s.t);
    if (!sp || !tp) continue;
    if (sp.inTransport || tp.inTransport) continue;
    if (!hf.inside(sp.x, sp.y) || !hf.inside(tp.x, tp.y)) continue;

    const dist = Math.hypot(tp.x - sp.x, tp.y - sp.y);
    if (dist <= MIN_DETECT_DIST + 10) continue;

    // 同步该时刻场上已完全展开的活跃烟幕（载具自烟跳过展开前 4s / 消散前 3s 并缩 7m；炮击烟幕因存在弹道散布，采用更保守的核心半径与 6s 落地窗口防误报）
    const puffs: SmokePuff[] = [];
    for (let si = smStart; si < replay.smokes.length; si++) {
      const sm = replay.smokes[si];
      const padStart = sm.source === "arty" ? 6000 : 4000;
      const padEnd = sm.source === "arty" ? 4000 : 3000;
      if (sm.t + 4000 > s.t) break;
      if (s.t < sm.t + padStart || s.t > sm.endT - padEnd) continue;
      const dS = Math.hypot(sm.x - sp.x, sm.y - sp.y);
      const dT = Math.hypot(sm.x - tp.x, sm.y - tp.y);
      // 目标或射手紧贴烟心（如刚倒车进自烟/烟边）时不计入“隔烟穿射”
      if (dS <= sm.r + 4 || dT <= sm.r + 4) continue;
      const effR = sm.source === "arty" ? Math.max(14, sm.r * 0.62) : Math.max(10, sm.r - 7);
      puffs.push({ x: sm.x, y: sm.y, r: effR });
    }
    hf.setSmokes(puffs);

    // 估算双方真实眼高（驻楼取真实 ShootPosition，并附带所在建筑精确足迹避免大型建筑自遮挡）
    let eyeS = Math.max(1.8, uS?.h ?? 2.2);
    let bS = null;
    if (sp.inBuilding) {
      bS = scenery.garrisonAt(sp.x, sp.y);
      if (bS && bS.intactEye > eyeS) eyeS = bS.intactEye;
    } else if (sp.elev - hf.ground(sp.x, sp.y) > FOREST_HEIGHT) {
      eyeS = sp.elev - hf.ground(sp.x, sp.y);
    }
    let eyeT = Math.max(1.8, uT?.h ?? 2.0);
    let bT = null;
    if (tp.inBuilding) {
      bT = scenery.garrisonAt(tp.x, tp.y);
      if (bT && bT.intactEye > eyeT) eyeT = bT.intactEye;
    }

    const losOpts = {
      clearA: sp.inBuilding ? 30 : 10,
      clearB: tp.inBuilding ? 30 : 10,
      ignoreA: bS?.footprints,
      ignoreB: bT?.footprints,
    };
    const los = hf.lineOfSight([sp.x, sp.y], [tp.x, tp.y], eyeS, eyeT, losOpts);

    // 留足改装观瞄升级（最高约 ×1.25）与目标开火暴露（MAX_ANTI_VISIBLE = ×1.5）的合法上界：×1.875 → 取 ×2.05 作为高置信度异常线
    const shooterOptics = uS?.vision[0] ?? 1200;
    const legalCap = shooterOptics * 2.05;
    let kind: "smoke" | "forest" | null = null;
    if (los.smokeMeters >= 14 && los.requiredOptics > legalCap && los.physicalVisible) {
      kind = "smoke";
    } else if (los.forestMeters >= 72 && los.requiredOptics > legalCap && los.physicalVisible) {
      kind = "forest";
    }
    if (!kind) continue;

    // 二次保守复核 1：林缘 / 烟边擦边校验（在车体与瞄准容差 ±10 m 内若存在合法通视线，说明只是擦林角/烟边，不报异常）
    const nx = -(tp.y - sp.y) / dist;
    const ny = (tp.x - sp.x) / dist;
    const jitterChecks: [[number, number], [number, number]][] = [
      [[sp.x, sp.y], [tp.x + nx * 10, tp.y + ny * 10]],
      [[sp.x, sp.y], [tp.x - nx * 10, tp.y - ny * 10]],
      [[sp.x + nx * 7, sp.y + ny * 7], [tp.x, tp.y]],
      [[sp.x - nx * 7, sp.y - ny * 7], [tp.x, tp.y]],
    ];
    let grazingOk = false;
    for (const [ja, jb] of jitterChecks) {
      if (!hf.inside(ja[0], ja[1]) || !hf.inside(jb[0], jb[1])) continue;
      const jl = hf.lineOfSight(ja, jb, eyeS, eyeT, losOpts);
      if (kind === "forest" && (jl.forestMeters <= 45 || jl.requiredOptics <= legalCap * 0.9)) {
        grazingOk = true;
        break;
      }
      if (kind === "smoke" && (jl.smokeMeters <= 4 || jl.requiredOptics <= legalCap * 0.9)) {
        grazingOk = true;
        break;
      }
    }
    if (grazingOk) continue;

    // 二次保守复核 2：瞄准惯性窗口（检查开火前 1.5 s 双方位置，若刚入林/入烟时延续连射，不报异常）
    const spPrev = sampleUnitAt(shooter, s.t - 1500);
    const tpPrev = sampleUnitAt(target, s.t - 1500);
    if (spPrev && tpPrev && hf.inside(spPrev.x, spPrev.y) && hf.inside(tpPrev.x, tpPrev.y)) {
      const prevLos = hf.lineOfSight([spPrev.x, spPrev.y], [tpPrev.x, tpPrev.y], eyeS, eyeT, losOpts);
      if (kind === "forest" && (prevLos.forestMeters <= 45 || prevLos.requiredOptics <= legalCap * 0.9)) continue;
      if (kind === "smoke" && (prevLos.smokeMeters <= 4 || prevLos.requiredOptics <= legalCap * 0.9)) continue;
    }

    const bucket = `${kind}:${shooter.netId}:${target.netId}:${Math.floor(s.t / 10000)}`;
    const exist = grouped.get(bucket);
    if (exist) {
      exist.shotCount++;
    } else {
      grouped.set(bucket, {
        id: nextId++,
        t: s.t,
        kind,
        shooterNetId: shooter.netId,
        targetNetId: target.netId,
        shooterPos: [sp.x, sp.y],
        targetPos: [tp.x, tp.y],
        shooterEye: eyeS,
        targetEye: eyeT,
        dist,
        smokeMeters: los.smokeMeters,
        forestMeters: los.forestMeters,
        requiredOptics: los.requiredOptics,
        shooterOptics,
        shotCount: 1,
        los,
      });
    }
  }

  hf.setSmokes([]);
  return [...grouped.values()].sort((a, b) => a.t - b.t);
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
  liveTMs: number,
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
    deadByNet.add(k.victimNetId);
    if (k.killerNetId > 0 && k.killerTeam !== k.victimTeam) {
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
    if (tr.spawnMs <= liveTMs && liveTMs <= tr.despawnMs) row.alive++;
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

export interface TeamSpottingResult {
  spottedUnits: Set<number>;
  spottedSupplies: Set<number>;
}

/** 计算 team（0=Alpha / 1=Bravo）在当前帧基于真实 3D 地形/建筑/林地/烟幕与改装观瞄发现的敌方单位与补给堆 */
export function computeTeamSpotted(
  frame: ReplayFrame,
  team: 0 | 1,
  hf: HeightField,
  scenery: Scenery,
): TeamSpottingResult {
  const spottedUnits = new Set<number>();
  const spottedSupplies = new Set<number>();

  interface Obs {
    x: number;
    y: number;
    eye: number;
    inBuilding: boolean;
    footprints?: readonly RubbleFootprint[];
    vGround: number;
    vLow: number;
    vHigh: number;
  }
  const observers: Obs[] = [];
  for (const u of frame.units) {
    if (u.track.team !== team || u.inTransport) continue;
    if (!hf.inside(u.x, u.y)) continue;
    const def = trackUnitDef(u.track);
    if (!def) continue;
    const vg = def.vision[0] || 0;
    const vl = def.vision[1] || 0;
    const vh = def.vision[2] || 0;
    if (vg <= 0 && vl <= 0 && vh <= 0) continue;
    let eye = def.type === "Helicopter" ? 40 : Math.max(1.8, def.h || 2);
    let footprints: readonly RubbleFootprint[] | undefined;
    const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
    if (def.type === "Plane" || def.type === "Helicopter") {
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
    observers.push({ x: u.x, y: u.y, eye, inBuilding: u.inBuilding, footprints, vGround: vg, vLow: vl, vHigh: vh });
  }
  if (observers.length === 0) return { spottedUnits, spottedSupplies };

  for (const e of frame.units) {
    if (e.track.team === team || e.inTransport) continue;
    if (!hf.inside(e.x, e.y)) continue;
    const def = trackUnitDef(e.track);
    const isPlane = def?.type === "Plane";
    const isHeli = def?.type === "Helicopter";
    const isAir = isPlane || isHeli;
    const alt = Math.max(0, e.elev - hf.ground(e.x, e.y));
    let eyeE = isHeli ? Math.max(35, alt) : isPlane ? Math.max(60, alt) : Math.max(1.8, def?.h ?? 2);
    let eFootprints: readonly RubbleFootprint[] | undefined;
    if (!isAir && e.inBuilding) {
      const b = scenery.garrisonAt(e.x, e.y);
      if (b) {
        eyeE = b.canEnterNow ? b.eye : Math.max(eyeE, 1.6);
        eFootprints = b.footprints;
      }
    }
    const baseStealth = def?.stealth ?? 1;
    const cover = isAir ? 1 : e.inBuilding ? 2 : hf.cover(e.x, e.y) === FOREST ? 2 : 1;
    const reveal = e.firing ? 1.5 : 1;
    const mult = Math.max(1 / 1.5, (baseStealth * cover) / reveal);

    for (const f of observers) {
      const optics = isPlane ? (alt > 65 ? f.vHigh || f.vLow : f.vLow || f.vHigh) : isHeli ? f.vLow || f.vGround : f.vGround;
      if (optics <= 0) continue;
      const dist = Math.hypot(e.x - f.x, e.y - f.y);
      const maxR = Math.max(MIN_DETECT_DIST, optics / mult);
      if (dist > maxR) continue;
      const los = hf.lineOfSight([f.x, f.y], [e.x, e.y], f.eye, eyeE, {
        clearA: f.inBuilding ? 30 : 8,
        clearB: e.inBuilding ? 30 : 8,
        ignoreA: f.footprints,
        ignoreB: eFootprints,
        ignoreForest: isAir,
      });
      if (los.physicalVisible && (dist <= MIN_DETECT_DIST || (los.smokeMeters < 0.5 && los.requiredOptics * mult <= optics))) {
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
      if (dist > Math.max(MIN_DETECT_DIST, f.vGround)) continue;
      const los = hf.lineOfSight([f.x, f.y], [s.x, s.y], f.eye, 1.8, {
        clearA: f.inBuilding ? 30 : 8,
        clearB: 8,
        ignoreA: f.footprints,
      });
      if (los.physicalVisible && (dist <= MIN_DETECT_DIST || (los.smokeMeters < 0.5 && los.requiredOptics <= f.vGround))) {
        spottedSupplies.add(s.netId);
        break;
      }
    }
  }

  return { spottedUnits, spottedSupplies };
}
