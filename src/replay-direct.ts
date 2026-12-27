// 主炮专用的显示轨迹。录像给出了发射与目标状态，未记录逐发散布、碰撞点或弹体反射方向。
import { directGuns, directSpeeds, type GunAmmo } from "./effects/ammo.ts";
import type { HeightField } from "./heightfield.ts";
import { sampleUnitAt, trackUnitDef, upperBound, type ParsedReplay, type ReplayShot, type ReplayUnitTrack } from "./replay.ts";
import { indexRounds } from "./replay-rounds.ts";

type Point = { x: number; y: number; elev: number };
type Position = NonNullable<ReturnType<typeof sampleUnitAt>>;
const gravity = 70;
export const muzzleLife = 1.15;

function velocity(track: ReplayUnitTrack | undefined, at: Point, t: number) {
  const prev = track && sampleUnitAt(track, t - 200);
  return prev && !prev.inTransport ? [(at.x - prev.x) * 5, (at.y - prev.y) * 5] : [0, 0];
}

// 27416：叠加射手沿射线的速度，低角解迭代两次提前量。开火后不再跟随目标转向。
function launch(shot: ReplayShot, shooter: ReplayUnitTrack, target: ReplayUnitTrack | undefined,
  from: Point, to: Point, speed: number) {
  const dx = to.x - from.x, dy = to.y - from.y, dh = to.elev - from.elev;
  const [vx, vy] = velocity(shooter, from, shot.t), [tx, ty] = velocity(target, to, shot.t);
  speed += (vx * dx + vy * dy) / Math.hypot(dx, dy, dh);
  if (!(speed > 0)) return;
  // 101 的两个角度以度记录，方位从地图北向顺时针，俯角为正。仍需估计飞到目标纵深的时间。
  if (shot.pitchDeg !== undefined && shot.yawDeg !== undefined) {
    const yaw = shot.yawDeg * Math.PI / 180, pitch = shot.pitchDeg * Math.PI / 180;
    const ax = Math.sin(yaw), ay = -Math.cos(yaw), flat = speed * Math.cos(pitch);
    const along = dx * ax + dy * ay, closing = flat - tx * ax - ty * ay;
    if (along > 0 && closing > 0 && flat > 0) {
      const time = along / closing, distance = flat * time;
      return { x: from.x + ax * distance, y: from.y + ay * distance, time,
        offset: -speed * Math.sin(pitch) * time - gravity * time * time / 2 - dh };
    }
  }
  // 旧记录缺少角度时才按标称射线解算。
  const v2 = speed * speed;
  let time = 0, x = 0, y = 0;
  for (let i = 0; i < 3; i++) {
    x = dx + tx * time;
    y = dy + ty * time;
    const d2 = x * x + y * y, term = gravity * d2 + 2 * dh * v2;
    const disc = v2 * v2 - gravity * term;
    if (disc < 0 || d2 < 1) return;
    const rise = term / (v2 + Math.sqrt(disc));
    time = Math.sqrt(d2 + rise * rise) / speed;
  }
  return { x: from.x + x, y: from.y + y, time, offset: 0 };
}

// 只有正面动能装甲随录像改装绑定。仅在正面且穿深不超过装甲一半时考虑未穿。
function stopped(kinetic: NonNullable<GunAmmo[2]>, target: ReplayUnitTrack, from: Point, at: Position) {
  const armor = trackUnitDef(target)?.arm?.[1];
  const [, near, far, range] = kinetic;
  if (!armor || range <= 0) return false;
  const dx = at.x - from.x, dy = at.y - from.y, d = Math.hypot(dx, dy);
  const dh = from.elev - at.elev;
  if (dh > d / Math.sqrt(3) || dx * Math.sin(at.yaw) + dy * Math.cos(at.yaw) <= d * Math.SQRT1_2) return false;
  const pen = Math.max(0, near - (near - far) * Math.hypot(d, dh) / range);
  return pen <= armor / 2;
}

type Contact = { kind: "damage" | "glance" | "kill"; t: number; at: Position };
function contact(shot: ReplayShot, target: ReplayUnitTrack, from: Point, eta: number, ammo: GunAmmo): Contact | undefined {
  const lo = Math.max(shot.t, eta - 50), hi = eta + 150;
  const { hpT, hpV, stressT, stressV, despawnMs } = target;
  if (target.deathReason === 2 && despawnMs <= eta + 200) {
    // 击毁由独立的死亡事件播放。这里仅校准曳光的结束时间。
    const at = sampleUnitAt(target, despawnMs);
    if (at && despawnMs >= Math.max(shot.t, eta - 200) && target.killerNetId === shot.shooterNetId)
      return { kind: "kill", t: despawnMs, at };
    return;
  }
  if (!hpT || !hpV || !hpT.length || hpT[0] >= lo) return;
  const i = upperBound(hpT, Math.ceil(lo) - 1);
  if (i < hpT.length && hpT[i] <= hi) {
    if (hpV[i] >= hpV[i-1] || hpT[i+1] <= hi) return;
    const at = sampleUnitAt(target, hpT[i]);
    if (at && !at.inTransport) return { kind: "damage", t: hpT[i], at };
    return;
  }
  // 近失也能加压力。需无溅射、无扣血、完整基础压力增量、未饱和和正面装甲证据。
  // 仍只表示疑似未穿，不能据此生成一条反弹弹道。
  const kinetic = ammo[2];
  if (!kinetic || !stressT || !stressV || !kinetic[0] || trackUnitDef(target)?.type !== "Vehicle") return;
  const j = upperBound(stressT, Math.ceil(lo) - 1);
  if (!j || j >= stressT.length || stressT[j] > hi || stressT[j+1] <= hi ||
      stressV[j] >= 1000 || Math.abs(stressV[j] - stressV[j-1] - kinetic[0]) > .01) return;
  const at = sampleUnitAt(target, stressT[j]);
  if (at && !at.inTransport && stopped(kinetic, target, from, at)) return { kind: "glance", t: stressT[j], at };
}

export interface DirectRound {
  shot: ReplayShot;
  kind: GunAmmo[0];
  impact?: Contact["kind"];
  vehicle: boolean;
  x: number; y: number; dx: number; dy: number; distance: number;
  start: number; end: number; lift: number; duration: number;
  offset: number;
}

// 同一目标短时间内可能有多门炮、机枪或导弹到达。对有歧义的事件保留发射，放弃归因。
function competing(replay: ParsedReplay, arrivals: Map<ReplayShot, number>) {
  const byTarget = new Map<number, { t: number; shot?: ReplayShot }[]>();
  for (const [shot, t] of arrivals) {
    if (!shot.targetNetId) continue;
    const list = byTarget.get(shot.targetNetId) ?? [];
    list.push({ t, shot });
    byTarget.set(shot.targetNetId, list);
  }
  for (const shot of replay.shots) {
    const list = byTarget.get(shot.targetNetId);
    if (!list || arrivals.has(shot)) continue;
    const speed = directSpeeds.get(shot.weaponSlot);
    if (!speed) continue;
    const u = replay.unitByNetId.get(shot.shooterNetId), v = replay.unitByNetId.get(shot.targetNetId);
    const a = u && sampleUnitAt(u, shot.t), b = v && sampleUnitAt(v, shot.t);
    if (a && b) list.push({ t: shot.t + Math.hypot(a.x - b.x, a.y - b.y, a.elev - b.elev) * 1000 / speed });
  }
  for (const m of replay.missiles ?? []) if (m.targetNetId) byTarget.get(m.targetNetId)?.push({ t: m.despawnMs });
  const conflicts = new Set<ReplayShot>();
  for (const list of byTarget.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 1; i < list.length; i++) {
      const a = list[i-1], b = list[i];
      if (b.t - a.t > 200) continue;
      if (a.shot) conflicts.add(a.shot);
      if (b.shot) conflicts.add(b.shot);
    }
  }
  return conflicts;
}

export function directTrack(replay: ParsedReplay, hf: HeightField) {
  const arrivals = new Map<ReplayShot, number>();
  const pending = [];
  for (const shot of replay.shots) {
    const ammo = directGuns.get(shot.weaponSlot);
    if (!ammo) continue;
    const shooter = replay.unitByNetId.get(shot.shooterNetId), target = replay.unitByNetId.get(shot.targetNetId);
    const gun = trackUnitDef(shooter), def = trackUnitDef(target);
    if (!shooter || gun?.type !== "Vehicle" || (shot.targetNetId && !target) ||
        def?.type === "Plane" || def?.type === "Helicopter") continue;
    const a = sampleUnitAt(shooter, shot.t), b = target && sampleUnitAt(target, shot.t);
    if (!a || a.inTransport || (target && !b) || b?.inTransport ||
        !hf.inside(a.x, a.y) || !hf.inside(b?.x ?? shot.gx, b?.y ?? shot.gy)) continue;
    const from = { x: a.x, y: a.y, elev: a.elev + gun.h * .5 };
    const to = b ? { x: b.x, y: b.y, elev: b.elev + (def?.h ?? 0) * .5 }
      : { x: shot.gx, y: shot.gy, elev: hf.ground(shot.gx, shot.gy) };
    const flight = launch(shot, shooter, target, from, to, ammo[1]);
    if (!flight) continue;
    const eta = shot.t + 1000 * flight.time;
    arrivals.set(shot, eta);
    pending.push({ shot, target, from, flight, eta, ammo, vehicle: def?.type === "Vehicle" });
  }
  const conflicts = competing(replay, arrivals);
  const rounds: DirectRound[] = [];
  for (const { shot, target, from, flight, eta, ammo, vehicle } of pending) {
    const hit = target && !conflicts.has(shot) ? contact(shot, target, from, eta, ammo) : undefined;
    const dest = hit?.at ?? flight, dx = dest.x - from.x, dy = dest.y - from.y, distance = Math.hypot(dx, dy);
    if (distance < 1 || !hf.inside(dest.x, dest.y)) continue;
    rounds.push({ shot, kind: ammo[0], impact: hit?.kind, vehicle,
      x: from.x, y: from.y, dx: dx / distance, dy: dy / distance, distance,
      start: hf.meshHeight(from.x, from.y), end: hf.meshHeight(dest.x, dest.y),
      // 扣血与击毁使用实际采样位置收束。无记录时保留炮口偏角，不把曳光吸附到目标中心。
      offset: hit ? 0 : flight.offset, lift: gravity * flight.time ** 2 / 2, duration: hit ? (hit.t - shot.t) / 1000 : flight.time });
  }
  return indexRounds(rounds, round => Math.max(muzzleLife, round.duration + (round.impact ? .65 : 0)));
}
