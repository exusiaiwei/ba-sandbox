// .replay.zip 解码层。保留游戏坐标 (x,z) 和原始 ID，既不加载单位表，也不依赖当前地图。
import { packCrit } from "./unit-status.ts";
import { ZipReader } from "./zip.ts";

export interface ReplayHeader {
  /** 扩展声明独立于录像客户端版本。未声明时不根据单位编号猜测。 */
  modName?: string;
  modVersion?: string;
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
}

export interface RawPlayer {
  id: number;
  name: string;
  /** 0 = Alpha, 1 = Bravo */
  team: 0 | 1;
  country: string;
  slotIdx: number;
  elo: number;
  specIds: Uint8Array;
  unitsSpawned: number;
}

export interface GarrisonEvent {
  t: number;
  inBuilding: boolean;
  inTransport: boolean;
}

export interface ReplayUnitData {
  netId: number;
  unitId: number;
  /** 回放原始武器/装备改装选项 ID 列表（来自 replay_model.json Details.UnitInfos.Options 或 0xd2 cdata） */
  optionIds: number[];
  clientId: number;
  team: 0 | 1;
  cost: number;
  maxHp: number;
  spawnMs: number;
  killerNetId: number;
  /** 关键帧与状态只在解码时生成一次，绑定和采样均只读。 */
  t: Uint32Array;
  x: Float32Array;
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
  /** 雷达开关指令，生效时间由绑定时的单位能力决定。 */
  radarOrders?: readonly { t: number; on: boolean }[];
  /** 武器弹药槽总数与实时打空种数关键帧（来自开火 fn9 与 0xd1 code=181 补给回弹） */
  ammoSlots?: number;
  ammoT?: Uint32Array;
  ammoV?: Uint8Array;
}

interface RawUnit extends ReplayUnitData {
  z: Float32Array;
  d4Ms: number;
  lastMoveT: number;
  deathTimeSec: number;
  lost: boolean;
  refunded: boolean;
}

interface MissileLaunch {
  ammoId?: number;
  shooterNetId?: number;
  targetNetId?: number;
}

export interface RawMissile extends MissileLaunch {
  /** 0xd4 的末次变换与移除原因。与飞行中最后一帧分开，避免改动飞行轨迹与点亮。 */
  terminal?: { x: number; z: number; elev: number; reason: number };
  netId: number;
  clientId: number;
  team: 0 | 1;
  spawnMs: number;
  despawnMs: number;
  t: Uint32Array;
  x: Float32Array;
  z: Float32Array;
  elev: Float32Array;
}

interface RawShot {
  t: number;
  shooterNetId: number;
  targetNetId: number;
  gx: number;
  /** 无对地坐标时保持 undefined，不能和坐标轴 z=0 混淆。 */
  gz?: number;
  weaponSlot: number;
  pitchDeg?: number;
  yawDeg?: number;
}

type SmokeEvent =
  | { source: "unit"; t: number; x: number; z: number; unitNetId: number; team: 0 | 1 }
  | { source: "arty"; shot: RawShot; x: number; z: number; pitchDeg: number; team: 0 | 1 };

export interface RawSupply {
  netId: number;
  clientId: number;
  team: 0 | 1;
  spawnMs: number;
  despawnMs: number;
  /** 2 = 被摧毁, 其它 = 耗尽/收回或存至终局 */
  despawnReason: number;
  x: number;
  z: number;
  elev: number;
  initialPoints: number;
  /** 实时剩余补给点变化关键帧（来自 0xdd 同步包） */
  ptT: Uint32Array;
  ptV: Float32Array;
}

export interface ReplayScore {
  t: number;
  alpha: number;
  bravo: number;
}

export interface ReplayPlayerEcon {
  t: Uint32Array;
  /** 可用部署点数 */
  pts: Float32Array;
  /** 每秒净收入 */
  inc: Float32Array;
}

/** 可直接复用或跨线程克隆的解码结果。不持有 ZIP、消息切片或游戏目录。 */
export interface RawReplay {
  header: ReplayHeader;
  players: ReadonlyMap<number, RawPlayer>;
  units: readonly RawUnit[];
  missiles: readonly RawMissile[];
  supplies: readonly RawSupply[];
  shots: readonly RawShot[];
  smokeEvents: readonly SmokeEvent[];
  caps: readonly { t: number; zoneId: number; owner: -1 | 0 | 1; clientId: number }[];
  buildingDestroys: readonly { t: number; bldHash: number; killerNetId: number }[];
  econ: ReadonlyMap<number, ReplayPlayerEcon>;
  vpScores: readonly ReplayScore[];
  phaseScores: readonly ReplayScore[];
  phaseEndsMs: readonly number[];
  matchStartSec: number;
  records: number;
  transformFrames: number;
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

interface RawMeta {
  modName?: string;
  modVersion?: string;
  ModName?: string;
  ModVersion?: string;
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
  ModName?: string;
  ModVersion?: string;
  ClientVersion?: string;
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
    FightStatistic?: { Data?: Record<string, { UnitData?: Record<string, { WasRefunded?: boolean }> }> };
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

// 预读头信息时已经解过 replay_model.json，同一包交给解码器时不用再解压。
const peekedModels = new WeakMap<ZipReader, RawModel>();

function declared(...values: unknown[]) {
  for (const value of values) {
    if (value == null || value === "") continue;
    if (typeof value !== "string") throw new Error("无法识别录像扩展声明");
    if (value.trim()) return value.trim();
  }
}

/** 仅预读元数据，供选图与版本匹配。 */
export async function peekReplayZip(buf: ArrayBuffer): Promise<{ zip: ZipReader; header: ReplayHeader }> {
  const zip = new ZipReader(new Uint8Array(buf));
  const meta = zip.has("metadata.json") ? await zip.readJSON<RawMeta>("metadata.json") : {};
  const model = zip.has("replay_model.json") ? await zip.readJSON<RawModel>("replay_model.json") : {};
  const seconds = meta.matchDurationSeconds ?? model.Duration ?? 0;
  // 在准备地图和切换批注文档之前拒绝损坏的时长。缺失时仍可由会话流推断。
  const durationMs = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(durationMs)) throw new RangeError("无效的回放时长");
  peekedModels.set(zip, model);
  const header: ReplayHeader = {
    clientVersion: model.ClientVersion,
    modName: declared(meta.modName, meta.ModName, model.ModName),
    modVersion: declared(meta.modVersion, meta.ModVersion, model.ModVersion),
    fightId: meta.fightId ?? model.Id ?? 0,
    mapSceneName: meta.mapSceneName ?? meta.mapName ?? "",
    mapName: meta.mapName ?? meta.mapSceneName ?? "",
    mapId: meta.mapId ?? model.MapId ?? 0,
    durationMs,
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
  lastZ: number;
  lastElev: number;
  lastYaw: number;
  ts: number[];
  xs: number[];
  zs: number[];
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
  radarOrders?: { t: number; on: boolean }[];
  flareV: number[];
  ammoRem: Map<number, number>;
  ammoT: number[];
  ammoV: number[];
}

interface MutableMissile extends MissileLaunch {
  terminal?: RawMissile["terminal"];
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
  zs: number[];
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
  z: number;
  elev: number;
  initialPoints: number;
  ptT: number[];
  ptV: number[];
}

/** 解包并一次扫描会话流。仅保留生成轨迹、战报和烟幕所需的原始数据。 */
export async function decodeReplayRaw(zip: ZipReader, header: ReplayHeader): Promise<RawReplay> {
  if (!Number.isFinite(header.durationMs) || header.durationMs < 0) throw new RangeError("无效的回放时长");
  const playersJson = zip.has("players.json") ? await zip.readJSON<RawPlayers>("players.json") : {};
  const model = peekedModels.get(zip) ?? (zip.has("replay_model.json") ? await zip.readJSON<RawModel>("replay_model.json") : {});
  const sb = await zip.readBytes("stream/session.bin");

  const players = new Map<number, RawPlayer>();
  for (const p of playersJson.players ?? []) {
    const team: 0 | 1 = p.teamSide === "Bravo" ? 1 : 0;
    players.set(p.id, {
      id: p.id,
      name: p.name,
      team,
      country: p.country,
      slotIdx: p.slotIdx,
      elo: 0,
      specIds: new Uint8Array(),
      unitsSpawned: 0,
    });
  }
  // 兜底：若 players.json 缺失则从 replay_model.json 补齐
  if (players.size === 0) {
    const alphas = model.ClientAlphaIds ?? [];
    const bravos = model.ClientBravoIds ?? [];
    const names = model.ClientNames ?? [];
    alphas.forEach((id, i) =>
      players.set(id, { id, name: names[i] ?? `Alpha ${i + 1}`, team: 0, country: "", slotIdx: i, elo: 0, specIds: new Uint8Array(), unitsSpawned: 0 }));
    bravos.forEach((id, i) =>
      players.set(id, { id, name: names[alphas.length + i] ?? `Bravo ${i + 1}`, team: 1, country: "", slotIdx: i, elo: 0, specIds: new Uint8Array(), unitsSpawned: 0 }));
  }
  // 从 Summary.Participants 补全精确 Elo 与卡组双专精
  for (const part of model.Summary?.Participants ?? []) {
    const pl = players.get(part.Id);
    if (!pl) continue;
    if (part.OldRating) pl.elo = Math.round(part.OldRating);
    pl.specIds = decodeBase64Bytes(part.Specs);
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
  const lastSmokeByUnit = new Map<number, { t: number; x: number; z: number; count: number }>();
  const shots: RawShot[] = [];
  const smokeEvents: SmokeEvent[] = [];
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
  let maxT = header.durationMs;

  const pushUnitKf = (u: MutableUnit, tMs: number, force = false) => {
    const sx = u.px;
    const sz = u.pz;
    const elev = u.py;
    const yaw = quatYaw(u.qx, u.qy, u.qz, u.qw);
    if (!force && u.ts.length > 0) {
      const dt = tMs - u.lastT;
      const dist = Math.hypot(sx - u.lastX, sz - u.lastZ);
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
          u.zs.push(u.lastZ);
          u.es.push(u.lastElev);
          u.yaws.push(u.lastYaw);
        }
      }
    } else if (u.ts.length === 0) {
      u.lastMoveT = tMs;
    }
    u.lastT = tMs;
    u.lastX = sx;
    u.lastZ = sz;
    u.lastElev = elev;
    u.lastYaw = yaw;
    u.ts.push(tMs);
    u.xs.push(sx);
    u.zs.push(sz);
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

  const parseWeaponShotAmmo = (buf: Uint8Array, start: number, end: number, fallbackNet: number, tMs: number) => {
    const pf = parseProto(buf, start, end);
    let code = 0;
    let shooter = fallbackNet;
    let inner: Uint8Array | undefined;
    for (const f of pf) {
      if (f.fn === 1 && f.v !== undefined) code = f.v;
      else if (f.fn === 3 && f.b) inner = f.b;
      else if (f.fn === 4 && f.v !== undefined && f.v > 0) shooter = f.v;
    }
    if (code !== 101 || !inner) return;
    const shotBuf = parseProto(inner).find((f) => f.fn === 1 && f.b)?.b;
    if (!shotBuf) return;
    let ammoId = 0, targetNetId = 0;
    let ammoRem = 0;
    for (const f of parseProto(shotBuf)) {
      if (f.fn === 3 && f.v !== undefined) ammoId = f.v;
      else if (f.fn === 6 && f.v !== undefined) targetNetId = f.v;
      else if (f.fn === 9 && f.v !== undefined) ammoRem = f.v;
    }
    if (ammoId > 0) recordAmmo(unitsMap.get(shooter), tMs, ammoId, ammoRem);
    return { ammoId, shooterNetId: shooter, targetNetId };
  };

  const radarOrder = (netId: number, t: number, start: number, end: number, packet: Uint8Array) => {
    // NetworkCommand 22。首位为目标状态，次位区分下令和直接同步。
    const unit = unitsMap.get(netId);
    if (!unit) return;
    const fields = parseProto(packet, start, end);
    if (!fields.some(f => f.fn === 1 && f.v === 22)) return;
    const bits = fields.find(f => f.fn === 2)?.b;
    if (bits?.length) (unit.radarOrders ??= []).push({ t, on: !!(bits[0] & 1) });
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
          killerNetId: death?.killerNetId ?? 0,
          deathTimeSec: death?.timeSec ?? 0,
          px, py, pz, qx, qy, qz, qw,
          lastT: -1, lastX: 0, lastZ: 0, lastElev: 0, lastYaw: 0,
          ts: [], xs: [], zs: [], es: [], yaws: [],
          garrison: inTransport ? [{ t: tMs, inBuilding: false, inTransport: true }] : [],
          hpT: [], hpV: [],
          stressT: [], stressV: [],
          critT: [], critV: [],
          ifvSupplyMax: 0, ifvSupplyT: [], ifvSupplyV: [],
          flareMax: 0, flareT: [], flareV: [],
          ammoRem: new Map(), ammoT: [], ammoV: [],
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
          z: pz,
          elev: py,
          initialPoints: pts,
          ptT: [tMs],
          ptV: [pts],
        });
      } else {
        // 导弹生成 cdata 中内嵌 WeaponMessage（fn4=发射者 netId，fn3->fn1->fn3=弹药ID / fn9=剩余发数）
        const launch = cdata.length ? parseWeaponShotAmmo(cdata, 0, cdata.length, 0, tMs) : undefined;
        const m: MutableMissile = {
          ...launch,
          netId,
          clientId,
          team: teamOf(clientId),
          spawnMs: tMs,
          despawnMs: -1,
          px, py, pz,
          ts: [tMs],
          xs: [px],
          zs: [pz],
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
          if (code === 10) {
            radarOrder(netId, tMs, oS, evEnd, pkt);
          } else if (code === 100) {
            parseWeaponShotAmmo(pkt, oS, evEnd, netId, tMs);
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
              ms.ts.push(tMs); ms.xs.push(ms.px); ms.zs.push(ms.pz); ms.es.push(ms.py);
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
          ms.zs.push(ms.pz);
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
        if (ms && ms.despawnMs < 0) {
          ms.despawnMs = tMs;
          const end = pf.find(f => f.fn === 2)?.b;
          if (end?.length === 37) {
            const v = new DataView(end.buffer, end.byteOffset, end.byteLength);
            ms.terminal = { x: v.getFloat32(0, true), elev: v.getFloat32(4, true), z: v.getFloat32(8, true), reason };
          }
        } else {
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
        if (plen >= 3 && pkt[oP] === 0xa2) {
          const sp = suppliesMap.get(netId);
          const u = sp ? undefined : unitsMap.get(netId);
          if (sp || u) {
            let j = oP + 1;
            while (j + 2 <= pEnd) {
              const key = pkt[j];
              const len = pkt[j + 1];
              j += 2;
              if (j + len > pEnd) break;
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

      if (ext === 0x18 && pkt[o1] === 0 && o2 < pkt.length) {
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
      } else if (ext === 10) {
        radarOrder(netId, tMs, o2, plEnd, pkt);
      } else if (ext === 0x64) {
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
            let ammoRem = 0;
            let pitchDeg: number | undefined, yawDeg: number | undefined;
            let gx = 0;
            let gz: number | undefined;
            let gBuf: Uint8Array | undefined;
            for (const f of sp) {
              if (f.fn === 1 && f.f !== undefined) pitchDeg = f.f;
              else if (f.fn === 2 && f.f !== undefined) yawDeg = f.f;
              else if (f.fn === 3 && f.v !== undefined) weaponSlot = f.v;
              else if (f.fn === 5 && f.b && f.b.length > 0) gBuf = f.b;
              else if (f.fn === 6 && f.v !== undefined) targetNetId = f.v;
              else if (f.fn === 9 && f.v !== undefined) ammoRem = f.v;
            }
            if (weaponSlot > 0) recordAmmo(unitsMap.get(netId), tMs, weaponSlot, ammoRem);
            if (gBuf) {
              const gp = parseProto(gBuf);
              gz = 0;
              for (const gf of gp) {
                if (gf.fn === 1 && gf.f !== undefined) gx = gf.f;
                else if (gf.fn === 3 && gf.f !== undefined) gz = gf.f;
              }
            }
            if (targetNetId > 0 || gx !== 0) {
              const shot = { t: tMs, shooterNetId: netId, targetNetId, gx, gz, weaponSlot, pitchDeg, yawDeg };
              shots.push(shot);
              // 不知道弹种，先记录对地射击的发射位置和仰角。绑定目录后再判断是否为烟幕。
              const u = gx !== 0 ? unitsMap.get(netId) : undefined;
              if (u) smokeEvents.push({ source: "arty", shot, x: u.px, z: u.pz, pitchDeg: pitchDeg ?? 315, team: u.team });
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
              const sz = u.pz;
              const prev = lastSmokeByUnit.get(netId);
              if (prev && count > prev.count) {
                // 烟幕弹药补给，不生成烟幕
                prev.count = count;
              } else if (!prev || tMs - prev.t >= 4000 || Math.hypot(sx - prev.x, sz - prev.z) >= 18) {
                lastSmokeByUnit.set(netId, { t: tMs, x: sx, z: sz, count });
                smokeEvents.push({ source: "unit", t: tMs, x: sx, z: sz, unitNetId: netId, team: u.team });
              } else {
                prev.count = count;
              }
            }
          } else if (ability === 2) {
            // 飞机/直升机热诱（Flares）：fn3 为剩余发数，缺省为 0（打光）；首次释放即为满载 - 1
            const count = ap.find((f) => f.fn === 3)?.v ?? 0;
            const u = unitsMap.get(netId);
            if (u) {
              if (u.flareMax <= 0) u.flareMax = count + 1;
              else if (count > u.flareMax) u.flareMax = count;
              const prev = u.flareV.length ? u.flareV[u.flareV.length - 1] : -1;
              if (count !== prev) {
                u.flareT.push(tMs);
                u.flareV.push(Math.min(65535, count));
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
  if (!Number.isFinite(finalDuration)) throw new RangeError("无效的回放时长");

  // 推算对局起始 Unix 时间戳（实测服务端在阵亡/RTB 后固定延迟 30.0 s 发 0xd4），用来补全终局最后 30 s 内的阵亡时间
  const startSamples: number[] = [];
  for (const u of unitsMap.values()) {
    if (u.killerNetId > 0 && u.deathTimeSec > 0 && u.d4Ms >= 30000) {
      startSamples.push(u.deathTimeSec - (u.d4Ms - 30000) / 1000);
    }
  }
  startSamples.sort((a, b) => a - b);
  const matchStartSec = startSamples.length ? startSamples[startSamples.length >> 1] : 0;

  const units: RawUnit[] = [];
  for (const u of unitsMap.values()) {
    units.push({
      netId: u.netId,
      unitId: u.unitId,
      optionIds: u.optionIds,
      clientId: u.clientId,
      team: u.team,
      cost: u.cost,
      maxHp: u.maxHp,
      spawnMs: u.spawnMs,
      d4Ms: u.d4Ms,
      lastMoveT: u.lastMoveT,
      killerNetId: u.killerNetId,
      deathTimeSec: u.deathTimeSec,
      lost: deathByVictim.has(u.netId),
      refunded: !!model.Details?.FightStatistic?.Data?.[u.clientId]?.UnitData?.[u.netId]?.WasRefunded,
      t: Uint32Array.from(u.ts),
      x: Float32Array.from(u.xs),
      z: Float32Array.from(u.zs),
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
      radarOrders: u.radarOrders,
      flareT: u.flareT.length ? Uint32Array.from(u.flareT) : undefined,
      flareV: u.flareV.length ? Uint16Array.from(u.flareV) : undefined,
      ammoSlots: u.ammoRem.size,
      ammoT: u.ammoT.length ? Uint32Array.from(u.ammoT) : undefined,
      ammoV: u.ammoV.length ? Uint8Array.from(u.ammoV) : undefined,
    });
  }

  const missiles: RawMissile[] = [];
  for (const m of missilesMap.values()) {
    missiles.push({
      ammoId: m.ammoId, shooterNetId: m.shooterNetId, targetNetId: m.targetNetId,
      terminal: m.terminal,
      netId: m.netId,
      clientId: m.clientId,
      team: m.team,
      spawnMs: m.spawnMs,
      despawnMs: m.despawnMs < 0 ? m.ts[m.ts.length - 1] + 500 : m.despawnMs,
      t: Uint32Array.from(m.ts),
      x: Float32Array.from(m.xs),
      z: Float32Array.from(m.zs),
      elev: Float32Array.from(m.es),
    });
  }

  const supplies: RawSupply[] = [];
  for (const s of suppliesMap.values()) {
    supplies.push({
      netId: s.netId,
      clientId: s.clientId,
      team: s.team,
      spawnMs: s.spawnMs,
      despawnMs: s.despawnMs < 0 ? finalDuration + 1000 : s.despawnMs,
      despawnReason: s.despawnReason,
      x: s.x,
      z: s.z,
      elev: s.elev,
      initialPoints: s.initialPoints,
      ptT: Uint32Array.from(s.ptT),
      ptV: Float32Array.from(s.ptV),
    });
  }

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
    header: { ...header, durationMs: finalDuration },
    players,
    units,
    missiles,
    supplies,
    shots,
    smokeEvents,
    caps: rawCaps,
    buildingDestroys: rawBldDestroys,
    econ,
    vpScores,
    phaseScores,
    phaseEndsMs,
    matchStartSec,
    records,
    transformFrames,
  };
}
