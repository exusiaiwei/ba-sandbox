import type { Card, Team, Terrain, Unit } from "./engine/engagement.ts";
import { altitudeMode, airbornePath, canLand } from "./helicopters.ts";
import { designate } from "./designation.ts";
import { flare, setRadar } from "./guidance.ts";
import { snapPoint, type NavGrid } from "../src/navigation.ts";
import type { Spawn } from "../src/maps";
import type { Point } from "../src/route";
import type { BuildingHit } from "../src/scenery";
import type { Mark } from "../src/scene-contract.ts";
import type { navigation } from "./navigation.ts";
import { arrivalSlots } from "./spawns.ts";
import type { Entry, Purchase, Rules } from "./reinforcements.ts";
import { createSession, deployment } from "./session.ts";
import { unloadControl } from "./unload.ts";
import { ability, assault, canEngage, fireGate } from "./commands.ts";

type Source = {
  map: string; hf: Terrain; grid: NavGrid;
  route: ReturnType<typeof navigation>["route"];
  costs?: ReturnType<typeof navigation>["costs"];
  cards: Map<number, Card>; marks: () => Mark[];
  garrisonAt: (p: Point) => BuildingHit | null;
  spawns?: Spawn[]; report?: (message: string) => void;
};

export function groundEntries(spawns: Spawn[], grid: NavGrid, kind: "ground" | "helicopter" | "aircraft" = "ground") {
  const entries: Entry[] = [];
  for (const spawn of spawns) {
    if (spawn.unit !== kind || (spawn.team !== 0 && spawn.team !== 1)) continue;
    const pos: Point = [...spawn.p];
    if (!pos.every(Number.isFinite) || (kind==="ground" && (pos[0] < 0 || pos[1] < 0 ||
        pos[0] >= grid.w * grid.px || pos[1] >= grid.h * grid.px))) continue;
    const team = spawn.team === 0 ? "A" : "B";
    const yaw = (spawn as Spawn & { yaw?: number }).yaw ?? 0;
    const index = entries.filter(e => e.team === team).length + 1;
    entries.push({ id: team + (kind === "ground" ? "-" : kind==="aircraft" ? "-P" : "-H") + index, team, pos, heading: -yaw,
      ...(kind === "helicopter" ? { helicopter: true } : kind==="aircraft" ? {plane:true} : {}) });
  }
  return entries;
}

// This is a read-only projection of the editor. Only changes to the deployment
// enter the simulation. Never write clock ticks into Yjs, history or a room.
export function createSandbox(source: Source, rules: Rules = {}) {
  const { hf, grid, route, cards, garrisonAt, report } = source;
  const read = () => source.marks().filter(m => m.map === source.map && (m.type === "unit" || m.type === "supply"));
  const signature = (m: Mark) => JSON.stringify([m.type, m.color, m.pts[0], m.unitId, m.mods, m.roof, m.garrison, m.yaw, m.r]);
  const initial = read();
  const base = deployment(initial, cards, grid, garrisonAt);
  const session = createSession(hf, base.start, report, { grid, route, garrisonAt, depots: base.depots,
    entries: rules.entries ?? [
      ...groundEntries(source.spawns ?? [], grid), ...groundEntries(source.spawns ?? [], grid, "helicopter"),
      ...groundEntries(source.spawns ?? [], grid, "aircraft"),
    ], economy: rules.economy, freeAir:rules.freeAir });
  const unload = unloadControl(session);
  const signatures = (marks: Mark[]) => new Map(marks.map(m => [m.id, { placement: signature(m), altitude: m.alt ?? "low" }]));
  let seen = signatures(initial);
  let skipped = new Set(base.skipped);
  function sync() {
    const marks = read();
    const next = signatures(marks);
    const prior = new Map(session.sim.units.map(u => [u.id, u]));
    const changed = marks.filter(m => {
      const was = seen.get(m.id), now = next.get(m.id)!;
      if (now.placement !== was?.placement) return true;
      // Changing flight mode in the editor must not teleport a moving
      // helicopter back to its starting marker or reset its velocity.
      const u = prior.get(m.id);
      if (u?.air && now.altitude !== was.altitude) altitudeMode(u, now.altitude);
      return false;
    });
    for (const id of seen.keys()) if (!next.has(id)) {
      const u = prior.get(id);
      if (u) session.remove(u);
      session.logistics.depots.delete(id);
      skipped.delete(id);
    }
    for (const m of changed) {
      const u = prior.get(m.id);
      const { start: [p], depots: [d] } = deployment([m], cards, grid, garrisonAt);
      const same = u && p && u.card.id === p.card.id && u.team === p.team &&
        JSON.stringify(u.card.mods) === JSON.stringify(p.card.mods);
      if (u && !same) session.remove(u);
      const old = session.logistics.depots.get(m.id);
      if (!d) session.logistics.depots.delete(m.id);
      skipped.delete(m.id);
      try {
        if (d) {
          if (old) Object.assign(old, d, { points: old.points });
          else if (!seen.has(m.id)) session.logistics.add(d);
        } else if (p) {
          if (u && same) {
            if (u.hp) session.relocate(u, p);
          } else session.add(p);
        } else skipped.add(m.id);
      } catch (e) {
        skipped.add(m.id);
        report?.(e instanceof Error ? e.message : String(e));
      }
    }
    seen = next;
  }

  // A point purchase is distinct from an editor's explicit-entry request.
  // Never move the map origin to a "nearby" cell. Plan before debiting so an
  // unreachable click or stale worker response cannot spend money.
  const arrivals = new Set<Promise<unknown>>();
  async function reinforceAt(team: Team, point: Point, order: Purchase) {
    return (await reinforceBatchAt(team, point, [order]))[0];
  }
  function reinforceBatchAt(team: Team, point: Point, orders: Purchase[], signal?: AbortSignal) {
    const result = routeBatch(team, point, structuredClone(orders), signal);
    arrivals.add(result);
    const clear = () => { arrivals.delete(result); };
    result.then(clear, clear);
    return result;
  }
  async function settled() {
    do {
      await Promise.allSettled([...arrivals]);
      await session.plans.settled();
    } while (arrivals.size || session.plans.size);
  }
  async function routeBatch(team: Team, point: Point, orders: Purchase[], signal?: AbortSignal) {
    const sim = session.sim, r = session.reinforcements;
    if (sim.finished || rules.entries) throw new Error("增援需要当前地图的原始入口");
    if (!orders.length || !point.every(Number.isFinite)) throw new Error("需要选择单位和有效落点");
    const slots = arrivalSlots(point);
    const assigned = new Set<string>();
    const ground = [...r.entries.values()].filter(e => e.team === team && !e.helicopter && !e.plane);
    const planes = [...r.entries.values()].filter(e=>e.team===team && e.plane);
    const air = [...r.entries.values()].filter(e => e.team === team && e.helicopter);
    // Compare entrances once, at the click, not at each unit's offset.
    let bestGround: Promise<Entry> | undefined;
    async function chooseGround(center: Point) {
      if (!source.costs) throw new Error("增援导航图不可用");
      const costs = await source.costs(ground.map(e => e.pos), center);
      const least = Math.min(...costs);
      if (!Number.isFinite(least)) throw new Error("没有可达的己方地面入口");
      return ground[costs.indexOf(least)];
    }
    const plans = await Promise.all(orders.map(async (order, i) => {
      const flying = !!(order.card.rotor || order.card.wing);
      const entries = order.card.wing ? planes : flying ? air : ground;
      if (order.card.wing && !planes.length) throw new Error("当前地图没有己方固定翼入口");
      if (!entries.length) throw new Error(flying ? "当前地图没有己方直升机入口" : "当前地图没有己方地面入口");
      const valid = (p: Point) => flying && !order.drop
        ? airbornePath(p, p, grid.w * grid.px, grid.h * grid.px)?.path[1]
        : snapPoint([...p], grid, 18);
      const center = valid(point);
      if (!center) throw new Error("集结点不可通行");
      let rally: Point | null | undefined;
      while (true) {
        const slot = slots.next();
        if (slot.done) break;
        rally = i === 0 ? center : valid(slot.value);
        if (rally && !assigned.has(rally.join())) break;
        rally = null;
      }
      if (!rally) throw new Error("落点附近没有足够的可通行位置");
      assigned.add(rally.join());
      if (flying && order.drop && !canLand(hf, rally)) throw new Error("请在空地卸载");
      let entry = entries[0];
      if (flying) {
        const distance2 = (e: Entry) => (e.pos[0]-center[0])**2 + (e.pos[1]-center[1])**2;
        for (const e of entries) if (distance2(e) < distance2(entry)) entry = e;
        return { request: { ...order, entry: entry.id, rally }, path: [entry.pos, rally] };
      }
      if (ground.length > 1) entry = await (bestGround ??= chooseGround(center));
      const plan = await route({ id: "preview", team, card: order.card, pos: entry.pos, heading: entry.heading ?? 0 },
        entry.pos, rally, true);
      if (sim.finished || session.sim !== sim) throw new Error("推演已切换，增援已取消");
      if (!plan || plan.path.length < 2 || plan.fallback) throw new Error("原图路线不可用，未扣费");
      return { request: { ...order, entry: entry.id, rally }, path: plan.path };
    }));
    if (sim.finished || session.sim !== sim) throw new Error("推演已切换，增援已取消");
    signal?.throwIfAborted();
    const ids = r.requestBatch(plans);
    return plans.map(({request: {entry, rally}}, i) =>
      ({id:ids[i], entry, origin:[...r.entries.get(entry)!.pos] as Point, rally}));
  }
  const move = (u: Unit, to: Point, append = false) => session.plans.issue(u, to, "move", append);
  function enter(u: Unit, b: BuildingHit, append = false) {
    if (!u.squad || !b.canEnterNow || !u.hp || u.carrierId) return false;
    if (session.houses.current(u)?.idx === b.idx && !append) { session.stop(u); return true; }
    return move(u, session.houses.target(b), append);
  }
  function forceFire(u: Unit, point: Point, append = false) {
    if (!u.hp || u.carrierId) return false;
    const building = garrisonAt(point) ?? undefined;
    const site = { point: [...point] as Point, height: hf.ground(...point) + (building?.eye || 1), building };
    const reason = !append && fireGate(session.houses.terrain, u, site);
    if (reason) { report?.(reason); return false; }
    return session.plans.issue(u, point, "move", append, { force: site });
  }
  function interact(u: Unit, target: Unit, append = false) {
    if (!u.hp || !target.hp || u.carrierId || target.carrierId) return false;
    const b = session.houses.current(target);
    if (target.team !== u.team) {
      if (b && assault(u, target, b, hf)) return enter(u, b, append);
      u.returnFire = false;
      return session.plans.issue(u, target.pos, "attack", append, {
        focus: target.id, stationary: !u.flight && !append && canEngage(u, target, session.houses.terrain),
      });
    }
    if (u.squad && target.card.seats) return session.transport.board(u, target, append);
    if (target.squad && u.card.seats) return session.transport.board(target, u, append);
    if (b && u.squad) return enter(u, b, append);
    return move(u, target.pos, append);
  }
  return {
    session, sync, cards, settled, move, interact, enter, forceFire, fireMission:session.fireMission, airStrike:session.airStrike, reinforceAt, reinforceBatchAt, unload, unloadAt: session.unloadAt,
    designate(u: Unit, target: Unit | Point | null) {
      if (Array.isArray(target) && !airbornePath(target, target, grid.w * grid.px, grid.h * grid.px)) return false;
      return designate(session.sim, session.houses.terrain, u, target);
    },
    altitude: altitudeMode,
    flare: (u: Unit) => flare(u, session.sim.time),
    radar(u: Unit, on: boolean) {
      return session.field.includes(u) && setRadar(u, on, session.sim.time);
    },
    sprint: (u: Unit) => ability(u, "KeyZ", session.sim.time, session.houses),
    smoke: (u: Unit) => ability(u, "KeyX", session.sim.time, session.houses),
    get skipped() { return [...skipped]; },
    checkpoint() {
      const saved = session.checkpoint(), at = new Map(seen), omitted = new Set(skipped);
      return { time: saved.time, restore() {
        unload.cancel();
        saved.restore();
        seen = new Map(at);
        skipped = new Set(omitted);
        sync();
      } };
    },
    reset() {
      unload.cancel();
      session.reset();
      seen = signatures(initial);
      skipped = new Set(base.skipped);
      sync();
    },
    // New objects only. Include incoming units and hide mounted squads while
    // retaining their individual simulation state for cargo inspection.
    marks(): Mark[] {
      const units: Mark[] = session.field.map(u => ({
        id: u.id, map: source.map, type: "unit", pts: [[...u.pos]], color: u.team === "A" ? "own" : "enemy",
        unitId: u.card.id, ...(u.card.mods ? { mods:{ ...u.card.mods } } : {}), yaw: -u.heading, alt: u.air?.mode, at: 0, roof: session.houses.current(u)?.standH,
      }));
      for (const d of session.logistics.depots.values()) units.push({
        id: d.id, map: source.map, type: "supply", pts: [[...d.pos]], color: d.team === "A" ? "own" : "enemy",
        r: d.radius, at: 0,
      });
      return units;
    },
  };
}
