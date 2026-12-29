import { advancing, DT, type Encounter, type Unit, type Placement, type Terrain } from "./engine/engagement.ts";
import { airbornePath } from "./helicopters.ts";
import { snapPoint, type NavGrid } from "../src/navigation.ts";
import type { Point } from "../src/route";
import type { BuildingHit } from "../src/scenery";

export type Deployed = Placement & { building?: BuildingHit };
type Route = { path: Point[]; fallback?: boolean };
export type FindRoute = (unit: Unit, a: Point, b: Point, fast: boolean) => Promise<Route | null>;

// 1.5.0.2 GameConfig #54802, HouseUnloadDelay / HouseUnloadSprintMultiplier.
// UnitUnloadingSystem.Update scales each tick, including mid-exit sprint changes.
const EXIT_SECONDS = 3;
const EXIT_SPRINT = 1.5;

const center = (b: BuildingHit): Point => [b.x, b.y];
const people = (u: Placement & Partial<Pick<Unit, "squad">>) => u.squad?.people.length ?? u.card.roster?.length ?? 0;

// Provisional cap per side so an enemy occupying the last slot can be assaulted.
export function denied(b: BuildingHit, arriving: Placement, occupants: Placement[]) {
  if (!b.canEnterNow || !arriving.card.roster) return "无法驻守";
  const used = occupants.reduce((n, u) =>
    n + (u.id === arriving.id || u.team !== arriving.team ? 0 : people(u)), 0);
  return b.cap > 0 && used + people(arriving) > b.cap ? "楼内容量不足" : "";
}

// Pick an exterior walkable cell on the near side of a rotated building.
// Never pass a blocked roof centre to the ground pathfinder.
export function doorstep(b: BuildingHit, toward: Point, grid: NavGrid) {
  let nearest: Point | null = null, best = Infinity;
  for (const f of b.footprints) {
    const dx = toward[0] - f.wx, dz = toward[1] - f.wz;
    const x = dx * f.c - dz * f.s, z = dx * f.s + dz * f.c;
    const scale = Math.max(Math.abs(x) / f.hx, Math.abs(z) / f.hz);
    if (!scale) continue;
    const pad = grid.px / Math.hypot(dx, dz);
    const edge: Point = [f.wx + dx * (1 / scale + pad), f.wz + dz * (1 / scale + pad)];
    const p = snapPoint(edge, grid, grid.px * 4);
    if (!p) continue;
    const d = Math.hypot(toward[0] - p[0], toward[1] - p[1]);
    if (d < best) { nearest = p; best = d; }
  }
  return nearest;
}

export function garrisons(hf: Terrain, report: (text: string) => void) {
  const smoke: { x: number; y: number; r: number; end: number }[] = [];
  const inside = new Map<string, BuildingHit>();
  const goals = new WeakMap<Point, BuildingHit>();
  const entries = new WeakMap<Point[], BuildingHit>();

  // Projectiles keep a copy of the firing position. Its observation point must
  // still be known if the shooter moves out before the projectile arrives.
  type Station = { b: BuildingHit; eye: number; floor: number };
  const stations = new Map<number, Map<number, Station>>();
  const origins = new WeakMap<Point, Station>();
  function occupy(u: Unit, b: BuildingHit) {
    inside.set(u.id, b);
    u.pos = center(b);
    u.velocity = [0, 0];
    const eye = b.eye > 0 ? b.eye : Math.max(1.6, u.card.height);
    if (!stations.has(b.x)) stations.set(b.x, new Map());
    // Encounter adds half the unit's height to get the projectile centre.
    stations.get(b.x)!.set(b.y, { b, eye, floor: eye - u.card.height / 2 });
  }
  function leave(u: Unit, sim: Encounter) {
    const b = inside.get(u.id)!;
    u.exitRemaining = undefined;
    inside.delete(u.id);
    const row = stations.get(b.x)!;
    const origin = row.get(b.y)!;
    for (const shot of sim.shots) {
      if (shot.from === u.id && shot.origin[0] === b.x && shot.origin[1] === b.y) origins.set(shot.origin, origin);
    }
    if (![...inside.values()].some(other => other.x === b.x && other.y === b.y)) {
      row.delete(b.y);
      if (!row.size) stations.delete(b.x);
    }
  }
  const station = (p: Point) => origins.get(p) ?? stations.get(p[0])?.get(p[1]);
  const terrain: Terrain = {
    rules: hf.rules,
    ground: (x, y) => hf.ground(x, y) + (stations.get(x)?.get(y)?.floor ?? 0),
    cover: (x, y) => hf.cover(x, y),
    surface: (x, y) => hf.ground(x, y),
    building: hf.building?.bind(hf),
    helicopterAltitude: hf.helicopterAltitude?.bind(hf),
    lineOfSight(a, b, eyeA, eyeB, opts) {
      const from = station(a), to = station(b);
      if (!from && !to && !smoke.length) return hf.lineOfSight(a, b, eyeA, eyeB, opts);
      return hf.lineOfSight(a, b, from?.eye ?? eyeA, to?.eye ?? eyeB, {
        ...opts, extraSmokes: smoke,
        ignoreA: from?.b.footprints ?? opts?.ignoreA, ignoreB: to?.b.footprints ?? opts?.ignoreB,
      });
    },
  };
  const occupants = (units: Unit[], b: BuildingHit) => units.filter(u => u.hp && inside.get(u.id)?.idx === b.idx);
  const destination = (u: Unit) => u.order && entries.get(u.order.path);
  function exitProgress(u: Unit) {
    if (!u.hp || !inside.has(u.id)) return;
    if (u.exitRemaining === undefined) return advancing(u) ? 0 : undefined;
    return 1 - u.exitRemaining / EXIT_SECONDS;
  }

  function route(grid: NavGrid, find: FindRoute): FindRoute {
    return async (u, a, b, fast) => {
      if (u.air) return airbornePath(a, b, grid.w * grid.px, grid.h * grid.px);
      const from = a === u.pos && inside.get(u.id);
      const target = goals.get(b);
      const start = from ? doorstep(from, b, grid) : a;
      const end = target ? doorstep(target, a, grid) : b;
      if (!start || !end) return null;
      const result = await find(u, start, end, fast);
      // Bind entry to this exact order. Replacement, E, failed routes and stale
      // async replies cannot leave a pending entry on the unit.
      if (result && target) entries.set(result.path, target);
      return result;
    };
  }
  function step(sim: Encounter) {
    if (sim.finished) return;
    const pending: [Unit, Point[], BuildingHit][] = [];
    for (const u of sim.units) {
      if (!u.hp || u.carrierId || !u.order || u.routing) continue;
      if (inside.has(u.id)) {
        if (u.exitRemaining === undefined && !advancing(u)) continue;
        const remaining = u.exitRemaining ?? EXIT_SECONDS;
        u.exitRemaining = remaining - DT * (u.sprintEnd > sim.time ? EXIT_SPRINT : 1);
        continue;
      }
      const b = destination(u);
      if (b && advancing(u)) pending.push([u, u.order.path, b]);
    }
    sim.step();
    for (let i = smoke.length - 1; i >= 0; i--) {
      if (smoke[i].end <= sim.time + 1e-8) smoke.splice(i, 1);
    }
    // Keep occupancy, cover and close combat through the final tick. Ground
    // travel starts on the next tick, from the latest route's exterior point.
    for (const u of sim.units) {
      if (!inside.has(u.id)) continue;
      if (!u.hp) leave(u, sim);
      else if (u.order && u.exitRemaining !== undefined && u.exitRemaining <= 1e-8) {
        leave(u, sim);
        u.pos = u.order.path[0];
      }
    }
    for (const [u, path, b] of pending) {
      if (!u.hp || u.order?.path === path) continue;
      const reason = denied(b, u, occupants(sim.units, b));
      if (reason) report(reason + "，步兵停在楼外");
      else occupy(u, b);
    }
  }
  function state(sim: Encounter) {
    const routes = new Map<Point[], BuildingHit>(), launches = new Map<Point, Station>();
    for (const u of sim.units) for (const o of [u.order, ...u.queue ?? []]) {
      const b = o && entries.get(o.path);
      if (o && b) routes.set(o.path, b);
    }
    for (const shot of sim.shots) {
      const origin = origins.get(shot.origin);
      if (origin) launches.set(shot.origin, origin);
    }
    return { inside, smoke, routes, launches };
  }
  function restore(sim: Encounter, s: ReturnType<typeof state>) {
    inside.clear();
    stations.clear();
    for (const u of sim.units) {
      const b = s.inside.get(u.id);
      if (b) occupy(u, b);
    }
    smoke.splice(0, smoke.length, ...s.smoke);
    for (const [path, b] of s.routes) entries.set(path, b);
    for (const [p, origin] of s.launches) origins.set(p, origin);
  }
  return {
    state, restore,
    terrain, step, route, destination, exitProgress, smoke,
    place(u: Unit, sim: Encounter, building?: BuildingHit) {
      if (inside.has(u.id)) leave(u, sim);
      if (building) occupy(u, building);
    },
    current: (u: Unit) => inside.get(u.id),
    target(b: BuildingHit) {
      const p = center(b);
      goals.set(p, b);
      return p;
    },
    count: (units: Unit[], b: BuildingHit, team?: Unit["team"]) =>
      occupants(units, b).reduce((n, u) => n + (!team || u.team === team ? people(u) : 0), 0),
    reset(units: Unit[], start: Deployed[]) {
      inside.clear();
      smoke.length = 0;
      stations.clear();
      start.forEach((s, i) => { if (s.building) occupy(units[i], s.building); });
    },
  };
}
export type Garrisons = ReturnType<typeof garrisons>;
