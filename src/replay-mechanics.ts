// FA 以回放为单位加载。传给迷雾 worker 的只有 detection，不复制整张弹药表。
import type { UnitDef, Weapon } from "./units";
import type { ReplayKill, ReplayScore } from "./replay";

/** 仅作为载具附属实体计战损，不额外计出勤。 */
export const FA_CREW: Readonly<Record<number, string>> = {
  322: "飞行员", 323: "机组", 324: "轰炸机机组",
  325: "飞行员", 326: "机组", 327: "轰炸机机组", 487: "载具乘员",
};

export interface ReplayMechanicsProfile {
  version: string;
  minDetectDistance: number;
  maxAntiVisible: number;
  maxFlashValue: number;
  flashReduction: number;
  spottedPenalty: number;
  buildingPenalty: number;
  quietSpottedPenalty: number;
  quietAfterMs: number;
  forestCover: number;
  buildingCover: number;
  forestOpacity: number;
  forestMultiplier: number;
  supplyAntiVisible: number;
  groundOpticsCaps: Readonly<Record<number, number>>;
}

type Equipment = {
  replacement?: number;
  radar?: number;
  smoke?: number;
  smokeCount?: number;
  flares?: number;
  flareDurationMs?: number;
  aps?: number;
};
type Radar = { optics: [number, number, number]; range: [number, number, number] };
export interface FreedomArrowRules {
  detection: ReplayMechanicsProfile;
  conquest: {
    weights: Record<number, number>[];
    scenarios: Record<string, number>;
    scoring: "advantage" | "per_team";
    contested: "exclude" | "owner";
    ending: "score_or_time" | "time_limit";
    defaultZoneWeight: number;
    mapScoreLimits: Record<string, number>;
    deploySeconds: number;
    tickSeconds: number;
    openingDelaySeconds: number;
    scoreLimit: number;
    incomePerMinute: number;
    startingPoints: number;
    destructionRate: number;
    destructionWindowSeconds: number;
  };
  flashByAmmo: Record<number, number | Record<number, number>>;
  optionMigration: Record<number, number>;
  units: Record<number, Equipment>;
  options: Record<number, Equipment>;
  smoke: Record<number, { r: number; durMs: number; speed: number }>;
  radar: Record<number, Radar>;
  radarExempt: number[];
  heliRange: Record<number, number>;
  heliOptics: Record<string, number>;
}

/** FA 征服模式的独立结算记录。计分可超过 255，击毁奖励以十分之一点记录。 */
export interface FaMatchRecord {
  fight?: number;
  fa?: string;
  deploySeconds?: number;
  alpha?: number | null;
  bravo?: number | null;
  destruction?: { t: number; a: number; b: number }[] | null;
}

/** 旧记录可以缺版本号。空对象、异局或字段损坏的附加文件不能单独触发 FA。 */
export function validFaMatch(record: FaMatchRecord | null, fightId: number): record is FaMatchRecord {
  if (!record || typeof record !== "object") return false;
  const nonNegative = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (record.fight !== undefined && (!nonNegative(record.fight) || (fightId && record.fight !== fightId))) return false;
  if (record.fa !== undefined && typeof record.fa !== "string") return false;
  if (record.deploySeconds != null && (!Number.isFinite(record.deploySeconds) || record.deploySeconds < 0)) return false;
  if (record.alpha != null || record.bravo != null) {
    if (!nonNegative(record.alpha) || !nonNegative(record.bravo)) return false;
  }
  if (record.destruction != null && (!Array.isArray(record.destruction) || !record.destruction.every(e =>
    e && Number.isFinite(e.t) && e.t >= 0 && nonNegative(e.a) && nonNegative(e.b)))) return false;
  return !!record.fa || (!!record.fight && (record.deploySeconds != null || record.alpha != null));
}

export function faZoneWeights(config: FreedomArrowRules["conquest"], name: string, zoneIds: Set<number>) {
  const named = config.weights[config.scenarios[name]];
  if (named) return named;
  const matching = config.weights.filter(w => Object.keys(w).length === zoneIds.size &&
    [...zoneIds].every(id => w[id] !== undefined));
  if (matching.length === 1) return matching[0];
}

interface ConquestInput {
  scenario: string;
  weights?: Record<number, number>;
  events: readonly { t: number; zoneId: number; owner: -1 | 0 | 1 }[];
  contested?: (zoneId: number, time: number) => boolean;
  kills: readonly ReplayKill[];
  match?: FaMatchRecord;
  start?: number;
  end: number;
  duration: number;
  teamSize: number;
}

/** 对应 Conquest.Ledger.Advance。全程只用截至该 tick 的事件，终场实录由调用者单独追加。 */
export function faConquestScores(config: FreedomArrowRules["conquest"], input: ConquestInput): ReplayScore[] {
  const { scenario, weights, events, kills, match, start, end, duration, teamSize } = input;
  const scores = [{ t: 0, alpha: 0, bravo: 0 }];
  if (!weights || start === undefined || !(config.tickSeconds > 0)) return scores;
  const captured = new Map<number, 0 | 1>();
  const first = config.openingDelaySeconds || config.tickSeconds;
  const last = Math.min(duration, (end - start) / 1000);
  const limit = config.mapScoreLimits[scenario] ?? config.scoreLimit;
  let capIndex = 0, killIndex = 0, lossDelta = 0;
  let a = 0, b = 0, bonusA = 0, bonusB = 0;
  for (let tick = first; tick <= last; tick += config.tickSeconds) {
    const t = start + tick * 1000;
    while (capIndex < events.length && events[capIndex].t <= t) {
      const { zoneId, owner } = events[capIndex++];
      if (owner === -1) captured.delete(zoneId);
      else captured.set(zoneId, owner);
    }
    const points = [0, 0];
    for (const [id, owner] of captured) {
      if (config.contested === "exclude" && input.contested?.(id, t)) continue;
      points[owner] += weights[id] ?? config.defaultZoneWeight;
    }
    const lead = points[0] - points[1];
    a += config.scoring === "advantage" ? Math.max(lead, 0) : points[0];
    b += config.scoring === "advantage" ? Math.max(-lead, 0) : points[1];
    const recorded = match?.destruction?.find(e => Math.abs(e.t - tick) < 0.5);
    if (recorded) {
      bonusA += recorded.a;
      bonusB += recorded.b;
    } else if (config.destructionRate > 0 && config.destructionWindowSeconds > 0 && duration - tick <= config.destructionWindowSeconds) {
      while (killIndex < kills.length && kills[killIndex].t <= t) {
        const k = kills[killIndex++];
        if (!k.unscored) lossDelta += k.victimTeam === 1 ? k.victimCost : -k.victimCost;
      }
      const income = teamSize * (config.startingPoints + config.incomePerMinute * tick / 60);
      if (income > 0 && Math.abs(lossDelta) >= 0.5) {
        const tenths = Math.round((a + b) / 2 * Math.abs(lossDelta) / income * config.destructionRate * 10);
        if (lossDelta > 0) bonusA += tenths;
        else bonusB += tenths;
      }
    }
    const alpha = a + Math.round(bonusA / 10);
    const bravo = b + Math.round(bonusB / 10);
    const previous = scores.at(-1)!;
    if (alpha !== previous.alpha || bravo !== previous.bravo) scores.push({ t, alpha, bravo });
    if (config.ending === "score_or_time" && Math.max(alpha, bravo) >= limit && (alpha !== bravo || a !== b)) break;
  }
  return scores;
}

/** 默认选项也要合并。ReplaceUnitId 直接换底盘，旧底盘的能力和闪光表随之替换。 */
export function faEquipment(rules: FreedomArrowRules, unitId: number, options: number[], def?: UnitDef): Equipment {
  const result = { ...rules.units[unitId] };
  for (const slot of def?.mods ?? []) {
    const id = slot.opts.find(o => options.includes(o.id))?.id ?? slot.def;
    const opt = rules.options[id];
    if (opt?.replacement) return { ...rules.units[opt.replacement], replacement: opt.replacement };
    if (opt) Object.assign(result, opt);
  }
  return result;
}

type SwitchEvent = { t: number; active: boolean };
type CountEvent = { t: number; count: number };

export interface FaUnitState {
  equipment: Equipment;
  scenario: boolean;
  radar: SwitchEvent[];
  lowAltitude: SwitchEvent[];
  altitudeCommand: SwitchEvent[];
  sprint: SwitchEvent[];
  holdFire: SwitchEvent[];
  decoy: SwitchEvent[];
  afterburner: SwitchEvent[];
  resupply: SwitchEvent[];
  smoke: CountEvent[];
  aps: CountEvent[];
  fuel: { t: number; seconds: number }[];
  shots: { t: number; flash: number }[];
  /** 敌方武器取得和丢失此目标的时间区间。 */
  locks: { t: number; end: number; shooter: number }[];
  deathMs?: number;
  refundMs?: number;
}

export function lastAt<T extends { t: number }>(events: readonly T[], time: number): T | undefined {
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].t <= time) lo = mid + 1;
    else hi = mid;
  }
  return events[lo - 1];
}

/** AAO1 使用与 session 相同的起始时钟。原录制器在播放时延迟 200 ms 投递以等候实体生成。
 * -1 是房间消息，-(netId+2) 是属性同步，正 ID 是实体消息。只读取回放用到的消息。 */
export function* faOwnEvents(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length < 4 || view.getUint32(0, true) !== 0x314f4141) return;
  const supported = new Set([10, 18, 24, 25, 50, 51, 100, 170, 255]);
  let offset = 4;
  while (offset + 13 <= bytes.length) {
    const t = view.getInt32(offset, true) + 200;
    const id = view.getInt32(offset + 4, true);
    const code = bytes[offset + 8];
    const size = view.getInt32(offset + 9, true);
    offset += 13;
    if (size < 0 || size > bytes.length - offset) break;
    if (id <= -2 || (id === -1 && code === 81) || (id > 0 && supported.has(code))) {
      yield { t, netId: id <= -2 ? -id - 2 : id, code: id <= -2 ? 0 : code, data: bytes.subarray(offset, offset + size) };
    }
    offset += size;
  }
}

/** WeaponFlashSystem 每秒扣一次，WeaponForceFire 逐发累加并截顶。 */
export function flashAt(profile: ReplayMechanicsProfile, last: FaUnitState["shots"][number] | undefined, t: number): number {
  if (!last) return 1;
  const seconds = Math.floor(t / 1000) - Math.floor(last.t / 1000);
  return Math.max(1, last.flash - seconds * profile.flashReduction);
}

export function recordFaShot(rules: FreedomArrowRules, state: FaUnitState, unitId: number, ammo: number, t: number) {
  const entry = rules.flashByAmmo[ammo];
  const value = typeof entry === "number" ? entry : entry?.[state.equipment.replacement ?? unitId];
  const profile = rules.detection;
  const previous = flashAt(profile, state.shots.at(-1), t);
  state.shots.push({ t, flash: Math.min(profile.maxFlashValue, previous + (value ?? 0)) });
}

/** CalculateVisionRangeForTarget 比较同一目标 FOG 的 +0x10 (flash) 和 +0x14 (spotted)，取较大值。
 * 空中分支直接乘 AntiVisible，
 * 地面分支先除掩体并截 MaxAntiVisible，最后由 SpottingCap 按原始地面观瞄查表。 */
export function faSpotRange(
  profile: ReplayMechanicsProfile, optics: number, antiVisible: number, flash: number,
  spotted: number, cover: number, ground = true,
): number {
  if (optics <= 0) return 0;
  const signal = antiVisible * Math.max(1, flash, spotted);
  if (!ground) return Math.max(profile.minDetectDistance, optics * signal);
  const range = optics * Math.min(profile.maxAntiVisible, signal / Math.max(1, cover));
  return Math.min(profile.groundOpticsCaps[optics] ?? Infinity, Math.max(profile.minDetectDistance, range));
}

export function activeRadar(rules: FreedomArrowRules, state: FaUnitState | undefined, t: number): Radar | undefined {
  if (!state?.equipment.radar || !lastAt(state.radar, t)?.active) return undefined;
  return rules.radar[state.equipment.radar];
}

export function faOptics(rules: FreedomArrowRules, def: UnitDef, radar?: Radar) {
  const [, low, high] = def.vision;
  const heli = rules.heliOptics[def.vision.join("/")] ?? low;
  return {
    low: low * (radar?.optics[0] ?? 1),
    high: high * (radar?.optics[1] ?? 1),
    heli: heli * (radar?.optics[2] ?? 1),
  };
}

/** 仅供选中单位的射程参考，历史发射和命中以实录为准。 */
export function faWeaponRange(rules: FreedomArrowRules, weapon: Weapon, radar?: Radar) {
  const aid = weapon.ammoId ?? 0;
  const mult = rules.radarExempt.includes(aid) ? undefined : radar?.range;
  const low = weapon.r[1] * (mult?.[0] ?? 1);
  const high = weapon.r[2] * (mult?.[1] ?? 1);
  const heli = (rules.heliRange[aid] ?? weapon.r[1]) * (mult?.[2] ?? 1);
  return { low, high, heli };
}
