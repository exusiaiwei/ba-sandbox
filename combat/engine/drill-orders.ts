import { inUnloadRange } from "../commands.ts";
import { autoReverse } from "./drill-motion.ts";
import type { Point } from "../../src/route";
import { command, distance, type Order, type Terrain, type Unit } from "./engagement.ts";

export type Move = Order["kind"];

export function selectUnits(current: Unit[], hits: Unit[], add: boolean, single: boolean): Unit[] {
  const prior = current.filter((u) => u.hp);
  if (single && !add) return hits.slice(0, 1);
  const candidates = hits.filter((u) => u.hp);
  if (!candidates.length) return add ? prior : [];
  const team = prior[0]?.team;
  const side = team && (add || candidates.some((u) => u.team === team)) ? team : candidates[0].team;
  const selected = new Set(add ? prior : []);
  for (const u of candidates) {
    if (u.team !== side) continue;
    if (single && selected.has(u)) selected.delete(u);
    else selected.add(u);
  }
  return [...selected];
}

export function center(points: Point[]): Point {
  const sum = points.reduce<Point>((p, q) => [p[0] + q[0], p[1] + q[1]], [0, 0]);
  return [sum[0] / points.length, sum[1] / points.length];
}

// A point translates the formation. A dragged line assigns slots in projected
// order along that line, so left and right wings don't swap when dragging back.
export function formation(origins: Point[], to: Point, end?: Point): Point[] {
  if (origins.length < 2) return origins.map(() => to);
  if (end && distance(to, end) > 0) {
    const dx = end[0] - to[0],
      dy = end[1] - to[1];
    const slots = origins
      .map(([x, y], i) => ({ i, along: x * dx + y * dy }))
      .sort((a, b) => a.along - b.along);
    const targets: Point[] = [];
    slots.forEach(({ i }, k) => {
      const f = k / (origins.length - 1);
      targets[i] = [to[0] + dx * f, to[1] + dy * f];
    });
    return targets;
  }
  const mid = center(origins);
  const scale = Math.min(1, 120 / Math.max(...origins.map((p) => distance(p, mid))));
  return origins.map(([x, y]) => [to[0] + (x - mid[0]) * scale, to[1] + (y - mid[1]) * scale]);
}

type Route = { path: Point[]; fallback?: boolean };
type FindPath = (u: Unit, from: Point, to: Point, fast: boolean) => Promise<Route | null>;
type Plan = { to: Point; tail?: Promise<Route | null | undefined> };
function lastPoint(u: Unit) {
  return (u.queue?.at(-1) ?? u.order)?.path.at(-1) ?? u.pos;
}

// One chain per vehicle. Only Shift orders wait for their predecessor.
// A fresh command invalidates all older replies, even if the worker has started.
export class Planner {
  private active = new Map<Unit, Plan>();
  private find: FindPath;
  private terrain?: Terrain;
  constructor(find: FindPath, terrain?: Terrain) {
    this.find = find;
    this.terrain = terrain;
  }
  get size() {
    return this.active.size;
  }
  async settled() {
    while (this.active.size) await Promise.allSettled([...this.active.values()].map(p => p.tail));
  }
  origin(u: Unit, append: boolean) {
    return append ? (this.active.get(u)?.to ?? lastPoint(u)) : u.pos;
  }
  cancel(u: Unit) {
    this.active.delete(u);
    u.routing = false;
  }
  clear() {
    for (const u of this.active.keys()) this.cancel(u);
  }
  // A pursuit updates only the current leg. Keep queued orders and discard a
  // late route if a stop, replacement, arrival or reset invalidated this order.
  async redirect(u: Unit, to: Point, enter: boolean) {
    const order = u.order;
    if ((!order?.focus && !order?.embark) || this.active.has(u)) return;
    const path = this.find(u, u.pos, to, false);
    const plan: Plan = { to, tail: path };
    this.active.set(u, plan);
    try {
      const route = await path;
      if (!u.hp || this.active.get(u) !== plan || order !== u.order || !route || route.path.length < 2) return;
      const queue = u.queue;
      command(u, order.embark ? { ...order, path: route.path } :
        { kind: enter ? "move" : "attack", focus: enter ? undefined : order.focus, path: route.path });
      u.queue = queue;
    } finally {
      if (this.active.get(u) === plan && plan.tail === path) this.cancel(u);
    }
  }
  issue(u: Unit, to: Point, move: Move, append: boolean, options: Omit<Order, "kind" | "path"> = {}) {
    if (!append) this.cancel(u);
    const plan: Plan = this.active.get(u) ?? { to };
    const previous = plan.tail;
    const noTravel = options.stationary || options.force;
    plan.to = noTravel ? this.origin(u, append) : to;
    this.active.set(u, plan);
    if (!append || !u.order) u.routing = true;
    const valid = () => this.active.get(u) === plan && !!u.hp && !u.carrierId;
    const execute = async () => {
      if (previous) await previous;
      if (!valid()) return;
      const from = append ? lastPoint(u) : u.pos;
      const route = noTravel ? { path: [from, from] } : await this.find(u, from, to, move === "fast");
      if (!valid()) return;
      u.routing = false;
      if (!route || route.path.length < 2) return null;
      const end = route.path.at(-1)!;
      if (options.unloadAt && options.unloadAt !== "here" && !inUnloadRange(end, options.unloadAt)) return null;
      const dz = this.terrain ? this.terrain.ground(...end) - this.terrain.ground(...from) : 0;
      const back = move === "move" && !append && !noTravel &&
        Math.hypot(distance(from, end), dz) < 50 && autoReverse(u, end);
      const order: Order = { ...options, path: route.path, kind: back ? "reverse" : move };
      command(u, order, append);
      return route;
    };
    const done = execute().finally(() => {
      if (this.active.get(u) === plan && plan.tail === done) this.cancel(u);
    });
    plan.tail = done;
    return done;
  }
}
