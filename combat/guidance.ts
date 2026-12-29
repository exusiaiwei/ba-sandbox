import { shellImpact, tangent } from "./artillery.ts";
import type { Spot } from "./designation";
import { shieldContact, type Interception } from "./protection.ts";
import type { Encounter, Gun, Shot, Terrain, Unit } from "./engine/engagement";
import { altitude, position, sweep, type Center, type Flight } from "./engine/drill-flight.ts";
import { eye } from "./helicopters.ts";

export type Guidance = {
  seeker: 10 | 50 | 100 | 200;
  cone: number; acquire: number; reacquire: boolean;
  acceleration: number; maximum: number; burn: number;
  ignition: number; delay: number; turn: number; beforeIgnition: number; vertical: boolean;
  loft: number; loftHeight: number; overfly: number; fuse: number;
  preventReload: boolean; perTarget: number; targets: number;
};
export type Defense = { refill?: Gun["refill"]; ecm: number; count: number; duration: number; cooldown: number; multiplier: number };
export type Countermeasures = { count: number; until: number[]; ready: number; since?: number; automatic: boolean };
export type Missile = {
  launched: number; launchDistance: number; origin: Center; pos: Center; direction: Center; speed: number;
  powered: number; terminal: boolean; loft: number; last: Center; lost: number;
  tested?: number; closest?: number; trail?: Center[];
  laser?: string;
  // Type 610, activated from a ballistic round. Radians per second.
  downward?: number;
  original?: string;
  diversion?: { offset: Center; fixed?: Center; start: number };
};

const rad = Math.PI / 180;
const len = (v: Center) => Math.hypot(...v);
const flat = (v: Center) => Math.hypot(v[0], v[1]);
const dot = (a: Center,b: Center) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const add = (a: Center,b: Center,f: number): Center => [a[0]+f*b[0],a[1]+f*b[1],a[2]+f*b[2]];
const diff = (a: Center,b: Center) => add(a,b,-1);
const scaled = (v: Center, f: number): Center => [v[0]*f,v[1]*f,v[2]*f];
const unit = (v: Center) => scaled(v, 1/(len(v)||1));
const clamp = (x: number) => Math.max(0, Math.min(1,x));

// 27153 +3e..99. The armory flag also includes loft-capable rounds
// fired inside the direct-flight threshold. Do not apply it to close shots.
export function topAttack(g: Gun, d: number, reach: number) {
  return !!g.topAttack || ((g.guidance?.loft ?? 0) >= 30 && d >= reach * .33);
}

export function rangeFor(g: Gun, u: Unit, v: Unit) {
  if (g.radarOnly && !u.radar || g.payload || g.guidance?.seeker===200 && !v.radar) return 0;
  if (g.targets && !(g.targets & (v.flight ? 16 : v.air ? 8 : v.squad ? 2 : 4))) return 0;
  // GetAmmoShootingDistance 27173 +1cb, +27b. Height mode doesn't change target class.
  if (v.flight) return (g.highRange ?? 0) * (u.radar ? u.card.radar?.highRange ?? 1 : 1);
  if (v.air) return (g.lowRange || g.range) * (u.radar ? u.card.radar?.range ?? 1 : 1);
  return g.range;
}

export function setRadar(u: Unit, on: boolean, time: number) {
  const d = u.card.radar;
  if (!u.hp || !d || time + 1e-8 < u.radarReady || u.radar === on ||
      (on && d.stationary && Math.hypot(...u.velocity))) return false;
  u.radarPending = on && d.delay > 0;
  u.radar = on && !u.radarPending;
  u.radarReady = time + d.delay;
  return true;
}

// SwitchRadarState starts the lockout in both directions. UpdateRadarState
// only waits for it when energising the radar. All sensors read u.radar.
export function updateRadar(u: Unit, time: number, moving: boolean) {
  const d = u.card.radar;
  if (!d) return;
  if (moving && d.stationary && (u.radar || u.radarPending)) {
    u.radar = u.radarPending = false;
    u.radarReady = time + d.delay;
  } else if (u.radarPending && time + 1e-8 >= u.radarReady) {
    u.radarPending = false;
    u.radar = true;
  }
}

export function flare(u: Unit, time: number) {
  const d = u.card.defense, cm = u.cm;
  if (!u.hp || !d || !cm || !cm.count || time + 1e-8 < cm.ready) return false;
  cm.count--;
  cm.until.push(time + d.duration);
  cm.ready = time + d.cooldown;
  return true;
}

export function updateFlares(u: Unit, time: number, shots: Shot[]) {
  const cm = u.cm;
  if (!cm) return;
  cm.until = cm.until.filter(t => t > time + 1e-8);
  if (!cm.automatic || !cm.count || !shots.some(s => s.missile && s.to === u.id && !s.missile.lost)) {
    cm.since = undefined;
    return;
  }
  cm.since ??= time;
  // CounterMeasuresSystem 27310, BattleSystemSettings #54863 +1f4.
  if (time - cm.since >= .5 - 1e-8) flare(u,time);
}

// 27155 and 27614. For trajectory 110 the dispersion columns are probability
// and resistance. ECM applies once per roll, decoy resistance once per flare.
export function hitChance(g: Gun, target: Unit, stress: number, reroll = false) {
  const d = target.card.defense;
  const n = Math.min(reroll ? 1 : 100, target.cm?.until.length ?? 0);
  return clamp(g.horizontal * (d?.ecm ?? 1) * ((1-g.vertical) * (d?.multiplier ?? 1)) ** n * stress);
}

export function requiresLink(s: Shot) {
  return !!s.missile && !s.missile.terminal && s.gun.guidance?.seeker !== 10;
}

export function canGuide(shots: Shot[], u: Unit, g: Gun, v: Unit) {
  const m = g.guidance;
  if (!m || m.seeker === 10 || m.seeker === 200) return true;
  const targets = new Set<string>();
  let count = 0;
  for (const s of shots) {
    if (s.from !== u.id || s.gun.weaponId !== g.weaponId || !requiresLink(s)) continue;
    targets.add(s.to);
    if (s.to === v.id) count++;
  }
  return count ? count < m.perTarget : targets.size < m.targets;
}

// Target transverse speed only. MissileGuidanceSystem +101e..13d5 and
// MissileGuidanceInfoComponent 27550. The 110 branch ramps lead with speed.
export function lead(line: Center, velocity: Center, speed: number, g: Guidance) {
  const axis = unit(line);
  const lateral = add(velocity, axis, -dot(velocity,axis));
  const strength = .64 * clamp((speed/g.maximum - .4)/.5);
  const cap = g.cone >= 180 ? 1 : Math.sin(Math.max(0,g.cone/2-2)*rad);
  const sine = speed ? Math.min(cap, len(lateral)*strength/speed) : 0;
  return add(scaled(axis, Math.sqrt(1-sine*sine)), unit(lateral), sine);
}

export function turn(a: Center, b: Center, angle: number) {
  const c = Math.max(-1, Math.min(1,dot(a,b)));
  if (Math.acos(c) <= angle) return b;
  const lateral = add(b,a,-c);
  if (len(lateral) < 1e-9) return a;
  return add(scaled(a, Math.cos(angle)),unit(lateral),Math.sin(angle));
}

function pitch(v: Center, angle: number): Center {
  const horizontal = flat(v);
  if (!horizontal) return v;
  const scale = Math.cos(angle)/horizontal;
  return [v[0]*scale,v[1]*scale,Math.sin(angle)];
}

export function missileLaunch(from: Center, to: Center, u: Unit, g: Gun, range: number, time: number): Flight & { missile: Missile } {
  const spec = g.guidance!, delta = diff(to,from), d = flat(delta);
  // 27217 +5ec..695 and 27539 +16d0..17c0. Store the extra loft angle
  // relative to the line of sight. A close shot stays on the direct branch.
  const loft = spec.loft && d >= range*.33 ? spec.loft*rad - Math.atan2(delta[2],d) : 0;
  const direction: Center = spec.vertical ? [0,0,1] : loft ? pitch(delta, spec.loft*rad) : unit(delta);
  const speed = Math.max(0,g.speed + dot(direction, [...u.velocity,u.air?.vertical ?? 0]));
  const missile: Missile = { launched: time, launchDistance: d, origin: from, pos: from, direction, speed, powered: 0,
    terminal: spec.seeker === 10 || spec.seeker === 200, loft, last: to, lost: 0 };
  return { missile, origin: [from[0],from[1]], altitude: from[2], velocity: [0,0], climb: 0, gravity: 0, duration: 0 };
}

// 27546 +2cf..3fb and 27539 +313..351. Burnout deceleration is a fraction
// of the rated maximum per second, independent of the current speed.
export function motor(m: Missile, spec: Guidance, age: number, dt: number) {
  if (age + 1e-8 < spec.ignition) {
    const v = scaled(m.direction,m.speed);
    v[2] -= 10*dt;
    m.speed = len(v);
    m.direction = unit(v);
    return true;
  }
  if (m.powered + 1e-8 < spec.burn) {
    m.speed = m.speed >= spec.maximum ? spec.maximum : m.speed + spec.acceleration*dt;
  } else {
    m.speed -= spec.maximum * .13 * dt;
    if (m.speed <= spec.maximum*.3) return false;
  }
  m.powered += dt;
  return true;
}

function inView(m: Missile, delta: Center, spec: Pick<Guidance,"cone" | "acquire">) {
  if (len(delta) > spec.acquire) return false;
  const f = m.direction, up = flat(f);
  if (!up) return dot(f,unit(delta)) >= Math.cos(spec.cone*rad/2);
  // 27530 checks the two local angles separately.
  const forward = dot(f,delta), right = (delta[0]*f[1]-delta[1]*f[0])/up;
  const high = delta[2]*up - f[2]*(delta[0]*f[0]+delta[1]*f[1])/up;
  return Math.abs(Math.atan2(right,forward)) <= spec.cone*rad/2 &&
    Math.abs(Math.atan2(high,Math.hypot(forward,right))) <= spec.cone*rad/2;
}

// 27618 +317 rejects motion at or above 0.5 for stationary launchers.
function channelOpen(u: Unit, g: Gun) {
  return !!u.hp && !u.carrierId && !u.weaponsOff && !u.disabled?.includes(g.weaponId) &&
    (!g.radarOnly || u.radar) && (g.moving || Math.hypot(...u.velocity) < .5);
}

function support(u: Unit, v: Unit, s: Shot, hf: Terrain) {
  const focus = u.priority ?? u.order?.focus;
  if (!channelOpen(u,s.gun) || (focus && focus !== v.id)) return false;
  const los = hf.lineOfSight(u.pos,v.pos,eye(u),eye(v));
  return los.physicalVisible && los.shootableWhenSpotted;
}

// 27614..16. A failed roll changes the point of aim. A proximity round
// may still burst close enough for splash. Keep the shot in flight.
function divert(s: Shot, u: Unit, v: Unit, now: Center) {
  const m = s.missile!, spec = s.gun.guidance!;
  const fraction = u.draws.next();
  const scale = spec.fuse ? u.draws.next(.6, 1.4) : 0;
  const radius = .5*Math.hypot(v.card.length,v.card.width,v.card.height);
  const magnitude = radius + (spec.fuse ? spec.fuse*scale : 10);
  const f = m.direction, up = u.draws.next(-1,1);
  const right = Math.sqrt(Math.max(0,1-up*up)) * (u.draws.next(-1,1) < 0 ? -1 : 1);
  const side: Center = flat(f) ? unit([-f[1], f[0], 0]) : [1,0,0];
  const normal: Center = [-f[2]*side[1], f[2]*side[0], f[0]*side[1]-f[1]*side[0]];
  const offset = scaled(add(scaled(normal, up), side, right), magnitude);
  // 27539 +148e..1515 compares cap and scaled distance before interpolation.
  const start = 100 + fraction * (Math.max(200, m.launchDistance*.8)-100);
  m.diversion = { offset, start, fixed: scale > 1 ? add(now,offset,1) : undefined };
}

// SeekerSystem 27606 +122..143 uses > 0.2 (not >=). A dropped lock
// requests a fresh pass. Simulate the asynchronous search on a tick boundary.
function searchDue(m: Missile, dt: number): boolean {
  const period = Math.floor(.2/dt + 1e-8) + 1;
  return Math.round(m.lost/dt) % period === 0;
}

function visibleFrom(m: Missile, hf: Terrain, at: Center, target?: Unit) {
  const [x,y,z] = m.pos;
  const floor = hf.surface ? hf.surface(x,y) : hf.ground(x,y);
  const los = hf.lineOfSight([x,y], target?.pos ?? [at[0],at[1]], z-floor, target ? eye(target) : 1);
  return los.physicalVisible && los.shootableWhenSpotted;
}

function activeSpot(spot: Spot, u: Unit) {
  return spot.team === u.team && !!spot.source.hp && !spot.source.carrierId &&
    (!spot.target || (spot.target.hp && !spot.target.carrierId));
}

// 27596 +21b..24a and +532..5a3. A spot must improve BOTH angle and
// squared distance. Do not select an arbitrary illuminated enemy globally.
function laserSpot(s: Shot, u: Unit, m: Missile, spots: Spot[], hf: Terrain) {
  const spec = s.gun.laser!;
  let distance = s.gun.guidance ? s.gun.range : spec.acquire;
  let angle = spec.cone*rad/2;
  let best: Spot | undefined;
  for (const spot of spots) {
    if (!activeSpot(spot,u)) continue;
    const delta = diff(spot.center,m.pos), d = len(delta);
    if (!d || d > distance) continue;
    const a = Math.acos(Math.max(-1,Math.min(1,dot(m.direction,delta)/d)));
    if (a > angle || !visibleFrom(m,hf,spot.center,spot.target)) continue;
    distance = d;
    angle = a;
    best = spot;
  }
  return best;
}

function lock(s: Shot, sim: Encounter, center: Center, target?: Unit, spot?: Spot) {
  const m = s.missile!;
  m.original ??= s.to;
  s.to = target?.id ?? "";
  s.previous = center;
  m.last = center;
  m.lost = 0;
  m.closest = m.tested = undefined;
  m.diversion = undefined;
  if (spot) {
    // 27597 +96e..998 switches an existing seeker to type 300 and
    // flight type 600. A newly activated ballistic round uses type 610.
    m.terminal = true;
    m.laser = spot.key;
    m.loft = 0;
    s.ground = undefined;
  }
  sim.emit({ kind: spot ? "laser" : "reacquire", who: s.from, to: target?.id, ammo:s.gun.ammo,
    point:[center[0],center[1]], designator: spot?.source.id });
}

// Direct rounds and artillery stay on the original trajectory until an allied
// spot enters their seeker. Preserve speed, position, inventory and shot id.
export function activateLaser(sim: Encounter, hf: Terrain, s: Shot, spots: Spot[], dt: number) {
  if (!s.gun.laser || s.missile || !spots.length) return;
  const u = sim.units.find(v => v.id === s.from)!;
  const age = Math.max(0,sim.time - s.start - dt);
  const arc = s.arc && tangent(s.arc);
  const p: Center = s.drop?.pos ?? arc?.p ?? [...position(s,age),altitude(s,age)];
  const velocity: Center = s.drop ? [...s.drop.speed,s.drop.vertical] : arc?.velocity ?? [...s.velocity,s.climb-s.gravity*age];
  const m: Missile = { launched:sim.time-dt-(s.arc?.elapsed ?? age), origin:s.arc?.from ?? [...s.origin,s.altitude],
    launchDistance:s.distance,
    pos:p, direction:unit(velocity), speed:len(velocity), powered:0, terminal:true, loft:0, last:p, lost:0,
    downward:arc?.downward ?? Math.atan2(s.drop ? 70 : s.gravity, flat(velocity)) };
  const spot = laserSpot(s,u,m,spots,hf);
  if (!spot) return;
  s.missile = m;
  s.gravity = 0;
  lock(s,sim,spot.center,spot.target,spot);
}

// 27608 +7bd..a8e and 27613 +256..3f6. Check actual positions, not
// shooter spotting. An autonomous seeker compares distance to the missile.
function reacquire(sim: Encounter, hf: Terrain, s: Shot, u: Unit, linked: boolean) {
  const m = s.missile!, spec = s.gun.guidance!;
  let nearest: Unit | undefined, distance = Infinity;
  for (const v of sim.units) {
    if (v.team === u.team || !v.hp || v.carrierId || !(s.gun.targets! & (v.flight ? 16 : v.air ? 8 : v.squad ? 2 : 4))) continue;
    if (linked) {
      const requested = u.priority ?? u.order?.focus ?? u.lock?.id;
      if (v.id !== requested || !support(u,v,s,hf)) continue;
      const d = Math.hypot(v.pos[0]-u.pos[0],v.pos[1]-u.pos[1]);
      if (d < s.gun.min || d > rangeFor(s.gun,u,v)) continue;
    }
    const center = sim.center(v), delta = diff(center,m.pos);
    const d = len(delta);
    if (d >= distance || !inView(m,delta,spec) || !visibleFrom(m,hf,center,v)) continue;
    nearest = v;
    distance = d;
  }
  if (nearest) lock(s,sim,sim.center(nearest),nearest);
  return nearest;
}

function lose(s: Shot, sim: Encounter | undefined) {
  const m = s.missile!;
  if (m.lost) return;
  m.original ??= s.to;
  sim?.emit({ kind:"lostLock", who:s.from, to:s.to || undefined, ammo:s.gun.ammo,
    point:[m.pos[0],m.pos[1]] });
  s.to = "";
  m.closest = undefined;
  m.diversion = undefined;
}

// A target may change in this tick. Never carry the previous hull's position
// into the next sweep or use an invisible unit's velocity while searching.
function seeker(s: Shot, u: Unit, v: Unit | undefined, now: Center, hf: Terrain, dt: number,
  sim: Encounter | undefined, spots: Spot[]) {
  const g = s.gun, m = s.missile!, spec = g.guidance;
  const live = !!v?.hp && !v.carrierId;
  if (m.laser) {
    const current = spots.find(p => p.key === m.laser && activeSpot(p,u));
    if (current && !m.lost && inView(m,diff(current.center,m.pos),g.laser!) &&
        visibleFrom(m,hf,current.center,current.target)) {
      m.last = current.center;
      return true;
    }
    lose(s,sim);
    if (sim && searchDue(m,dt)) {
      const spot = laserSpot(s,u,m,spots,hf);
      if (spot) { lock(s,sim,spot.center,spot.target,spot); return true; }
    }
    m.lost += dt;
    return true;
  }
  if (!spec) return false;
  // BattleSystemSettings #54863 SEAD_MISSILES_GO_TO_LAST_POSITION.
  // Shutting down the radar freezes the aim point, even when the unit moves.
  if (spec.seeker === 200) {
    if (live && v?.radar && !m.lost) m.last = [...now];
    else {
      if (!m.lost) {
        lose(s,sim);
        s.to = "";
        m.last[2] = hf.ground(m.last[0],m.last[1]);
      }
      m.lost += dt;
    }
    return true;
  }
  const visible = live && spec.seeker !== 100 && inView(m,diff(now,m.pos),spec) && visibleFrom(m,hf,now,v);
  if (spec.seeker === 50 && visible) m.terminal = true;
  const supported = !m.terminal && live && support(u,v!,s,hf);
  // 27597 +898..951: an actively tracked semi-active round cannot be
  // stolen by a competing spot. Release the launcher before handoff.
  if (!supported && g.laser && sim) {
    const spot = laserSpot(s,u,m,spots,hf);
    if (spot) { lock(s,sim,spot.center,spot.target,spot); return true; }
  }
  if (spec.seeker === 50 && !supported) m.terminal = true;
  if (!supported && !visible) {
    const linked = !m.terminal;
    // The launcher can supply a replacement target while its channel
    // survives. Losing the weapon itself ends a semi-active shot.
    if (linked && !channelOpen(u,g)) return false;
    if (!spec.reacquire) return false;
    lose(s,sim);
    if (sim && (linked || searchDue(m,dt))) v = reacquire(sim,hf,s,u,linked);
    else v = undefined;
    if (!v) {
      // 27608 +b55..beb. #54863 +1a4 applies to a supported missile
      // without a target, not to an autonomous seeker searching in flight.
      m.lost += dt;
      return !linked || m.lost <= 2 + 1e-8;
    }
    now = sim!.center(v);
  }
  if (!v?.hp || v.carrierId) return false;
  m.lost = 0;
  m.last = m.diversion?.fixed ?? now;
  if (m.diversion) return true;
  const n = v.cm?.until.length ?? 0;
  if (m.tested === undefined || n > m.tested) {
    const accuracy = m.terminal ? 1 : [1,.85,.5][u.pressureBand];
    const chance = hitChance(g,v,accuracy,m.tested !== undefined);
    if (u.draws.next() > chance) divert(s,u,v,now);
  }
  m.tested = n;
  return true;
}

function steering(s: Shot, v: Unit | undefined): Center {
  const m = s.missile!, spec = s.gun.guidance!;
  const delta = diff(m.last,m.pos);
  delta[2] += spec.overfly;
  if (m.diversion?.fixed) return unit(delta);
  if (m.diversion && len(delta) <= m.diversion.start) return unit(add(delta,m.diversion.offset,1));
  const velocity: Center = m.lost || !v ? [0,0,0] : [...v.velocity,v.air?.vertical ?? 0];
  const aim = lead(delta,velocity,m.speed,spec);
  if (!m.loft) return aim;
  const remaining = flat(delta), traveled = flat(diff(m.pos,m.origin));
  const lift = m.loft * remaining / (remaining + traveled || 1);
  return pitch(aim,Math.atan2(aim[2],flat(aim)) + lift);
}

// 27597 +3e2..488 computes the additional downward rate from the
// horizontal velocity and one second of gravity. #54863 +258/+25c.
const glideFloor = Math.sin(10*rad), glideReference = Math.sin(90*rad);
export function glide(f: Center, aim: Center, rate: number, downward: number, dt: number) {
  const a = Math.atan2(f[2], flat(f)), b = Math.atan2(aim[2], flat(aim));
  const vertical = b < a ? rate + downward*(1 + f[2]) :
    rate * clamp((-f[2] - glideFloor)/(glideReference - glideFloor));
  const delta = Math.min(Math.abs(b-a), vertical*dt)*Math.sign(b-a);
  const x = Math.atan2(f[1],f[0]), y = Math.atan2(aim[1],aim[0]);
  const yaw = x + Math.max(-rate*dt, Math.min(rate*dt, Math.atan2(Math.sin(y-x),Math.cos(y-x))));
  return pitch([Math.cos(yaw),Math.sin(yaw),0],a+delta);
}

type Outcome = "impact" | "flying" | "miss" | "blocked" | "late" |
  { time:number; proximity:boolean; shield?:Interception; direct?: Unit };

export function guide(s: Shot, u: Unit, v: Unit | undefined, now: Center, hf: Terrain, time: number, dt: number,
  sim?: Encounter, spots: Spot[] = []): Outcome {
  const m = s.missile!, spec = s.gun.guidance;
  const age = time - m.launched - dt;
  if (age + 1e-8 >= (spec?.delay ?? 0)) {
    if (!seeker(s,u,v,now,hf,dt,sim,spots)) return v && !v.hp ? "late" : "miss";
    if (sim && s.to !== v?.id) {
      v = s.to ? sim.units.find(x => x.id === s.to) : undefined;
      now = v ? sim.center(v) : m.last;
    }
    const aim = m.laser ? unit(diff(m.last,m.pos)) : steering(s,v);
    if (!spec) {
      // 27537 +4c..ad; 27539 +37f, +a1f..d85. A converted ballistic
      // round uses free-fall acceleration and independent turn limits.
      m.speed += 70*dt;
      m.direction = glide(m.direction,aim,s.gun.laser!.turn*rad,m.downward!,dt);
    } else {
      const rate = age + 1e-8 < spec.ignition ? spec.beforeIgnition : spec.turn;
      m.direction = turn(m.direction,aim,rate*rad*dt);
    }
  }
  if (spec && !motor(m,spec,age,dt)) return "miss";
  const start = m.pos, velocity = scaled(m.direction,m.speed);
  if (u.flight || v?.flight) {
    const trail = m.trail ??= [];
    if (trail.length >= 10) trail.shift();
    trail.push(start);
  }
  m.pos = add(start,velocity,dt);
  s.origin = [start[0],start[1]];
  s.altitude = start[2];
  s.velocity = [velocity[0],velocity[1]];
  s.climb = velocity[2];
  s.start = time - dt;
  s.duration = dt;
  if ((s.arc || s.gun.payload || spec?.seeker===200) && sim)
    return shellImpact(sim,hf,s) ?? "impact";
  let hit = v?.hp && !v.carrierId ? sweep(s,0,dt,s.previous,now,v.heading,v.card) : undefined;
  // A ground spot is not itself a unit. Check for an actual hull on the
  // travelled segment instead of handing damage to a former target.
  if (!v && sim) {
    for (const other of sim.units) {
      if (!other.hp || other.carrierId || other === u) continue;
      const c = sim.center(other);
      const entry = sweep(s,0,dt,c,c,other.heading,other.card);
      if (typeof entry === "object" && (typeof hit !== "object" || entry.time < hit.time)) {
        hit = entry;
        v = other;
      }
    }
  }
  const shield = sim && shieldContact(sim,s,0,dt,typeof hit === "object" ? hit.time : dt);
  s.previous = now;
  const extent = shield?.time ?? (typeof hit === "object" ? hit.time : dt);
  const steps = Math.max(1, Math.ceil(m.speed*extent));
  for (let i=1; i<=steps; i++) {
    const [x,y,z] = add(start,velocity,extent*i/steps);
    const floor = hf.surface ? hf.surface(x,y) : hf.ground(x,y);
    if (z < floor) return m.laser && !s.to ? { time:extent*i/steps, proximity:true } : "blocked";
    if (hf.building && z < floor + hf.building(x,y) &&
        Math.hypot(x-now[0],y-now[1]) > 8 && Math.hypot(x-m.origin[0],y-m.origin[1]) > 8)
      return "blocked";
  }
  if (shield) return { time:shield.time, proximity:false, shield };
  if (typeof hit === "object") return { time:hit.time, proximity:false, direct:v };
  if (!v) {
    const along = dot(diff(m.last,m.pos),m.direction);
    if (along < 0 && (!spec || dot(diff(m.last,start),m.direction) >= 0)) {
      // A ground designation has no radio fuse. A passing round must
      // actually reach the surface before applying area damage.
      if (m.laser && !m.lost && m.direction[2] < 0 && !s.to) return "flying";
      return "miss";
    }
    return "flying";
  }
  if (spec && (spec.fuse || spec.overfly)) {
    const axis = m.direction, r = .5*Math.hypot(v.card.width,v.card.height,v.card.length);
    const delta = diff(now,m.pos), along = dot(delta,axis);
    const normal = len(add(delta,axis,-along));
    const gap = Math.max(0,len(delta)-r);
    const radius = r + (spec.fuse || spec.overfly);
    if (normal <= radius && along < 0 && dot(diff(now,start),axis) >= 0)
      return { time: Math.max(0, dt + along / (m.speed || 1)), proximity: !spec.overfly, direct:spec.overfly ? v : undefined };
    if (spec.fuse && normal <= radius && gap <= radius) {
      if (m.closest !== undefined && gap > m.closest+1) return { time: dt, proximity: true };
      m.closest = Math.min(m.closest ?? Infinity,gap);
    }
  }
  return hit === "miss" ? "miss" : "flying";
}
