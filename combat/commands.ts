import type { Point } from "../src/route";
import type { BuildingHit } from "../src/scenery";
import { bearing, completeOrder, distance, enabled,
  type Aim, type Encounter, type Shot, type Terrain, type Unit } from "./engine/engagement.ts";
import { assign } from "./engine/drill-squad.ts";
import { altitude } from "./engine/drill-flight.ts";
import { altitudeMode, eye } from "./helicopters.ts";
import { boost } from "./flight.ts";
import { flare, rangeFor, setRadar } from "./guidance.ts";
import { aimTime } from "./engine/drill-damage.ts";
import type { Battery } from "./artillery";
import type { Garrisons } from "./garrison";

export type FirePoint = {
  point: Point; height: number; building?: BuildingHit;
  mission?: FireMission;
  radius?: number;
  pending?: (Aim & { fired?: number })[];
};

export function inUnloadRange(a: Point, b: Point) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 < 225;
}

export const modes = { KeyQ: "attack", KeyF: "fast", KeyR: "reverse", KeyG: "fire" } as const;
export type Mode = typeof modes[keyof typeof modes];
export type Click = { button: number; target: string; time: number };
export function doubleClick(a: Click | undefined, b: Click) {
  return !!a && a.button === b.button && a.target === b.target && b.time >= a.time && b.time - a.time < 300;
}
export function dragFacing(start: Point, end: Point | null, heldMs: number) {
  if (end && heldMs > 150 && distance(start, end) > 20) return bearing(start, end);
}
export function assault(u: Unit, target: Unit, house: BuildingHit | undefined, hf: Terrain) {
  if (!house?.canEnterNow || !u.squad || !target.squad || u.team === target.team ||
      !u.card.guns.some(g => g.cqc)) return false;
  const dz = hf.ground(...u.pos) - hf.ground(...target.pos);
  return Math.hypot(distance(u.pos, target.pos), dz) <= 70;
}
export function canEngage(u: Unit, target: Unit, hf: Terrain) {
  const d = distance(u.pos, target.pos);
  if (!u.card.guns.some((g, i) => enabled(u, g) && u.ammo[i] && d >= g.min &&
    rangeFor(g, u, target) > 0 && d <= rangeFor(g, u, target))) return false;
  return hf.lineOfSight(u.pos, target.pos, eye(u),
    eye(target)).shootableWhenSpotted;
}

export function ability(u: Unit, key: "KeyX" | "KeyZ" | "KeyV", now: number, houses: Garrisons) {
  if (!u.hp || u.carrierId) return false;
  // LocalSettings #54883. Shared bindings depend on the selected unit.
  if (key === "KeyV") return altitudeMode(u, u.air?.mode === "low" ? "high" : "low");
  if (key === "KeyX" && u.air) return flare(u, now);
  if (key === "KeyZ" && u.flight) return boost(u,!u.flight.boost);
  if (key === "KeyZ" && u.card.radar) return setRadar(u, !u.radar, now);
  if (key === "KeyZ") {
    const s = u.card.sprint;
    if (!s || now < u.sprintReady) return false;
    u.sprintEnd = now + s.duration;
    u.sprintReady = u.sprintEnd + s.cooldown;
    if (u.order && !u.order.stationary && !u.order.force) {
      u.lock = undefined;
      u.support = [];
    }
  } else {
    const s = u.card.smoke;
    if (!s || !u.smokeLeft || now < u.smokeReady) return false;
    u.smokeLeft--;
    u.smokeReady = now + s.cooldown;
    houses.smoke.push({ x: u.pos[0], y: u.pos[1], r: s.radius, end: now + s.duration });
  }
  return true;
}

export function groundGuns(u: Unit, target: Point) {
  if (u.flight) return [];
  const d = distance(u.pos, target);
  return u.card.guns.flatMap((g, i) => !g.guidance && !g.artillery && d > 0 && d >= g.min && d <= g.range &&
    enabled(u, g) && u.ammo[i] && ((g.targets ?? 0) & 1) ? [i] : []);
}
export function fireGate(hf: Terrain, u: Unit, site: FirePoint) {
  if (u.weaponsOff || !groundGuns(u, site.point).length) return "射程内没有可用的对地直射武器";
  const b = site.building;
  const los = hf.lineOfSight(u.pos, site.point, eye(u), b?.eye || 1,
    { ignoreB: b?.footprints });
  return los.physicalVisible && los.shootableWhenSpotted ? "" : "强制射击的射界受阻";
}

// 25781/25782, 27717/27719: payload, burst length and geometry are
// independent. One fire mission uses one ammunition class per mount.
export type FireMission = {
  ammo: Battery["ammo"];
  duration: "short" | "normal" | "long";
  ammoId?: number;
} & ({ mode?: "point"; end?: never; radius?: number } | { mode: "line" | "creeping"; end: Point; radius?: never });

function batteries(u: Unit, origin: Point, p: Point, m: FireMission, approach = false) {
  const end = m.end ?? p, dx = end[0]-p[0], dy = end[1]-p[1];
  // A line with two legal endpoints can still cross the minimum range.
  const k = Math.min(1,Math.max(0, ((origin[0]-p[0])*dx+(origin[1]-p[1])*dy)/(dx*dx+dy*dy || 1)));
  const near = distance(origin,[p[0]+k*dx,p[1]+k*dy]);
  const far = Math.max(distance(origin,p),distance(origin,end));
  return u.card.guns.flatMap((g,i) => {
    const a = g.artillery;
    return a && m.ammo === a.ammo && a[m.duration] > 0 && enabled(u,g) && u.ammo[i] &&
      (m.ammoId === undefined || g.ammoId === m.ammoId) && near > 0 && near >= g.min && (approach || far <= g.range) ? [i] : [];
  });
}
// 25772, 25777/78/80. Approach the midpoint until BOTH endpoints
// are inside max range minus 5. The board routes to that firing position,
// keeping path finding independent of the full game's navigation mesh.
export function planMission(u: Unit, from: Point, p: Point, m: FireMission, hf: Terrain):
  { site: FirePoint; approach?: Point } | undefined {
  if (u.weaponsOff || p.length !== 2 || !p.every(Number.isFinite) ||
      !["point","line","creeping"].includes(m.mode ?? "point") ||
      (m.mode === "line" || m.mode === "creeping" ? m.end?.length !== 2 || !m.end.every(Number.isFinite) : m.end !== undefined) ||
      (m.radius !== undefined && (m.end || !Number.isFinite(m.radius) || m.radius < 0))) return;
  const guns = batteries(u,from,p,m,true);
  if (!guns.length) return;
  const site: FirePoint = { point:[...p], height:hf.ground(...p), mission:structuredClone(m) };
  const limit = Math.max(...guns.map(i=>u.card.guns[i].range)) - 5;
  const q = m.end ?? p, h = hf.ground(...q);
  function closeEnough(at: Point) {
    const z = hf.ground(...at);
    return Math.max(Math.hypot(distance(at,p),z-site.height), Math.hypot(distance(at,q),z-h)) <= limit;
  }
  if (closeEnough(from)) return { site };
  let outside = from;
  let approach: Point = [(p[0]+q[0])/2,(p[1]+q[1])/2];
  if (!closeEnough(approach)) return;
  for (let n=0; n<32; n++) {
    const mid: Point = [(outside[0]+approach[0])/2,(outside[1]+approach[1])/2];
    if (closeEnough(mid)) approach=mid;
    else outside=mid;
  }
  if (batteries(u,approach,p,m).length) return { site, approach };
}

function aimPoint(u: Unit, site: FirePoint, fired: number, total: number, hf: Terrain): FirePoint {
  const p = site.point, m = site.mission!;
  const k = m.mode === "line" ? u.draws.next() : total > 1 ? fired/(total-1) : 0;
  const point: Point = m.end ? [p[0]+(m.end[0]-p[0])*k, p[1]+(m.end[1]-p[1])*k] : [...p];
  return { point, height:hf.surface?.(...point) ?? hf.ground(...point), radius:m.radius };
}

// Direct fire needs a clear line. Indirect fire tests obstructions in flight.
// Each compatible mount shares its real inventory, aim and reload cycle.
export function forceStep(sim: Encounter, hf: Terrain, u: Unit, site: FirePoint) {
  const m = site.mission;
  if (m && Math.hypot(...u.velocity)) return;
  const mounts = m && batteries(u,u.pos,site.point,m);
  if (sim.infantry.contested(u) || u.weaponsOff || (mounts ? !mounts.length : fireGate(hf, u, site))) {
    completeOrder(u);
    return;
  }
  u.waiting = m ? "炮击" : "强制射击";
  if (u.routing || u.turnTo !== undefined) return;
  if (!site.pending) {
    const slots = new Map<number, number>();
    for (const i of mounts ?? groundGuns(u,site.point)) {
      const g = u.card.guns[i];
      if (!slots.has(g.weaponId)) slots.set(g.weaponId, i);
    }
    const ranked = [...slots.values()].sort((a, b) => u.card.guns[b].damage - u.card.guns[a].damage);
    site.pending = Array.from(assign(u, ranked), ([gun, crew]) => {
      const g = u.card.guns[gun];
      const aim = g.timing ? u.draws.next(...g.timing.aim) : g.aim;
      return { gun, crew, id: "", ready: sim.time + aim * aimTime(u) *
        (u.squad ? [1, 1, 3] : [1, 1.5, 1])[u.pressureBand] };
    });
  }
  site.pending = site.pending.filter(lock => {
    const g = u.card.guns[lock.gun];
    if (!enabled(u, g) || !u.ammo[lock.gun]) return false;
    const c = u.cycles.get(g.weaponId)!;
    if (sim.time + 1e-8 < Math.max(c.nextShot, c.reloaded, lock.ready)) return true;
    const before = u.shots;
    const total = m ? g.artillery![m.duration] : 0;
    const fired = lock.fired ?? 0;
    sim.shoot(u, undefined, lock, m ? aimPoint(u,site,fired,total,hf) : site);
    if (u.shots === before || !u.ammo[lock.gun]) return false;
    if (!m) return c.burstLeft > 0;
    lock.fired = fired+1;
    return lock.fired < total;
  });
  if (!site.pending.length) {
    u.waiting = undefined;
    completeOrder(u);
  }
}

function inside(b: BuildingHit, point: Point) {
  return b.footprints.some(f => {
    const x = point[0] - f.wx, y = point[1] - f.wz;
    return Math.abs(x * f.c - y * f.s) <= f.hx && Math.abs(x * f.s + y * f.c) <= f.hz;
  });
}
export function groundImpact(sim: Encounter, shot: Shot, site: FirePoint, point: Point) {
  // Match a single target at the burst point. Other units receive only area effects.
  const height = altitude(shot, shot.duration);
  const direct = sim.units.find(v => {
    if (!v.hp || v.carrierId) return false;
    const b = sim.infantry.building(v);
    if (b) return b.idx === site.building?.idx && inside(b, point);
    const x = point[0] - v.pos[0], y = point[1] - v.pos[1];
    const c = Math.cos(v.heading), s = Math.sin(v.heading);
    return Math.abs(height - sim.center(v)[2]) <= v.card.height / 2 &&
      Math.abs(x * c + y * s) <= v.card.width / 2 &&
      Math.abs(x * s - y * c) <= v.card.length / 2;
  });
  if (direct) sim.units.find(v => v.id === shot.from)!.contacts++;
  sim.infantry.impact(shot, point, shot.duration, direct);
}
