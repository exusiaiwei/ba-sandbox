import { command, distance, type Encounter, type Unit, type Card } from "./engine/engagement.ts";
import type { Planner } from "./engine/drill-orders.ts";
import { snapPoint, type NavGrid } from "../src/navigation.ts";
import type { Point } from "../src/route";
import { canLand } from "./helicopters.ts";
import type { Garrisons } from "./garrison";

// GameConfig #54802, CargoContainerComponent.GetFreeCapacity. Ordinary ground
// carriers have seats only. Mixed cargo trucks also share a payload limit.
const REACH = 10;
export const SEAT_WEIGHT = 125;

// Passenger count, not the number of squads, consumes seats and shared payload.
export function capacity(card: Card, passengers: Card[]) {
  const used = passengers.reduce((n,c) => n + (c.roster?.length ?? 0), 0);
  const kg = card.freightCapacity ?? 0;
  const total = Math.min(card.seats ?? 0, kg ? Math.floor(kg / SEAT_WEIGHT) : Infinity);
  return { used, total, remaining: total - used, freight: Math.max(0, kg - used * SEAT_WEIGHT) };
}

export function checkCargo(card: Card, passengers: Card[], freight: number) {
  const slots = capacity(card, passengers);
  if (passengers.some(c=>!c.roster?.length) || slots.remaining < 0 ||
      !Number.isFinite(freight) || freight < 0 || freight > slots.freight)
    throw new Error("增援超出载重或座位数");
}

export class Transport {
  private retry = new WeakMap<Unit, number>();
  state() {
    const pending = new Map<Unit, number>();
    for (const u of this.sim.units) if (u.order?.embark && this.retry.has(u)) pending.set(u, this.retry.get(u)!);
    return pending;
  }
  restore(s: Map<Unit, number>) { this.retry = new WeakMap(s); }
  constructor(private sim: Encounter, private houses: Garrisons, private plans: Planner,
    private report: (message: string) => void, private grid?: NavGrid) {}

  passengers(vehicle: Unit) {
    return this.sim.units.filter(u => u.hp && u.carrierId === vehicle.id);
  }

  space(vehicle: Unit) {
    const used = this.passengers(vehicle).reduce((n, u) => n + u.squad!.people.length, 0);
    const capacity = vehicle.card.freightCapacity ?? 0;
    const freight = Math.max(0, capacity - vehicle.freight - used * SEAT_WEIGHT);
    const seats = Math.max(0, (vehicle.card.seats ?? 0) - used);
    return { used, seats: capacity ? Math.min(seats, Math.floor(freight / SEAT_WEIGHT)) : seats, freight };
  }

  reason(u: Unit, v: Unit) {
    if (!u.hp || !v.hp || !u.squad || u.carrierId || v.team !== u.team || !v.card.seats ||
        !this.sim.units.includes(u) || !this.sim.units.includes(v)) return "无法登车";
    if (v.air && !v.order && !canLand(this.houses.terrain, v.pos)) return "直升机需要在空地接人";
    if (this.space(v).seats < u.squad.people.length) return "载具空间不足";
    return "";
  }

  // Orders go through the ordinary planner, including a garrison's exit timer.
  // An explicit board order never reserves seats in a second, invisible queue.
  async board(u: Unit, vehicle: Unit, append = false) {
    const issue = this.reason(u, vehicle);
    if (issue) throw new Error(issue);
    if (!append && this.near(u, vehicle)) {
      this.load(u, vehicle);
      return true;
    }
    return !!await this.plans.issue(u, [...vehicle.pos], "move", append, { embark: vehicle.id });
  }

  private near(u: Unit, v: Unit) {
    // LoadEntitySystem.InfantryLoadingUpdate, non-animated ground branch.
    const inReach = !this.houses.current(u) &&
      Math.hypot(distance(u.pos, v.pos), this.sim.ground(u.pos) - this.sim.ground(v.pos)) < REACH;
    if (inReach && v.air) {
      v.air.boarding = true;
      return !v.order && !Math.hypot(...v.velocity) && v.air.height <= (v.freight ? 2.5 : 1) + 1e-6;
    }
    return inReach;
  }

  private load(u: Unit, vehicle: Unit) {
    this.plans.cancel(u);
    command(u);
    u.lock = undefined;
    u.support = [];
    u.waiting = undefined;
    u.sprintEnd = 0;
    u.seen = false;
    u.velocity = [0, 0];
    u.carrierId = vehicle.id;
    u.pos = [...vehicle.pos];
    for (const other of this.sim.units) {
      if (other.lock?.id === u.id) {
        other.lock = undefined;
        other.support = [];
      }
    }
  }

  private landing(v: Unit, i: number): Point | null {
    for (let n = 0; n < 8; n++) {
      const a = v.heading + Math.PI + ((i + n) % 8) * Math.PI / 4;
      const r = 3 + v.card.length / 2;
      const p: Point = [v.pos[0] + r * Math.sin(a), v.pos[1] - r * Math.cos(a)];
      const valid = this.grid ? snapPoint(p, this.grid, 3) : p;
      if (valid) return valid;
    }
    return null;
  }

  unload(v: Unit, passenger?: Unit) {
    if (!v.hp || !this.sim.units.includes(v) || (v.air && v.air.height > (v.freight ? 2.5 : 1) + 1e-6)) return [];
    const landed: Unit[] = [];
    for (const u of this.passengers(v)) {
      if (passenger && passenger !== u) continue;
      const p = this.landing(v, landed.length);
      if (!p) { this.report("没有可用的下车位置"); break; }
      u.carrierId = undefined;
      u.pos = p;
      u.heading = v.heading;
      // UnloadCommand + CalculateStressDamageFromFixedValue. A floor, not a delta.
      const floor = .5 * u.card.maxStress * v.pressure / (v.card.maxStress || 1);
      if (floor > u.pressure) {
        u.pressure = floor;
        u.lastHit = this.sim.time;
        u.recoveryTicks = 0;
      }
      landed.push(u);
    }
    return landed;
  }

  private wreck(v: Unit, u: Unit, index: number) {
    u.pos = this.landing(v, index) ?? [...v.pos];
    u.carrierId = undefined;
    // UpdateDeadContainerSquad, ground branch. Integer percent per living person.
    const hit = v.fatalHit;
    const proportion = Math.fround((hit?.amount ?? 0) / v.card.hp);
    const threshold = Math.trunc(Math.max(30, Math.min(100, Math.fround(proportion * 100))));
    const losses = u.squad!.people.filter(() => Math.min(99, Math.floor(u.squad!.draws.next() * 100)) < threshold).length;
    const source = this.sim.units.find(a => a.id === hit?.source);
    const damage = losses * u.card.hp / u.card.roster!.length;
    this.sim.receive(source ?? v, u, damage, u.card.maxStress, u.pos, "载具被毁");
  }

  step() {
    const sim = this.sim;
    const exits = new Map<Unit, number>();
    for (const v of sim.units) if (v.air) v.air.boarding = false;
    for (const u of sim.units) {
      if (!u.hp) continue;
      if (u.carrierId) {
        const v = sim.units.find(v => v.id === u.carrierId);
        if (!v) throw new Error("乘员缺少载具");
        if (v.hp) u.pos = [...v.pos];
        else {
          const n = exits.get(v) ?? 0;
          this.wreck(v, u, n);
          exits.set(v, n + 1);
        }
        continue;
      }
      const o = u.order;
      if (!o?.embark || u.routing) continue;
      const v = sim.units.find(v => v.id === o.embark);
      const reason = v ? this.reason(u, v) : "载具已离场";
      if (!v || reason) {
        this.plans.cancel(u);
        command(u);
        this.report(reason);
      } else if (this.near(u, v)) {
        this.load(u, v);
      } else if ((distance(o.path.at(-1)!, v.pos) >= REACH || u.next >= o.path.length) &&
          sim.time >= (this.retry.get(u) ?? 0)) {
        this.retry.set(u, sim.time + .5);
        void this.plans.redirect(u, [...v.pos], false).catch(() => this.report("登车寻路失败"));
      }
    }
  }
}
