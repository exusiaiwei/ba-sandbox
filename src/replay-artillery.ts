// 曲射只有发射消息。单独为 3D 画面索引在途炮弹，不扩张开火状态、点亮或战报的时间窗。
import { indirectProfile, type IndirectAmmo } from "./flight.ts";
import type { HeightField } from "./heightfield.ts";
import { sampleUnitAt, trackUnitDef, type ParsedReplay, type ReplayShot } from "./replay.ts";
import { cluster, incendiary, rocketBurn, screen, thermobaric } from "./effects/ammo.ts";

const tick = .05;
export const afterglow = 1.65;

// 27546 在每步加速前检查限速。达到限速的下一步才钳位；燃尽后保持末速。
// 仅缓存点火段的累计路程，暂停和跳转时无需从发射帧积分。
function engine(ammo: IndirectAmmo) {
  const { velocity, top, accel } = ammo;
  const burn = rocketBurn.get(ammo.id);
  if (!burn || !top || !accel || !(accel > 0) || top < velocity) return;
  const path = [0];
  let speed = velocity;
  for (let i = 0; i * tick < burn; i++) {
    if (speed >= top) { speed = top; break; }
    speed += accel * tick;
    path.push(path[i] + speed * tick);
  }
  const last = path.length - 1;
  return {
    burn,
    time(length: number) {
      if (length >= path[last]) return last * tick + (length - path[last]) / speed;
      let i = 0;
      while (path[i+1] < length) i++;
      return (i + (length - path[i]) / (path[i+1] - path[i])) * tick;
    },
    length(t: number) {
      const u = t / tick, i = Math.floor(u);
      return i >= last ? path[last] + (t - last * tick) * speed
        : path[i] + (u - i) * (path[i+1] - path[i]);
    },
  };
}

export function artilleryFlight(ammo: IndirectAmmo, d: number, dh: number) {
  if (ammo.kind === 300 || !(d > 0 && ammo.max > ammo.min && ammo.velocity > 0)) return;
  const profile = indirectProfile(ammo, d, dh);
  const motor = ammo.kind === 40 ? engine(ammo) : undefined;
  if (ammo.kind === 40 && !motor) return;
  const ratio = Math.hypot(1, profile.slope);
  const length = profile.distance * ratio;
  const duration = motor ? motor.time(length) : length / ammo.velocity;
  if (!(duration > 0 && Number.isFinite(duration))) return;
  return {
    ...profile, duration, burn: motor?.burn ?? 0,
    travel(t: number) {
      if (t <= 0) return 0;
      if (t >= duration) return profile.distance;
      return (motor ? motor.length(t) : ammo.velocity * t) / ratio;
    },
  };
}

function effect(id: number) {
  if (screen.has(id)) return "smoke";
  if (cluster.has(id)) return "cluster";
  if (thermobaric.has(id)) return "thermobaric";
  if (incendiary.has(id)) return "incendiary";
  return "he";
}

export interface Round {
  shot: ReplayShot;
  kind: 20 | 30 | 40;
  effect: ReturnType<typeof effect>;
  x: number; y: number; dx: number; dy: number;
  start: number; end: number; dh: number;
  flight: NonNullable<ReturnType<typeof artilleryFlight>>;
}

/** 只接受射手自身挂载表里的间射弹。没有实录散布和末段修正，按瞄准方向显示标称落区。 */
export function artilleryTrack(replay: ParsedReplay, hf: HeightField) {
  const rounds: Round[] = [];
  const shots = new Set<ReplayShot>();
  let windowMs = 0;
  for (const shot of replay.shots) {
    if (shot.targetNetId > 0) continue;
    const shooter = replay.unitByNetId.get(shot.shooterNetId);
    if (!shooter) continue;
    const ammo = trackUnitDef(shooter)?.flight?.find(a => a.id === shot.weaponSlot);
    if (!ammo || ammo.kind === 200 || ammo.kind === 300) continue;
    const from = sampleUnitAt(shooter, shot.t);
    const { gx, gy } = shot;
    if (!from || from.inTransport || !hf.inside(from.x, from.y) || !hf.inside(gx, gy)) continue;
    const { x, y } = from;
    const d = Math.hypot(gx - x, gy - y);
    const dh = hf.ground(gx, gy) - from.elev;
    const flight = artilleryFlight(ammo, d, dh);
    if (!flight) continue;
    rounds.push({ shot, kind: ammo.kind, effect: effect(ammo.id), x, y,
      dx: (gx - x) / d, dy: (gy - y) / d, dh,
      start: hf.meshHeight(x, y), end: hf.meshHeight(gx, gy), flight });
    shots.add(shot);
    windowMs = Math.max(windowMs, (flight.duration + afterglow) * 1000);
  }
  return {
    replay, hf, shots,
    // 发射时序与落地时序不同。二分选出可能仍在飞行或消散的各轮齐射。
    at(tMs: number, draw: (round: Round, age: number) => void) {
      let lo = 0, hi = rounds.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rounds[mid].shot.t < tMs - windowMs) lo = mid + 1;
        else hi = mid;
      }
      for (; lo < rounds.length && rounds[lo].shot.t <= tMs; lo++) {
        const round = rounds[lo], age = (tMs - round.shot.t) / 1000;
        if (age < round.flight.duration + afterglow) draw(round, age);
      }
    },
  };
}
