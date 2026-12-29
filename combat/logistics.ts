import { advancing, distance, stressLevel, type Encounter, type Gun, type Round, type Team, type Unit } from "./engine/engagement.ts";
import { aimTime, loadTime, parts } from "./engine/drill-damage.ts";
import { speedOf } from "./engine/drill-motion.ts";
import type { Point } from "../src/route";
import { inUnloadRange } from "./commands.ts";
import type { Garrisons } from "./garrison";
import { SEAT_WEIGHT, type Transport } from "./transport.ts";

export type Depot = {
  id: string; team: Team; pos: Point; points: number; radius: number;
  heal?: boolean; repair?: boolean; ammo?: boolean;
};

// SupplyConfig #54884. The client computes HP gain and supply debit per
// 100 ms pulse. Cost is per second, prorated on the last partial tick.
const PULSE = .1, EPS = 1e-8;
export const DEPOT_RADIUS = 75;
export const SUPPLY_PRICE = 10 / 1000;
const CARGO_REFILL = 50;
const moving = (u: Unit) => advancing(u) || speedOf(u) > .1;
const idle = (u: Unit) => !u.lock && !u.order?.force && !u.exitRemaining &&
  !moving(u) && !stressLevel(u);

function repairParts(u: Unit, time: number) {
  if (!u.parts) return;
  const aim = aimTime(u), reload = loadTime(u);
  for (const part of parts) u.parts.levels[part] = 0;
  const rescale = (end: number, factor: number) => end <= time ? end : time + (end - time) / factor;
  for (const l of u.lock ? [u.lock, ...u.support] : []) l.ready = rescale(l.ready, aim);
  for (const c of u.cycles.values()) {
    if (!c.burstLeft) c.nextShot = rescale(c.nextShot, reload);
    c.reloaded = rescale(c.reloaded, reload);
  }
}

// A resurrected operator needs ammunition. Restore their actual weapon slots
// empty, then pay the same per-round price as for surviving operators.
function heal(u: Unit, amount: number, now: number) {
  u.hp = Math.min(u.card.hp, u.hp + amount);
  if (u.card.hp - u.hp < EPS) {
    u.hp = u.card.hp;
    repairParts(u, now);
  }
  if (u.squad && u.card.roster) {
    const n = Math.ceil((u.hp - EPS) / u.card.hp * u.card.roster.length);
    while (u.squad.people.length < n && u.squad.missing.length)
      u.squad.people.push(u.squad.missing.pop()!);
  }
}

function ammoSlot(u: Unit, g: Gun, i: number) {
  if (!u.squad || !u.card.roster) return { deficit: g.quantity - u.ammo[i] };
  const carries = (m: { primary: number; special: number }) => m.primary === g.weaponId || m.special === g.weaponId;
  const limit = g.quantity / u.card.roster.filter(carries).length;
  const crew = u.squad.people.filter(carries);
  return { deficit: limit * crew.length - u.ammo[i], crew, limit };
}

// SupplySystem.ExplodeSupply, BattleSystemConstants.SUPPLY_CRATE_SCALING_POWER.
// Reference ammo 459. Only hit points and stress scale with remaining stock.
export function supplyExplosion(points: number): Round {
  const scale = (points / 1000) ** Math.fround(.33);
  return { ammo: "补给殉爆", damage: 10 * scale, stress: 500 * scale, kind: 2,
    pen: 100, far: 100, range: 1, min: 0, critical: 1, radius: 60, stressRadius: 90, overpressure: 6 };
}

export class Logistics {
  readonly depots = new Map<string, Depot>();
  readonly active = new Map<string, string>();
  private partial = new Map<string, number[]>();
  private serial = 0;
  constructor(private sim: Encounter, private trucks: Transport, private houses: Garrisons, start: Depot[],
    private ground: (p: Point) => number) {
    for (const d of start) this.add(d);
  }

  state() {
    return { depots: this.depots, active: this.active, partial: this.partial, serial: this.serial };
  }
  restore(s: ReturnType<Logistics["state"]>) { Object.assign(this, s); }

  add(d: Depot) {
    if (!d.id || this.depots.has(d.id) || !d.pos.every(Number.isFinite) || !(d.radius > 0) ||
        !(d.points > 0) || !Number.isFinite(d.points + d.radius)) throw new Error("补给点参数无效或重复");
    this.depots.set(d.id, structuredClone(d));
  }

  deliver(v: Unit, point: Point = v.pos) {
    if (!inUnloadRange(v.pos, point) || (v.air && v.air.height > 2.5 + EPS)) return;
    if (!v.hp || !v.freight || !this.sim.units.includes(v)) return;
    let id: string;
    do id = "drop-" + ++this.serial; while (this.depots.has(id));
    this.add({ id, team: v.team, pos: [...point], points: v.freight, radius: DEPOT_RADIUS });
    v.freight = 0;
    return this.depots.get(id);
  }

  load(v: Unit, depotId: string, requested = Infinity) {
    const d = this.depots.get(depotId);
    if (!d || d.team !== v.team || !v.hp || !this.sim.units.includes(v) || !idle(v) ||
        distance(v.pos, d.pos) > d.radius || !(requested > 0)) return 0;
    const kg = Math.min(d.points, this.trucks.space(v).freight, requested);
    v.freight += kg;
    d.points -= kg;
    if (d.points < EPS) this.depots.delete(d.id);
    return kg;
  }

  forget(id: string) {
    this.partial.delete(id);
    this.active.delete(id);
  }

  private explosions: Depot[] = [];
  private detonating = false;
  impact(source: Unit, point: Point, radius: number, height: number) {
    // DealAOEDamage queries the 3D supply index within HealthAOERadius + 10.
    for (const d of this.depots.values()) {
      if (Math.hypot(distance(d.pos, point), height - this.ground(d.pos)) > radius + 10) continue;
      this.depots.delete(d.id);
      this.explosions.push(d);
    }
    if (this.detonating || !this.explosions.length) return;
    this.detonating = true;
    try {
      // A chain can add to this queue. Remove each depot before firing it.
      for (const d of this.explosions)
        this.sim.infantry.blast(source, supplyExplosion(d.points), d.pos, this.ground(d.pos));
    } finally {
      this.detonating = false;
      this.explosions.length = 0;
    }
  }

  private treatment(u: Unit, stock: number, mobile: boolean) {
    const squad = u.squad;
    const hpRate = (squad ? 1 : .35) * (mobile ? .5 : 1);
    const costRate = squad ? .5 : 25;
    // RepairSystem (12174, 12176) checks positive stock before the pulse.
    // Only missing health / capacity shortens it. Ammo instead clamps to stock.
    let gain = Math.min(u.card.hp - u.hp, hpRate * PULSE);
    if (squad && u.card.roster) {
      // Healing must not grow a squad past free seats / building capacity.
      const vehicle = u.carrierId && this.sim.units.find(v => v.id === u.carrierId);
      const b = this.houses.current(u);
      // IsNeedRepairing +325 uses a strict > 125 kg to revive one operator.
      const space = vehicle && this.trucks.space(vehicle);
      const extra = vehicle && space ?
        (vehicle.card.freightCapacity && space.freight <= SEAT_WEIGHT ? 0 : space.seats) :
        b?.cap ? b.cap - this.houses.count(this.sim.units, b, u.team) : Infinity;
      const limit = (squad.people.length + extra) * u.card.hp / u.card.roster.length;
      gain = Math.max(0, Math.min(gain, limit - u.hp));
    }
    if (gain > 0) heal(u, gain, this.sim.time);
    return Math.min(stock, gain * costRate / hpRate);
  }

  private rearm(u: Unit, stock: number, mobile: boolean) {
    const partial = this.partial.get(u.id) ?? [];
    this.partial.set(u.id, partial);
    let spent = 0;
    const restore = (i: number, refill: Gun["refill"], need: number) => {
      if (!refill || !refill.seconds || !refill.cost || need <= 0) return 0;
      const prev = partial[i] ?? 0;
      const amount = Math.min(need - prev, (stock - spent) / refill.cost,
        PULSE * (mobile ? .5 : 1) / refill.seconds);
      if (amount <= 0) return 0;
      const n = Math.floor(prev + amount + EPS);
      spent += amount * refill.cost;
      partial[i] = Math.max(0, prev + amount - n);
      return n;
    };
    u.card.guns.forEach((g, i) => {
      if (u.ammo[i] === g.quantity) return;
      const slot = ammoSlot(u, g, i);
      let n = restore(i, g.refill, slot.deficit);
      u.ammo[i] += n;
      if (slot.crew) for (const m of slot.crew) {
        const gain = Math.min(n, slot.limit - m.stock[i]);
        m.stock[i] += gain;
        n -= gain;
        if (!n) break;
      }
    });
    const smoke = u.card.smoke;
    if (smoke) u.smokeLeft += restore(u.ammo.length, smoke.refill, smoke.quantity - u.smokeLeft);
    const d = u.card.defense;
    if (u.cm && d) u.cm.count += restore(u.ammo.length + 1, d.refill, d.count - u.cm.count);
    const aps = u.card.aps;
    if (u.aps && aps) u.aps.count += restore(u.ammo.length + 2, aps.refill, aps.count - u.aps.count);
    return spent;
  }

  step() {
    this.active.clear();
    const vehicles = this.sim.units.filter(u => u.hp && u.supply > EPS && u.card.support &&
      !stressLevel(u) && (u.card.support.moving || !moving(u)));
    const depots = [...this.depots.values()];
    if (!vehicles.length && !depots.length) return;
    for (const d of depots) {
      let enemy: Team | undefined, defended = false;
      for (const u of this.sim.units) {
        if (!u.hp || u.air || u.carrierId || distance(u.pos, d.pos) > d.radius) continue;
        if (u.team === d.team) { defended = true; break; }
        enemy = u.team;
      }
      if (!defended && enemy) d.team = enemy;
    }
    for (const u of this.sim.units) {
      if (!u.hp || u.lock || u.order?.force || u.exitRemaining || stressLevel(u) || this.sim.infantry.contested(u)) continue;
      const carrier = u.carrierId ? this.sim.units.find(v => v.id === u.carrierId) : undefined;
      const inMotion = moving(carrier ?? u);
      const service = (source: Depot | Unit, stock: number, mobile: boolean) => {
        const rules = "card" in source ? source.card.support! : source;
        let spent = 0;
        if ((u.squad ? rules.heal : rules.repair) !== false && u.hp < u.card.hp)
          spent += this.treatment(u, stock, mobile);
        if (rules.ammo !== false && stock > spent + EPS) {
          spent += this.rearm(u, stock - spent, mobile);
          if (!mobile && u.card.support) {
            const { points, pointCost } = u.card.support;
            const gain = Math.max(0, Math.min(points - u.supply, CARGO_REFILL * PULSE,
              pointCost > 0 ? (stock - spent) / pointCost : Infinity));
            u.supply += gain;
            spent += gain * pointCost;
          }
        }
        if (spent > EPS) this.active.set(u.id, source.id);
        return Math.max(0, stock - spent);
      };
      // One source per recipient per pulse. A stationary depot takes priority.
      const depot = !inMotion && depots.find(d => d.team === u.team && d.points > EPS && distance(d.pos, u.pos) <= d.radius);
      if (depot) {
        depot.points = service(depot, depot.points, false);
        if (depot.points < EPS) this.depots.delete(depot.id);
        continue;
      }
      const v = vehicles.find(v => {
        const s = v.card.support!;
        // 12174 +4ca and 12202 +5b6: a moving source only services loaded
        // recipients. CanWorkOnMove also gates the recipient movement check.
        return v.team === u.team && v.supply > EPS && (s.self || u !== v) &&
          (!moving(v) || !!carrier) && (s.moving || !inMotion) &&
          !u.flight && (s.targets & (u.air ? 8 : u.squad ? 2 : 4)) &&
          distance(v.pos, u.pos) <= s.radius;
      });
      if (v) v.supply = service(v, v.supply, true);
    }
  }
}
