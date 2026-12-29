/** Local ground combat exercise. Coordinates and weapon ranges are in map units. */
import { detectionRange, targetVisibility } from "../../src/detection.ts";
import { DEFAULT_VISION_RULES, FOREST, type HeightField, type VisionRules } from "../../src/heightfield.ts";
import { deviation, launch, position, sweep, type Center, type Flight } from "./drill-flight.ts";
import { aimTime, impair, impairment, loadTime, vehicleDamage } from "./drill-damage.ts";
import { brake, speedOf } from "./drill-motion.ts";
import {
  assign,
  casualties,
  operators,
  recruit,
  spend,
  type Member,
  type Soldier,
} from "./drill-squad.ts";
import { FiringDraws } from "./drill-random.ts";
import { advanceArc, launchArc, scatter, shellImpact, type Arc, type Battery } from "../artillery.ts";
import { forceStep, groundImpact, inUnloadRange, type FirePoint } from "../commands.ts";
import { flyPlane, inArc, launchPlane, type Sortie, type Wing } from "../flight.ts";
import { eye, fly, flyingHeight, hover, type Hover, type Rotor } from "../helicopters.ts";
import { activeAPS, intercept, shieldContact, type Protection } from "../protection.ts";
import { designations, type Designation, type Spot } from "../designation.ts";
import { updateRadar, activateLaser, canGuide, guide, hitChance, missileLaunch, rangeFor, requiresLink, topAttack, updateFlares,
  type Countermeasures, type Defense, type Guidance, type Missile } from "../guidance.ts";
import { InfantryCombat } from "../infantry.ts";
import type { BuildingHit } from "../../src/scenery";
import { gameSpeed, FOREST_TIME_FACTOR, type Point } from "../../src/route.ts";

import { advanceGuard, defend } from "../air-defense.ts";
import { advanceDrop, nearLane, precision, release, strikeStep, type Drop, type Payload, type Strike } from "../strike.ts";

export type Team = "A" | "B";
type Timing = "aim" | "burst" | "interval" | "reload";

export type Gun = {
  payload?: Payload;
  strafe?: boolean;
  defenseRange?: {cruise:number; radar:number};
  artillery?: Battery;
  guidance?: Guidance;
  laser?: Pick<Guidance, "cone" | "turn" | "acquire" | "reacquire">;
  interceptable?: boolean;
  lowRange?: number;
  highRange?: number; arcDegrees?: number;
  referenceRange?: number;
  radarOnly?: boolean;
  refill?: { cost: number; seconds: number };
  cqc?: boolean;
  radius?: number;
  stressRadius?: number;
  noFalloff?: boolean;
  overpressure?: number;
  topAttack?: boolean;
  ignoreCover?: number;
  fire?: { duration: number; hp: number; stress: number };
  targets?: number;
  critical?: number;
  channel?: string;
  weaponId: number;
  ammoId: number;
  name: string;
  ammo: string;
  range: number;
  min: number;
  speed: number;
  gravity?: number;
  pen: number;
  far: number;
  kind: 1 | 2;
  damage: number;
  stress: number;
  horizontal: number;
  vertical: number;
  floor: number;
  timing?: Record<Timing, [number, number]>;
  autoLoaded: boolean;
  flash: number;
  aim: number;
  moving: boolean;
  mag: number;
  quantity: number;
  burst: number;
  reload: number;
  interval: number;
  gap: number;
};
type Cycle = {
  gun: Gun;
  hands: number;
  rounds: number;
  burstLeft: number;
  interval: number;
  reload: number;
  nextShot: number;
  reloaded: number;
};
export type Card = {
  unsupported?: string[];
  mods?: Record<number,number>;
  rotor?: Rotor;
  wing?: Wing; highOptics?: number;
  lowOptics?: number;
  defense?: Defense;
  aps?: Protection;
  designator?: { range: number; moving: boolean };
  radar?: { optics: number; range: number; highOptics?:number; highRange?:number; delay: number; stationary: boolean };
  seats?: number;
  freightCapacity?: number;
  support?: { points: number; pointCost: number; radius: number; moving: boolean; targets: number; heal: boolean;
    repair: boolean; ammo: boolean; self: boolean };
  upkeep?: number;
  refundTime?: number;
  respawnTime?: number;
  sprint?: { duration: number; cooldown: number };
  smoke?: { quantity: number; cooldown: number; radius: number; duration: number; refill?: Gun["refill"] };
  id: number;
  name: string;
  nation: string;
  cost: number;
  speed: Point;
  acceleration?: number;
  roster?: Member[];
  reverseSpeed: number;
  turnRate: number;
  optics: number;
  stealth: number;
  hp: number;
  maxStress: number;
  height: number;
  width: number;
  length: number;
  armor: [Point, Point, Point, Point];
  uniform: number;
  guns: Gun[];
};
export type Terrain = Pick<HeightField, "lineOfSight" | "cover" | "ground"> &
  Partial<Pick<HeightField, "helicopterAltitude" | "building" | "rules">> & { surface?: HeightField["ground"] };
export type Order = {
  strike?: Strike;
  embark?: string;
  onArrival?: "unload" | "deliver" | "withdraw" | "unloadAll";
  unloadAt?: Point | "here";
  unloadBuilding?: BuildingHit;
  path: Point[]; kind: "move" | "attack" | "fast" | "reverse";
  approach?: FirePoint;
  facing?: number; force?: FirePoint; focus?: string; stationary?: boolean;
};
export type Placement = {
  altitude?: Hover["mode"];
  radar?: boolean;
  carrierId?: string;
  freight?: number;
  id: string;
  team: Team;
  card: Card;
  pos: Point;
  heading: number;
  order?: Order;
  queue?: Order[];
  priority?: string;
  weaponsOff?: boolean;
  returnFire?: boolean;
  disabled?: number[];
};
export type Aim = { id: string; gun: number; ready: number; crew: Soldier[] };
export type Unit = Placement & {
  air?: Hover;
  flight?: Sortie;
  cm?: Countermeasures;
  aps?: { count: number; ready: number };
  designation?: Designation;
  radarReady: number; radarPending?: boolean;
  freight: number;
  supply: number;
  sprintEnd: number;
  sprintReady: number;
  smokeReady: number;
  smokeLeft: number;
  squad: ReturnType<typeof recruit>;
  parts?: ReturnType<typeof vehicleDamage>;
  guardAim?: { target:Shot; gun:number; ready:number };
  support: Aim[];
  hp: number;
  fatalHit?: { amount: number; source: string };
  pressure: number;
  pressureBand: number;
  recoveryTicks: number;
  flash: number;
  lastHit: number;
  lastFire: number;
  seen: boolean;
  velocity: Point;
  next: number;
  routing?: boolean;
  exitRemaining?: number;
  threatened?: boolean;
  turnTo?: number;
  waiting?: string;
  lock?: Aim;
  ammo: number[];
  draws: FiringDraws;
  cycles: Map<number, Cycle>;
  lastGun: number;
  readonly cooldown: number;
  shots: number;
  contacts: number;
  misses: number;
  kills: number;
};
export type Shot = Flight & {
  arc?: Arc;
  drop?: Drop;
  guard?: Shot;
  intercepted?: boolean;
  ended?: boolean;
  missile?: Missile;
  forcedTop: boolean;
  ground?: FirePoint;
  start: number;
  from: string;
  to: string;
  gun: Gun;
  previous: Center;
  distance: number;
};
type Kind = "airIntercept" | "impact" | "intercept" | "laser" | "reacquire" | "lostLock" | "spot" | "lost" | "fire" | "hit" | "miss" | "blocked" | "kill" | "arrival" | "bounce" | "late";
export type Event = {
  time: number;
  kind: Kind;
  who: string;
  to?: string;
  ammo?: string;
  designator?: string;
  distance?: number;
  damage?: number;
  face?: number;
  casualties?: number;
  blast?: number;
  roundId?: number;
  muzzle?: [number, number, number, number];
  loss?: { team: Team; pos: Point; spotted: boolean };
  faults?: string[];
  survivors?: number;
  point: Point;
};
export const DT = 0.05;
export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const bearing = (a: Point, b: Point) => Math.atan2(b[0] - a[0], a[1] - b[1]);
export function face(target: Unit, origin: Point) {
  const dot = Math.cos(bearing(target.pos, origin) - target.heading);
  return dot > Math.SQRT1_2 + Number.EPSILON ? 0 : dot < -Math.SQRT1_2 - Number.EPSILON ? 2 : 1;
}
export type Round = Pick<Gun, "ammo" | "damage" | "stress" | "pen" | "far" | "kind" | "range" | "min" |
  "radius" | "stressRadius" | "overpressure" | "noFalloff" | "topAttack" | "ignoreCover" | "critical">;
export function damage(g: Round, armor: Card, side: number, d: number) {
  const a = armor.uniform || armor.armor[side][g.kind - 1];
  if (!a) return g.damage;
  const p = g.kind === 1 ? Math.max(0, g.pen - ((g.pen - g.far) * d) / Math.max(1, g.range - g.min)) : g.far;
  if (g.kind === 2 || armor.uniform) return (g.damage * p * p) / (p * p + a * a);
  const mult = p > 0 ? 2 - a / p : 0;
  return mult <= 0 ? 0 : g.damage * Math.min(1, Math.max(0.1, mult));
}
// Compare ammunition for one mount BEFORE
// comparing targets. A retained lock should not force the previous ammunition.
function hitEstimate(g: Gun, armor: Card, d: number) {
  const scale = Math.min(1, g.floor + ((1 - g.floor) * d) / (g.referenceRange || g.range));
  const w = g.horizontal * scale,
    h = g.vertical * scale;
  return w > 0 && h > 0 ? (Math.min(w, armor.width, armor.length) * Math.min(h, armor.height)) / (w * h) : 1;
}
export function stressLevel(u: Unit) {
  return !u.card.maxStress
    ? 0
    : u.pressure >= u.card.maxStress * 0.8
      ? 2
      : u.pressure >= u.card.maxStress * (u.squad ? 0.4 : 0.5)
        ? 1
        : 0;
}
const aimFactor = (u: Unit) => (u.squad ? [1, 1, 3] : [1, 1.5, 1]);
export function opticsRange(u: Unit, target?: Unit, visibility = 1, rules: VisionRules = DEFAULT_VISION_RULES) {
  const sensor = target?.flight ? (u.card.highOptics ?? 0) * (u.radar ? u.card.radar?.highOptics ?? 1 : 1) :
    target?.air ? (u.card.lowOptics ?? 0) * (u.radar ? u.card.radar?.optics ?? 1 : 1) : u.card.optics;
  return detectionRange(rules, sensor * [1, 0.66, 0.33][impairment(u, "观瞄")], visibility);
}
export function enabled(u: Unit, g: Gun) {
  return !u.disabled?.includes(g.weaponId);
}
export function arm(u: Unit, weaponId: number, on: boolean) {
  const muted = new Set(u.disabled);
  if (on) muted.delete(weaponId);
  else muted.add(weaponId);
  u.disabled = [...muted];
  if (!on) {
    u.support = u.support.filter((l) => u.card.guns[l.gun].weaponId !== weaponId);
    if (u.lock && u.card.guns[u.lock.gun].weaponId === weaponId) u.lock = u.support.shift();
  }
}
function movingBlocks(u: Unit, g: Gun) {
  if (u.squad && u.sprintEnd > 0 && (u.order && !u.order.stationary && !u.order.force || speedOf(u))) return true;
  return !g.moving && (!!(u.order && !canHalt(u)) || u.turnTo !== undefined);
}
const reloadFactor = [1, 1.25, 1.5];
export const dispersionFactor = [1, 1.15, 1.52] as const;
export function reloadMultiplier(g: Gun, band: number) {
  return g.autoLoaded ? 1 : reloadFactor[band];
}
function sample(draws: FiringDraws, g: Gun, field: Timing) {
  return g.timing ? draws.next(...g.timing[field]) : g[field];
}
function nextBurst(draws: FiringDraws, g: Gun) {
  return Math.max(1, Math.round(sample(draws, g, "burst")));
}
function cooldown(this: Unit) {
  const gun = this.card.guns[this.lock?.gun ?? this.lastGun];
  const cycle = gun && this.cycles.get(gun.weaponId);
  return cycle ? Math.max(cycle.nextShot, cycle.reloaded) : 0;
}
function spawn(p: Placement, seed: number, index: number): Unit {
  // Default ids A1, B1, A2, ... keep their own draws across edits on the other flank.
  const slot = /^[AB]\d+$/.test(p.id) ? Number(p.id.slice(1)) * 2 - (p.team === "A" ? 1 : 0) : 1000 + index;
  const draws = new FiringDraws(seed, slot);
  const squad = recruit(p.card, seed, slot);
  const cycles = new Map<number, Cycle>();
  for (const gun of p.card.guns) {
    if (cycles.has(gun.weaponId)) continue;
    cycles.set(gun.weaponId, {
      gun,
      hands:
        squad?.people.filter((m) => m.primary === gun.weaponId || m.special === gun.weaponId).length ?? 1,
      rounds: 0,
      burstLeft: nextBurst(draws, gun),
      interval: sample(draws, gun, "interval"),
      reload: sample(draws, gun, "reload"),
      nextShot: 0,
      reloaded: 0,
    });
  }
  return {
    ...p,
    aps: p.card.aps ? { count: p.card.aps.count, ready: 0 } : undefined,
    cm: p.card.defense?.count ? { count: p.card.defense.count, ready: 0, until: [], automatic: true } : undefined,
    radar: !!p.card.radar && !!p.radar, radarReady: 0,
    freight: p.freight ?? 0,
    supply: p.card.support?.points ?? 0,
    sprintEnd: 0, sprintReady: 0, smokeReady: 0, smokeLeft: p.card.smoke?.quantity ?? 0,
    squad,
    parts: p.card.acceleration ? vehicleDamage(seed, slot) : undefined,
    support: [],
    hp: p.card.hp,
    pressure: 0,
    pressureBand: 0,
    recoveryTicks: 0,
    flash: 1,
    lastHit: -Infinity,
    lastFire: -Infinity,
    seen: false,
    velocity: [0, 0],
    next: 1,
    ammo: p.card.guns.map((g) => g.quantity),
    draws,
    cycles,
    lastGun: 0,
    get cooldown() { return cooldown.call(this); },
    shots: 0,
    contacts: 0,
    misses: 0,
    kills: 0,
  };
}
// Between changes of pressure band, progress is linear (dt / multiplier).
// Only rescale the work still outstanding at the instant a threshold is crossed.
function progress(u: Unit, time: number, tick: boolean) {
  if (tick) {
    u.flash = Math.max(1, u.flash - 0.15);
    if (u.pressure && u.lastHit !== time) u.pressure = Math.max(0, u.pressure - (1 + ++u.recoveryTicks));
  }
  const before = u.pressureBand,
    after = stressLevel(u);
  const rescale = (end: number, factor: number[]) => time + ((end - time) * factor[after]) / factor[before];
  if (before !== after) {
    const aims = u.order?.force?.pending ?? (u.lock ? [u.lock, ...u.support] : []);
    for (const l of aims) if (l.ready > time) l.ready = rescale(l.ready, aimFactor(u));
  }
  for (const c of u.cycles.values()) {
    if (u.squad) {
      // Preserve unfinished work when a holder dies or squad pressure changes.
      const hands = operators(u, c.gun);
      if (hands && (hands !== c.hands || before !== after)) {
        const ratio = c.hands / hands;
        if (!c.burstLeft && c.nextShot > time)
          c.nextShot = time + (rescale(c.nextShot, reloadFactor) - time) * ratio;
        if (c.reloaded > time) c.reloaded = time + (c.reloaded - time) * ratio;
      }
      c.hands = hands;
    }
    if (!c.burstLeft && c.nextShot <= time + 1e-8) {
      c.burstLeft = nextBurst(u.draws, c.gun);
      c.interval = sample(u.draws, c.gun, "interval");
    }
    if (!c.reloaded) continue;
    if (c.reloaded <= time + 1e-8) {
      c.reloaded = 0;
      c.reload = sample(u.draws, c.gun, "reload");
    } else if (before !== after && !c.gun.autoLoaded) {
      c.reloaded = rescale(c.reloaded, reloadFactor);
    }
  }
  u.pressureBand = after;
}
function canHalt(u: Unit) {
  return u.order?.kind === "attack";
}
export function advancing(u: Unit) {
  return !!u.order && !u.order.force && !u.order.stationary && impairment(u, "机动") < 2 && !u.routing && !(u.lock && canHalt(u));
}
function activate(u: Unit, order?: Order) {
  if (u.order?.force) u.waiting = undefined;
  // Redirecting a walk keeps the exit timer. A stop or an in-place order
  // must cancel it synchronously, including while the session is paused.
  if (!order || order.stationary || order.force) u.exitRemaining = undefined;
  u.order = order;
  u.priority = order?.focus;
  if (order?.strike || order?.force || (order?.focus && order.focus !== u.lock?.id)) {
    u.lock = undefined;
    u.support = [];
  }
  u.next = 1;
  if ((!u.card.acceleration && !u.air) || !u.hp) u.velocity = [0, 0];
  u.support = u.support.filter((l) => !movingBlocks(u, u.card.guns[l.gun]));
  if (u.lock && movingBlocks(u, u.card.guns[u.lock.gun])) u.lock = u.support.shift();
}
export function command(u: Unit, order?: Order, append = false) {
  if (u.carrierId && order) return;
  if (append && order && u.order) {
    u.queue = [...(u.queue ?? []), order];
    return;
  }
  if (!append) u.priority = undefined;
  u.turnTo = undefined;
  u.queue = undefined;
  activate(u, order);
}
export function fireControl(u: Unit, hold: boolean, target?: string) {
  u.weaponsOff = hold;
  if (target) u.returnFire = false;
  u.priority = hold ? undefined : target;
  if (hold || (target && u.lock?.id !== target)) {
    u.lock = undefined;
    u.support = [];
  }
  u.waiting = hold ? "停火" : undefined;
}
function rotate(u: Unit, goal: number) {
  const delta = Math.atan2(Math.sin(goal - u.heading), Math.cos(goal - u.heading));
  const amount = ((u.card.turnRate * Math.PI * DT) / 180) * (impairment(u, "机动") ? 0.5 : 1);
  if (Math.abs(delta) <= amount) {
    u.heading = goal;
    return true;
  }
  u.heading += Math.sign(delta) * amount;
  return false;
}
function decelerate(u: Unit, hf: Terrain) {
  const initial = u.pos;
  brake(u, DT);
  if (initial !== u.pos && [1, 4].includes(hf.cover(...u.pos))) {
    u.pos = initial;
    u.velocity = [0, 0];
  }
}
export function completeOrder(u: Unit) {
  const facing = u.order?.facing;
  const [next, ...rest] = u.queue ?? [];
  u.queue = rest.length ? rest : undefined;
  activate(u, next);
  if (!next) {
    if (!u.flight) u.velocity = [0, 0];
    u.turnTo = u.flight ? undefined : facing;
  }
}
function travel(u: Unit, hf: Terrain, units: Unit[], freeAir: boolean) {
  if (u.flight) {
    if (!flyPlane(u,units,DT,freeAir)) return false;
    if (u.order && ++u.next < u.order.path.length) return false;
    completeOrder(u);
    return true;
  }
  if (u.air) {
    if (!fly(u, hf, DT, advancing(u) && u.turnTo === undefined)) return false;
    if (u.order && ++u.next < u.order.path.length) return false;
    completeOrder(u);
    return true;
  }
  // UnloadCommand.TargetPointIsInRange (25914) uses planar distance² < 225.
  // Check before motion, even on a stationary or mobility-disabled carrier.
  const drop = u.order?.unloadAt;
  if (!u.routing && drop && (drop === "here" || inUnloadRange(u.pos, drop))) {
    completeOrder(u);
    return true;
  }
  const prev = speedOf(u);
  const accel = u.card.acceleration;
  if (u.routing || u.turnTo !== undefined || !advancing(u)) {
    decelerate(u, hf);
    if (speedOf(u)) return false;
  }
  if (u.routing) return false;
  if (u.turnTo !== undefined) {
    if (rotate(u, u.turnTo)) u.turnTo = undefined;
    return false;
  }
  if (!u.order || !advancing(u)) return false;
  const { path, kind } = u.order;
  const reverse = kind === "reverse";
  const ground = hf.cover(...u.pos);
  const terrainSpeed =
    gameSpeed(u.card.speed[ground === 3 ? 0 : 1]) / (ground === FOREST && !u.squad ? FOREST_TIME_FACTOR : 1);
  let speed = reverse ? Math.min(terrainSpeed, gameSpeed(u.card.reverseSpeed)) : terrainSpeed;
  speed *= [1, 0.75, 0][impairment(u, "机动")];
  if (u.squad) speed *= [1, 0.6, 0.2][u.pressureBand] * (u.sprintEnd > 0 ? 2 : 1);
  let left = speed * DT,
    endSpeed = speed;
  if (accel && u.next < path.length) {
    const dir = bearing(u.pos, path[u.next]);
    const align = Math.cos(dir + (reverse ? Math.PI : 0) - u.heading);
    const b = 1.2 * accel;
    let limit = speed;
    if (!u.queue?.length) {
      // Cap the final approach using the remaining polyline, not straight-line distance.
      let remaining = distance(u.pos, path[u.next]);
      for (let i = u.next + 1; i < path.length && remaining < (speed * speed) / (2 * b) + speed * DT; i++)
        remaining += distance(path[i - 1], path[i]);
      limit = Math.min(limit, Math.sqrt(2 * b * remaining));
    }
    const next =
      align < Math.SQRT1_2
        ? Math.max(0, prev - b * DT)
        : prev > limit
          ? Math.max(limit, prev - b * DT)
          : align >= Math.cos(Math.PI / 6)
            ? Math.min(limit, prev + accel * DT)
            : prev;
    if (align < Math.SQRT1_2 && prev) {
      decelerate(u, hf);
      rotate(u, dir + (reverse ? Math.PI : 0));
      return false;
    }
    endSpeed = next;
    left = ((prev + next) * DT) / 2;
    if (!left && align < Math.cos(Math.PI / 6)) {
      rotate(u, dir + (reverse ? Math.PI : 0));
      u.velocity = [0, 0];
      return false;
    }
  }
  const start = u.pos;
  let turned = false;
  while (left > 0 && u.next < path.length) {
    const to = path[u.next],
      d = distance(to, u.pos);
    // Pivot through sharp turns, following gentle bends without cutting across the route.
    const direction = bearing(u.pos, to);
    if (d > 0) {
      const goal = direction + (reverse ? Math.PI : 0);
      if (!turned) {
        rotate(u, goal);
        turned = true;
      }
      if (Math.cos(goal - u.heading) < (accel ? Math.SQRT1_2 : 0.94)) break;
    }
    if (d <= left) {
      u.pos = to;
      u.next++;
      left -= d;
    } else {
      u.pos = [u.pos[0] + Math.sin(direction) * left, u.pos[1] - Math.cos(direction) * left];
      left = 0;
    }
  }
  if (u.next >= path.length) {
    if (u.order.embark) return false; // Rendezvous completes only when a seat is available.
    if (u.order.approach) {
      // Transition inside this order so a queued move cannot outrun the salvo.
      activate(u,{ path:[u.pos,u.pos], kind:"move", force:u.order.approach });
      u.velocity = [0,0];
      return true;
    }
    completeOrder(u);
    return true;
  }
  const length = distance(u.pos, start);
  const factor = accel && length ? endSpeed / length : 1 / DT;
  u.velocity = [(u.pos[0] - start[0]) * factor, (u.pos[1] - start[1]) * factor];
  return false;
}

export class Encounter {
  readonly infantry: InfantryCombat;
  time = 0;
  units: Unit[];
  shots: Shot[] = [];
  events: Event[] = [];
  private ticks = 0;
  private hf: Terrain;
  private readonly vision: Pick<HeightField, "rules" | "cover">;
  private nextSlot = 0;
  finished = false;
  freeAir = false;
  arrived?: (unit: Unit, order: Order) => void;
  screen?: (point: Point, radius: number, duration: number) => void;
  groundHit?: (source: Unit, point: Point, radius: number, height: number) => void;
  constructor(hf: Terrain, start: Placement[], private seed = 42) {
    this.infantry = new InfantryCombat(this, seed);
    this.hf = hf;
    this.vision = { rules: hf.rules ?? DEFAULT_VISION_RULES, cover: (x, y) => hf.cover(x, y) };
    this.units = [];
    for (const p of start) this.add(p);
  }
  add(p: Placement) {
    if (!p.id || this.units.some(u => u.id === p.id)) throw new Error("单位编号为空或重复");
    const u = spawn(p, this.seed, this.nextSlot++);
    if (u.card.wing) launchPlane(u,u.altitude);
    else if (u.card.rotor) u.air = hover(this.hf, u.pos, u.altitude);
    this.units.push(u);
    return u;
  }
  // Rebuild equipment-dependent state before tick zero, preserving object
  // identity for the selection, passengers, garrison and route planner.
  refit(u:Unit, card:Card) {
    const index=this.units.indexOf(u);
    if (this.time || index<0 || card.id!==u.card.id) throw Error("只能改装开局部署的同一单位");
    const fresh=spawn({id:u.id, team:u.team, pos:u.pos, heading:u.heading, card,
      altitude:u.air?.mode, freight:u.freight, radar:u.radar}, this.seed,index);
    if (card.wing) launchPlane(fresh,fresh.altitude);
    else if (card.rotor) fresh.air=hover(this.hf,u.pos,fresh.altitude);
    Object.defineProperties(u,Object.getOwnPropertyDescriptors(fresh));
    u.disabled=undefined;
    u.designation=undefined;
    u.radarPending=false;
    u.lock=undefined;
    if (u.order?.strike || u.order?.force || u.order?.approach || u.queue?.some(o=>o.strike || o.force || o.approach)) command(u);
  }
  state() {
    return { time: this.time, ticks: this.ticks, nextSlot: this.nextSlot, units: this.units, freeAir:this.freeAir,
      shots: this.shots, events: this.events, fires: this.infantry.fires, draw: this.infantry.draw };
  }
  restore(s: ReturnType<Encounter["state"]>) {
    this.ticks = s.ticks;
    this.nextSlot = s.nextSlot;
    this.freeAir = s.freeAir;
    this.time = s.time;
    this.units = s.units;
    this.shots = s.shots;
    this.events = s.events;
    this.infantry.fires = s.fires;
    this.infantry.draw = s.draw;
    // structuredClone keeps shared references and draw cursors, but strips
    // prototypes and evaluates getters. Restore only these known runtime types.
    Object.setPrototypeOf(s.draw, FiringDraws.prototype);
    for (const u of s.units) {
      for (const d of [u.draws, u.squad?.draws, u.parts?.draws])
        if (d) Object.setPrototypeOf(d, FiringDraws.prototype);
      Object.defineProperty(u, "cooldown", { get: cooldown, enumerable: true, configurable: true });
    }
  }
  emit(e: Omit<Event, "time">) {
    this.events.push({ time: this.time, ...e });
    if (this.events.length > 1500) this.events.splice(0, 200);
  }
  nominalRange(u: Unit, target?: Unit) {
    // Combat models the flash of each shot and its decay. Applying the replay
    // firing flag as well would count that exposure twice.
    const visibility = target ? targetVisibility(this.vision, ...target.pos, target.card.stealth * target.flash,
      !!target.air, !!this.infantry.building(target), false) : 1;
    return opticsRange(u, target, visibility, this.vision.rules);
  }
  // Detection and a clear line of fire are separate. At deployment the view
  // can query the former without ticking the simulation or acquiring locks.
  detects(u: Unit, target: Unit | { pos: Point }, aimable?: Unit[]) {
    const v = "card" in target ? target : undefined;
    const d = distance(u.pos, target.pos);
    const optics = this.nominalRange(u, v);
    const detectable = optics > 0 && d <= optics;
    if (!detectable && !(aimable && v && u.card.guns.some(g => d <= rangeFor(g, u, v)))) return false;
    const los = this.hf.lineOfSight(u.pos, target.pos, eye(u), v ? eye(v) : 1.8);
    if (aimable && v && los.shootableWhenSpotted && los.physicalVisible) aimable.push(v);
    return detectable && los.visible && los.requiredOptics <= optics;
  }
  private sight(alive: Unit[]) {
    const seen = new Set<string>();
    const clear = new Map<Unit, Unit[]>();
    for (const u of alive) {
      const aimable: Unit[] = [];
      clear.set(u, aimable);
      for (const v of alive) {
        if (u.team === v.team) continue;
        if (this.detects(u, v, aimable)) seen.add(v.id);
      }
    }
    for (const v of alive) {
      const visible = seen.has(v.id);
      if (visible !== v.seen) this.emit({ kind: visible ? "spot" : "lost", who: v.id, point: v.pos });
      v.seen = visible;
    }
    for (const u of alive) {
      if (u.order?.force) continue;
      if (u.weaponsOff || this.infantry.contested(u)) {
        u.support = [];
        u.lock = undefined;
        u.waiting = u.weaponsOff ? "停火" : "楼内争夺";
        continue;
      }
      let best: { id: string; gun: number } | undefined,
        score = -Infinity;
      const candidates = new Map<string, { i: number; score: number }[]>();
      // Show the furthest gate reached by any known target. No hidden target is identified.
      let gate = alive.some((v) => v.team !== u.team && v.seen) ? 1 : 0;
      for (const v of clear.get(u)!) {
        const emitter=v.radar && u.card.guns.some((g,i)=>g.guidance?.seeker===200 && u.ammo[i] && enabled(u,g));
        if ((!v.seen && !emitter) || (u.order?.focus && u.order.focus !== v.id)) continue;
        const d = distance(u.pos, v.pos);
        gate = Math.max(gate, 2);
        const side = this.infantry.top(u, v, this.center(u), this.center(v)) ? 3 : face(v, u.pos);
        const choices = new Map<number, { i: number; dealt: number; expected: number }>();
        for (const [i, g] of u.card.guns.entries()) {
          if (!v.seen && g.guidance?.seeker!==200) continue;
          const run=u.order?.strike;
          if (run?.mode==="strafe" && g.strafe && (!g.guidance || !run.aligned || !nearLane(run,v.pos))) continue;
          const reach = rangeFor(g, u, v);
          if (!enabled(u, g) || !u.ammo[i] || d < g.min || !reach || d > reach) continue;
          gate = Math.max(gate, 3);
          if (movingBlocks(u, g) || !inArc(u,g,v.pos)) continue;
          gate = 4;
          const dealt = damage(g, v.card, topAttack(g, d, reach) ? 3 : side, d) * this.infantry.cover(v, g);
          if (dealt <= 0) continue;
          // BattleSystemHelpers 27134, normal guided/unguided comparison.
          const expected = dealt * (g.guidance ? g.horizontal / (activeAPS(v) ? 5 : 1.4) : hitEstimate(g, v.card, d));
          if (expected > (choices.get(g.weaponId)?.expected ?? 0))
            choices.set(g.weaponId, { i, dealt, expected });
        }
        const mounts: { i: number; score: number }[] = [];
        candidates.set(v.id, mounts);
        for (const { i, dealt } of choices.values()) {
          const g = u.card.guns[i];
          // Keep a useful lock. Rank new candidates by time to inflict damage and the remaining HP.
          const count = Math.max(1, operators(u, g));
          const delay =
            g.mag === 1 ? g.reload / count : ((g.burst - 1) * g.gap + g.interval / count) / g.burst;
          const value =
            Math.min(dealt, v.hp) / v.hp / Math.max(0.3, delay) +
            (u.lock?.id === v.id && u.card.guns[u.lock.gun].weaponId === g.weaponId ? 10 : 0)
            - (u.flight ? d/100000 : 0);
          mounts.push({ i, score: value });
          const preferred = v.id === u.priority;
          const keepingPriority = best !== undefined && best.id === u.priority;
          if (preferred !== keepingPriority ? preferred : value > score) {
            best = { id: v.id, gun: i };
            score = value;
          }
        }
      }
      if (!best) {
        u.lock = undefined;
        u.support = [];
        const inRange = alive.some(
          (v) =>
            v.team !== u.team &&
            v.seen &&
            u.card.guns.some((g, i) => {
              const d = distance(u.pos, v.pos), reach = rangeFor(g, u, v);
              return enabled(u, g) && u.ammo[i] && d >= g.min && reach > 0 && d <= reach;
            }),
        );
        u.waiting = !u.card.guns.some((g) => enabled(u, g))
          ? "各武器已关闭"
          : u.sprintEnd > 0
            ? "冲刺中无法瞄准"
            : !u.ammo.some((n, i) => n && enabled(u, u.card.guns[i]))
              ? "弹药耗尽"
              : !gate
                ? "未发现目标"
                : !inRange
                  ? "无目标在射程内"
                  : gate <= 2
                    ? "射界受阻"
                    : gate === 3
                      ? u.flight ? "目标在射界外" : "需停车射击"
                      : "预计无法击穿";
      } else {
        u.waiting = undefined;
        const id = best.id;
        const ranked = candidates
          .get(id)!
          .sort((a, b) => b.score - a.score)
          .map((c) => c.i);
        const previous = u.lock ? [u.lock, ...u.support] : [];
        const locks: Aim[] = [];
        for (const [gun, crew] of assign(u, ranked)) {
          const g = u.card.guns[gun];
          const old = previous.find((l) => l.id === id && u.card.guns[l.gun].weaponId === g.weaponId);
          const ready =
            old?.ready ?? this.time + sample(u.draws, g, "aim") * aimFactor(u)[u.pressureBand] * aimTime(u);
          locks.push({ id, gun, ready, crew });
        }
        [u.lock, ...u.support] = locks;
        if (canHalt(u) && !u.card.acceleration && !u.air) u.velocity = [0, 0];
      }
    }
  }
  ground(p: Point) { return this.hf.ground(...p); }
  center(u: Unit): Center {
    return [...u.pos, u.air ? flyingHeight(this.hf, u) : this.hf.ground(...u.pos) + u.card.height / 2];
  }
  shoot(u: Unit, v: Unit | undefined, lock: Aim, ground?: FirePoint) {
    const index = lock.gun,
      g = u.card.guns[index];
    const pos = v?.pos ?? ground!.point;
    const d = distance(u.pos, pos);
    const reach = v ? rangeFor(g, u, v) : g.range;
    if(g.payload && (!ground || !u.flight || !u.order?.strike || v)) return;
    if (!reach || (d > reach && (!g.payload || precision(g))) || d < g.min) return;
    if (g.artillery && (d <= 0 || !ground) || g.guidance && (!v || !canGuide(this.shots,u,g,v))) return;
    const from = this.center(u);
    const to: Center = v ? this.center(v) : [...pos, ground!.height];
    const dist = Math.hypot(d, to[2] - from[2]);
    // Restrict the overkill gate to certain damage from already airborne
    // missiles. The full mixed-fire recursive score is not yet available.
    if (v && g.guidance && !v.squad && !v.air && !v.card.defense) {
      let committed = 0;
      // 27361 +45d..499 / #54863 ACTIVE_APS_IGNORES_ONE_MISSILE.
      let reserve = activeAPS(v);
      for (const shot of this.shots) {
        const m = shot.missile;
        if (!m || m.diversion || m.lost || shot.to !== v.id || hitChance(shot.gun, v, 1) < 1) continue;
        const source = this.units.find(x => x.id === shot.from);
        if (!source || (requiresLink(shot) && source.pressureBand)) continue;
        if (reserve && shot.gun.interceptable) { reserve = false; continue; }
        const side = shot.forcedTop ? 3 : face(v, [m.origin[0],m.origin[1]]);
        committed += damage(shot.gun,v.card,side,shot.distance);
      }
      if (committed >= v.hp) return;
    }
    const modifier = dispersionFactor[u.pressureBand] * dispersionFactor[impairment(u, "火控")];
    const flight = g.payload ? release(this,u,g,from,to) : g.artillery ? launchArc(from, to, g,
      scatter(u.draws.next(0,360)*Math.PI/180, u.draws.next(0,1000)), modifier, ground?.radius) :
      g.guidance ? missileLaunch(from, to, u, g, reach, this.time) : launch(
      from,
      to,
      u.velocity,
      v?.velocity ?? [0, 0],
      g.referenceRange && g.range !== g.referenceRange ? { ...g, range: g.referenceRange } : g,
      deviation(u.draws.next(), u.draws.next()),
      modifier,
    );
    if (!flight) return;
    this.commit(u,index,lock.crew,{
      ground,
      forcedTop: !!v && (this.infantry.top(u, v, from, to) || topAttack(g, d, reach)),
      ...flight,
      start: this.time,
      from: u.id,
      to: v?.id ?? "",
      previous: to,
      distance: dist,
      gun: g,
    });
  }
  commit(u:Unit,index:number,crew:Soldier[],shot:Shot) {
    if (!u.ammo[index] || !spend(u,index,crew)) return;
    const g=shot.gun;
    if (this.freeAir && u.flight) u.ammo[index]=g.quantity;
    this.shots.push(shot);
    this.emit({kind:"fire",who:u.id,to:shot.to || undefined,point:[...u.pos],ammo:g.ammo,distance:shot.distance,
      roundId:g.ammoId,muzzle:[...shot.velocity,shot.climb,shot.altitude]});
    u.shots++;
    u.lastFire = this.time;
    u.flash = Math.min(4.5, u.flash + g.flash);
    u.lastGun = index;
    if (g.payload?.kind==="drag" || g.payload?.kind==="bomb") return;
    // A round has its own inventory. The gun owns the burst and reload cycle.
    const cycle = u.cycles.get(g.weaponId)!;
    const hands = Math.max(1, cycle.hands);
    const delay =
      --cycle.burstLeft > 0
        ? g.gap
        : cycle.interval * (u.squad ? reloadFactor[u.pressureBand] / hands : loadTime(u));
    cycle.nextShot = this.time + Math.max(DT, delay);
    if (++cycle.rounds >= g.mag) {
      cycle.rounds = 0;
      cycle.reloaded = this.time + (cycle.reload * reloadMultiplier(g, u.pressureBand) * loadTime(u)) / hands;
    }
  }
  private advanceShot(s: Shot, spots: Spot[]) {
    if(s.guard) return advanceGuard(this,this.hf,s);
    activateLaser(this,this.hf,s,spots,DT);
    const age = this.time - s.start;
    if (s.drop && !s.missile) return advanceDrop(this,this.hf,s);
    if (s.arc && !s.missile) {
      advanceArc(s,this.time,DT);
      return shellImpact(this,this.hf,s);
    }
    if (s.missile) {
      const u = this.units.find(x => x.id === s.from)!;
      const target = this.units.find(x => x.id === s.to);
      const result = guide(s,u,target,target ? this.center(target) : s.missile.last,this.hf,this.time,DT,this,spots);
      if (result === "flying") return "flying";
      if (result === "impact") return;
      if (typeof result === "string") {
        if (result === "miss") u.misses++;
        this.emit({ who:s.from, to:s.to || target?.id, ammo:s.gun.ammo, distance:s.distance,
          kind: result, point: [s.missile.pos[0], s.missile.pos[1]] });
        return;
      }
      if (result.shield) { intercept(this,s,result.shield); return; }
      u.contacts++;
      this.infantry.impact(s,position(s,result.time),result.time,result.direct);
      return;
    }
    if (s.ground) {
      const shield = shieldContact(this,s,Math.max(0,age-DT),Math.min(s.duration,age));
      if (shield) { intercept(this,s,shield); return; }
      if (this.time - s.start + 1e-8 < s.duration) return "flying";
      groundImpact(this, s, s.ground, position(s, s.duration));
      return;
    }
    const v = this.units.find((x) => x.id === s.to)!;
    const event = { who: s.from, to: v.id, ammo: s.gun.ammo, distance: s.distance };
    if (!v.hp || v.carrierId) {
      if (age + 1e-8 < s.duration) return "flying";
      this.infantry.impact(s, position(s, s.duration), s.duration);
      this.emit({ ...event, kind: "late", point: v.pos });
      return;
    }
    const now = this.center(v);
    const contact = sweep(s, age - DT, age, s.previous, now, v.heading, v.card);
    const shield = shieldContact(this,s,age-DT,age,typeof contact === "object" ? contact.time : age);
    s.previous = now;
    if (shield) {
      const source = this.units.find(x => x.id === s.from)!;
      if (this.hf.lineOfSight(s.origin,shield.unit.pos,eye(source),eye(shield.unit)).physicalVisible)
        intercept(this,s,shield);
      else this.emit({ ...event, kind:"blocked", point:position(s,shield.time) });
      return;
    }
    if (contact === "flying") return "flying";
    const u = this.units.find((x) => x.id === s.from)!;
    if (contact === "miss") {
      this.infantry.impact(s, position(s, s.duration), s.duration);
      u.misses++;
      this.emit({ ...event, kind: "miss", point: position(s, s.duration) });
      return;
    }
    if (
      !this.hf.lineOfSight(s.origin, v.pos, eye(u), eye(v))
        .physicalVisible
    ) {
      this.emit({ ...event, kind: "blocked", point: contact.point });
      return;
    }
    u.contacts++;
    this.infantry.impact(s, contact.point, contact.time, v, contact.distance);
  }
  receive(u: Unit, v: Unit, amount: number, stress: number, point: Point, ammo: string,
    side?: number, critical = 0, distance?: number) {
    if (!v.hp || v.carrierId) return;
    const loss = Math.min(v.hp, amount);
    v.hp -= loss;
    // DeathComponent.LastDamage carries post-armour damage, including overkill.
    // The event delta remains the amount of HP actually removed.
    if (!v.hp) v.fatalHit = { amount, source: u.id };
    const lost = casualties(v);
    v.lastHit = this.time;
    v.recoveryTicks = 0;
    v.pressure = Math.min(
      v.card.maxStress,
      v.pressure + stress + (v.card.maxStress * amount) / v.card.hp,
    );
    this.emit({
      who: u.id, to: v.id, ammo, distance,
      kind: !v.hp ? "kill" : loss ? "hit" : "bounce",
      loss: !v.hp ? {team:v.team,pos:[...v.pos],spotted:v.seen} : undefined,
      face: v.squad ? undefined : side,
      faults: impair(v, critical, loss, this.time),
      ...(lost ? { casualties: lost, survivors: v.squad!.people.length } : {}),
      damage: loss,
      point,
    });
    if (!v.hp) {
      u.kills++;
      command(v);
      v.lock = undefined;
      v.support = [];
      v.seen = false;
    }
  }
  step() {
    if (this.finished) return;
    this.time = ++this.ticks * DT;
    for (const u of this.units) {
      if (!u.hp || u.carrierId) continue;
      if (u.order?.focus && !this.units.some(v => v.hp && !v.carrierId && v.id === u.order?.focus)) completeOrder(u);
      if (u.card.radar) updateRadar(u, this.time, advancing(u));
      const order = u.order;
      if (!this.infantry.building(u) && travel(u, this.hf,this.units,this.freeAir)) {
        this.emit({ kind: "arrival", who: u.id, point: u.pos });
        if (order?.onArrival) this.arrived?.(u, order);
      }
    }
    const spots = designations(this,this.hf);
    for (const u of this.units) if (u.hp && u.cm) updateFlares(u, this.time, this.shots);
    const airborne: Shot[] = [];
    for (const u of this.units) if (u.sprintEnd && u.sprintEnd <= this.time + 1e-8) u.sprintEnd = 0;
    const held = new Set<Cycle>();
    for (const s of this.shots) {
      if (s.gun.guidance?.preventReload && requiresLink(s)) {
        const c = this.units.find(u => u.id === s.from)?.cycles.get(s.gun.weaponId);
        if (c?.reloaded && !held.has(c)) { c.reloaded += DT; held.add(c); }
      }
      if (this.advanceShot(s, spots) === "flying") airborne.push(s);
      else s.ended=true;
    }
    this.shots = airborne.filter(s=>!s.intercepted && !s.guard?.intercepted);
    this.infantry.step(this.ticks);
    for (const u of this.units) if (u.hp) progress(u, this.time, this.ticks % Math.round(1 / DT) === 0);
    const alive = this.units.filter((u) => u.hp > 0 && !u.carrierId);
    if (this.ticks % 4 === 1) this.sight(alive);
    defend(this,this.hf,alive);
    // Take the snapshot after both sides aim and before either fires. H keeps
    // aiming and gates the trigger on being targeted by a visible opponent.
    const threatened = new Set(alive.filter((v) => v.seen && v.lock).map((v) => v.lock!.id));
    for (const u of alive) {
      u.threatened = threatened.has(u.id);
      if (u.priority && !alive.some((v) => v.id === u.priority)) u.priority = undefined;
      if (u.order?.force) {
        forceStep(this, this.hf, u, u.order.force);
        continue;
      }
      if (u.order?.strike) strikeStep(this,u,u.order.strike);
      if (!u.lock || u.weaponsOff) continue;
      const v = alive.find((x) => x.id === u.lock!.id);
      if (!v) {
        u.lock = undefined;
        u.support = [];
        continue;
      }
      if (u.returnFire && !u.threatened) continue;
      const locks = [u.lock, ...u.support].filter((l) => u.ammo[l.gun] && enabled(u, u.card.guns[l.gun]));
      [u.lock, ...u.support] = locks;
      const ready = locks.filter((l) => {
        const g = u.card.guns[l.gun],
          c = u.cycles.get(g.weaponId)!;
        if (g.guidance?.seeker===200 && !v.radar) return false;
        const run=u.order?.strike;
        if(run?.mode==="strafe" && g.strafe && (!g.guidance || !run.aligned || !nearLane(run,v.pos))) return false;
        return !movingBlocks(u, g) && inArc(u,g,v.pos) && this.time + 1e-8 >= Math.max(c.nextShot, c.reloaded, l.ready);
      });
      if (!ready.length) continue;
      const los = this.hf.lineOfSight(
        u.pos,
        v.pos,
        eye(u),
        eye(v),
      );
      if (los.shootableWhenSpotted && los.physicalVisible) {
        for (const l of ready) this.shoot(u, v, l);
        [u.lock, ...u.support] = locks.filter((l) => u.ammo[l.gun]);
      } else {
        u.lock = undefined;
        u.support = [];
      }
    }
  }
}
