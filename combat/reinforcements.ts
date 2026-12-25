import { command, DT, distance, type Card, type Encounter, type Team, type Unit } from "./engine/engagement.ts";
import type { Planner } from "./engine/drill-orders.ts";
import type { Point } from "../src/route";
import { checkCargo, type Transport } from "./transport.ts";
import { SUPPLY_PRICE } from "./logistics.ts";

export type Entry = { helicopter?: boolean; plane?:boolean; id: string; team: Team; pos: Point; heading?: number; delay?: number };
export type Budget = {
  initial?: number; perMinute?: number;
  // Limit counts are for the selected deck, not the sum of all specializations.
  limits?: Record<number, number>;
  deckValue?: number; upkeep?: number; floor?: number;
};
export type Rules = { freeAir?:boolean; entries?: Entry[]; economy?: Partial<Record<Team, Budget>> };
export type Request = {
  entry: string; card: Card; passengers?: Card[]; freight?: number;
  rally?: Point; drop?: "unload" | "deliver";
};
export type Purchase = Omit<Request, "entry" | "rally">;
type Ticket = Request & { freeEntry?:boolean; id: string; team: Team; cost: number; due: number; path?: Point[] };
type Recovery = { team: Team; unitId: number; ready: number };

const roster = (r: Request) => [r.card, ...r.passengers ?? []];
const amount = (n: number) => Number.isFinite(n) && n >= 0;
const point = (p: Point) => p.length === 2 && p.every(Number.isFinite);
const DECK_CURVE = [[0, 1], [.075, .96], [.15, .7], [.25, .65], [.35, .3], [.5, 0], [1, 0]];

function incomeFactor(value: number, budget: Budget) {
  if (!budget.deckValue) return 1;
  const x = Math.min(1, value / budget.deckValue);
  if (budget.upkeep !== undefined) return Math.max(budget.floor ?? 0, 1 - budget.upkeep * x);
  const i = DECK_CURVE.findIndex(([end]) => end >= x);
  if (i <= 0) return 1;
  const [a, lo] = DECK_CURVE[i - 1], [b, hi] = DECK_CURVE[i];
  return lo + (hi - lo) * (x - a) / (b - a);
}

export class Reinforcements {
  readonly entries = new Map<string, Entry>();
  readonly pending = new Map<string, Ticket>();
  readonly recovery: Recovery[] = [];
  private tracked = new Set<Unit>();
  private arrivals = new Set<Unit>();
  private retired = new Map<Unit, number>();
  private serial = 0;
  private funds: Record<Team, number> = { A: Infinity, B: Infinity };
  private rules: Rules;

  constructor(private sim: Encounter, rules: Rules, private plans: Planner, private transport: Transport,
    private report: (text: string) => void) {
    this.rules = structuredClone(rules);
    for (const team of ["A", "B"] as const) {
      const b = this.rules.economy?.[team];
      if (!b) continue;
      if (![b.initial ?? 1000, b.perMinute ?? 300, b.deckValue ?? 0, b.upkeep ?? 0, b.floor ?? 0].every(amount)
        || (b.floor ?? 0) > 1 || Object.values(b.limits ?? {}).some(n => !Number.isInteger(n) || n < 0))
        throw new Error("经济参数无效");
      this.funds[team] = b.initial ?? 1000;
    }
    for (const entry of this.rules.entries ?? []) {
      if (!entry.id || this.entries.has(entry.id) || !point(entry.pos) || !amount(entry.delay ?? 0))
        throw new Error("增援入口无效或重复");
      this.entries.set(entry.id, entry);
    }
    for (const u of sim.units) this.tracked.add(u);
  }

  state() {
    return { entries: this.entries, pending: this.pending, recovery: this.recovery,
      arrivals: this.arrivals, retired: this.retired,
      tracked: this.tracked, funds: this.funds, serial: this.serial };
  }
  restore(s: ReturnType<Reinforcements["state"]>) { Object.assign(this, s); }

  status(team: Team) {
    const b = this.rules.economy?.[team];
    const value = this.sim.units.reduce((n, u) => n + (u.hp && !u.flight?.freeEntry && u.team === team ? u.card.cost * (u.card.upkeep ?? 1) : 0), 0);
    return { funds: this.funds[team], value, perMinute: b ? (b.perMinute ?? 300) * incomeFactor(value, b) : 0 };
  }

  available(team: Team, id: number) {
    const limits = this.rules.economy?.[team]?.limits;
    if (!limits) return Infinity;
    let n = limits[id] ?? 0;
    for (const u of this.sim.units) if (u.hp && !u.flight?.freeEntry && u.team === team && u.card.id === id) n--;
    for (const order of this.pending.values()) if (!order.freeEntry && order.team === team)
      for (const card of roster(order)) if (card.id === id) n--;
    for (const r of this.recovery) if (r.team === team && r.unitId === id) n--;
    return Math.max(0, n);
  }

  request(req: Request, path?: Point[]) {
    const entry = this.entries.get(req.entry);
    if (!entry) throw new Error("增援入口不存在");
    if (!!entry.helicopter !== !!req.card.rotor || !!entry.plane !== !!req.card.wing) throw new Error("单位和入口类型不匹配");
    const { team } = entry;
    const cargo = req.passengers ?? [], freight = req.freight ?? 0;
    checkCargo(req.card, cargo, freight);
    if (req.rally && !point(req.rally) || req.drop && !req.rally) throw new Error("需要有效集结点");
    if (req.drop === "unload" && !cargo.length || req.drop === "deliver" && !freight)
      throw new Error("到点卸载需要相应的乘员或补给");
    const freeEntry = !!req.card.wing && this.sim.freeAir;
    const count = new Map<number, number>();
    let cost = freight * SUPPLY_PRICE;
    for (const card of roster(req)) {
      if (freeEntry && card === req.card) continue;
      const n = (count.get(card.id) ?? 0) + 1;
      if (n > this.available(team, card.id)) throw new Error("单位未编入卡组、已用尽或正在冷却");
      count.set(card.id, n);
      cost += card.cost;
    }
    if (!amount(cost) || this.funds[team] + 1e-8 < cost) throw new Error("分数不足");
    let id: string;
    do id = "arrival-" + ++this.serial; while (this.sim.units.some(u => u.id === id || u.id.startsWith(id + "/")));
    const ticket: Ticket = { ...structuredClone(req), path: path && structuredClone(path), id, team, cost, freeEntry, due: this.sim.time + (freeEntry ? 0 : entry.delay ?? 0) };
    this.funds[team] = Math.max(0, this.funds[team] - cost);
    this.pending.set(id, ticket);
    return id;
  }

  // Plan the entire batch before charging. A late deck/cargo/budget failure
  // must leave no tickets, balance changes or gaps in deterministic IDs.
  requestBatch(plans: { request: Request; path: Point[] }[]) {
    const funds = {...this.funds}, serial = this.serial;
    const ids: string[] = [];
    try {
      // Purchase order fixes each vehicle's cargo and destination. Sorting
      // changes only the departure times, not the identity of the tickets.
      for (const {request,path} of plans) ids.push(this.request(request,path));
      const batch = new Set(ids);
      const next = new Map<string, number>();
      for (const t of this.pending.values()) {
        if (!batch.has(t.id)) next.set(t.entry, Math.max(next.get(t.entry) ?? 0, t.due));
      }
      // SortSpawnersQueue favours road speed within a ground queue. Each
      // SpawnCommand starts a 2.5 s timer and spawns in OnComplete.
      const schedule = ids.map(id=>this.pending.get(id)!).sort((a,b)=>b.card.speed[0]-a.card.speed[0]);
      for (const ticket of schedule) {
        if (ticket.freeEntry) continue;
        ticket.due = Math.max(ticket.due, next.get(ticket.entry) ?? 0) + 2.5;
        next.set(ticket.entry, ticket.due);
      }
      return ids;
    } catch (error) {
      for (const id of ids) this.pending.delete(id);
      this.serial = serial;
      this.funds = funds;
      throw error;
    }
  }

  cancel(id: string) {
    const r = this.pending.get(id);
    if (!r) return false;
    this.funds[r.team] += r.cost;
    return this.pending.delete(id);
  }

  // Buy fresh supplies only at a friendly entry. Loading a field depot is
  // handled by Logistics.load, which transfers real stock without charging.
  refill(v: Unit, requested = Infinity) {
    if (!this.sim.units.includes(v) || !v.hp || !this.atEntry(v) || Math.hypot(...v.velocity) || !(requested > 0)) return 0;
    const kg = Math.min(requested, this.transport.space(v).freight, this.funds[v.team] / SUPPLY_PRICE);
    if (kg <= 0) return 0;
    this.funds[v.team] = Math.max(0, this.funds[v.team] - kg * SUPPLY_PRICE);
    v.freight += kg;
    return kg;
  }

  private atEntry(u: Unit) {
    return [...this.entries.values()].some(e => e.team === u.team && !!u.card.rotor === !!e.helicopter && !!u.flight === !!e.plane && distance(e.pos, u.pos) <= 10);
  }

  // Editor removals incur neither a loss cooldown nor a refund.
  forget(u: Unit) {
    this.tracked.delete(u);
    this.arrivals.delete(u);
    this.retired.delete(u);
  }
  track(u: Unit) { this.tracked.add(u); }

  // Only transient purchases expire. Editor objects keep their IDs until
  // removed by their owner. Keep sources alive for shots and burning areas.
  collect(remove: (u: Unit) => void) {
    for (const [u, after] of this.retired) {
      if (this.sim.time < after || this.sim.shots.some(s => s.to === u.id || s.from === u.id) ||
          this.sim.infantry.fires.some(f => f.source === u)) continue;
      remove(u);
    }
  }

  private release(u: Unit, refund: boolean) {
    if (!this.tracked.delete(u)) return;
    if (this.arrivals.delete(u)) this.retired.set(u, this.sim.time + 5);
    if (u.flight?.freeEntry) return;
    const { cost, refundTime, respawnTime } = u.card;
    const missing = u.card.guns.reduce((sum, g, i) => sum + (g.quantity - u.ammo[i]) * (g.refill?.cost ?? 0), 0)
      + ((u.card.smoke?.quantity ?? 0) - u.smokeLeft) * (u.card.smoke?.refill?.cost ?? 0);
    // RefundUnit clamps the vehicle first, then adds surviving supply cargo.
    // The carrier's organic, unpurchased support pool is not freight.
    const chassis = cost * (.5 + .5 * u.hp / u.card.hp) - missing * .04;
    const returned = refund ? Math.max(.2 * cost, Math.min(.9 * cost, chassis)) + u.freight * SUPPLY_PRICE : 0;
    this.funds[u.team] += returned;
    // GameConfig.RefundLostAmmoTimeMultiplier = 0. Ammo price is not a time.
    const delay = refund ? Math.max(30 + .5 * (cost - returned), 0) + (refundTime ?? 0)
      : 420 + 1.5 * cost + (respawnTime ?? 0);
    this.recovery.push({ team: u.team, unitId: u.card.id, ready: this.sim.time + Math.max(1, delay) });
  }

  withdraw(u: Unit) {
    if (!u.hp || u.carrierId || !this.tracked.has(u) || !this.atEntry(u)) return false;
    for (const member of [u, ...this.transport.passengers(u)]) {
      this.release(member, true);
      this.plans.cancel(member);
      member.hp = 0;
      member.carrierId = undefined;
    }
    return true;
  }

  async retreat(u: Unit, entry?: string, append = false) {
    if (!u.hp || u.carrierId || !this.tracked.has(u)) return false;
    const e = [...this.entries.values()].filter(e => e.team === u.team && !!u.card.rotor === !!e.helicopter && !!u.flight === !!e.plane && (!entry || e.id === entry))
      .sort((a, b) => distance(u.pos, a.pos) - distance(u.pos, b.pos))[0];
    if (!e) return false;
    if (!append && this.atEntry(u)) return this.withdraw(u);
    // Airfields can be beyond the playable rectangle. Only a return order
    // may use a native off-map endpoint.
    if (u.flight) {
      if (!append) this.plans.cancel(u);
      command(u,{kind:"fast",path:[u.pos,[...e.pos]],onArrival:"withdraw"},append);
      return true;
    }
    return !!await this.plans.issue(u, e.pos, "fast", append, { onArrival: "withdraw" });
  }

  // Process arrivals at the end of the tick. A new unit has not moved at its due time.
  step() {
    for (const team of ["A", "B"] as const)
      if (this.rules.economy?.[team]) this.funds[team] += this.status(team).perMinute * DT / 60;
    for (const u of this.tracked) {
      if (!u.hp) this.release(u, false);
      else if (u.flight && !this.sim.freeAir && u.flight.fuel<=0 && u.order?.onArrival!=="withdraw")
        void this.retreat(u);
    }
    for (let i = this.recovery.length - 1; i >= 0; i--)
      if (this.recovery[i].ready <= this.sim.time + 1e-8) this.recovery.splice(i, 1);
    const flights = new Map<string,number>();
    for (const [id, r] of this.pending) {
      if (r.due > this.sim.time + 1e-8) continue;
      const e = this.entries.get(r.entry)!;
      // In free flight, spread simultaneous departures along the entry line
      // so selecting a group doesn't put every model at the same coordinate.
      let origin:Point=[...e.pos];
      if (r.freeEntry) {
        const i=flights.get(e.id)??0;
        flights.set(e.id,i+1);
        const offset=Math.ceil(i/2)*(i%2 ? 80 : -80);
        origin=[e.pos[0]+offset*Math.cos(e.heading??0),e.pos[1]+offset*Math.sin(e.heading??0)];
      }
      const create = (card: Card, name: string, carrierId?: string) => {
        const unit = this.sim.add({ id: name, team: e.team, card, heading: e.heading ?? 0, pos: [...origin],
          carrierId, freight: carrierId ? 0 : r.freight });
        this.track(unit);
        this.arrivals.add(unit);
        return unit;
      };
      const v = create(r.card, id);
      if (v.flight && r.freeEntry) v.flight.freeEntry=true;
      r.passengers?.forEach((c, i) => create(c, id + "/" + i, id));
      this.pending.delete(id);
      if (r.path) command(v, { kind: "fast", path: r.path, onArrival: r.drop });
      else if (r.rally) void this.plans.issue(v, r.rally, "fast", false, { onArrival: r.drop })
        .then(route => { if (route === null) this.report("增援无法抵达集结点，停在入口"); })
        .catch(() => this.report("增援寻路失败"));
    }
  }
}
