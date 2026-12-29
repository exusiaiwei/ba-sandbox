import { command, DT, Encounter, type Card, type Placement, type Terrain, type Unit } from "./engine/engagement.ts";
import { Planner } from "./engine/drill-orders.ts";
import { combined } from "./engine/drill-example.ts";
import { snapPoint, type NavGrid } from "../src/navigation.ts";
import type { Mark } from "../src/scene-contract.ts";
import { launchPlane } from "./flight.ts";
import { airbornePath, canLand, hover } from "./helicopters.ts";
import type { Point } from "../src/route";
import type { BuildingHit } from "../src/scenery";
import { denied, doorstep, garrisons, type Deployed, type FindRoute } from "./garrison.ts";
import { checkCargo, SEAT_WEIGHT, Transport } from "./transport.ts";
import { Logistics, DEPOT_RADIUS, type Depot } from "./logistics.ts";
import { planStrike, type StrikeRequest } from "./strike.ts";
import { inUnloadRange, planMission, type FireMission } from "./commands.ts";
import { Reinforcements, type Rules } from "./reinforcements.ts";

import { configuredCard } from "./catalog.ts";
export const sampleMap = "baltiisk-peninsula";
export { configuredCard } from "./catalog.ts";

export function deployment(marks: Mark[], cards: Map<number, Card>, grid: NavGrid,
  garrisonAt: (p: Point) => BuildingHit | null = () => null) {
  const start: Deployed[] = [];
  const depots: Depot[] = [];
  const skipped: string[] = [];
  for (const m of marks) {
    if (m.type !== "unit" && m.type !== "supply") continue;
    const team = m.color === "own" ? "A" : m.color === "enemy" ? "B" : null;
    const p = m.pts[0];
    if (m.type === "supply") {
      if (team && p?.every(Number.isFinite) && (m.r ?? DEPOT_RADIUS) > 0)
        depots.push({ id: m.id, team, pos: [...p], radius: m.r ?? DEPOT_RADIUS, points: 1000 });
      else skipped.push(m.id);
      continue;
    }
    const base = cards.get(m.unitId!);
    const card = base && configuredCard(base,m.mods);
    // 和规划一样按当前楼况判定。拆除或复原不会重写标记里旧的屋顶高度。
    const stationed = card?.roster && m.garrison !== false;
    const hit = stationed && p ? garrisonAt(p) : null;
    // 贴边或重叠建筑的几何中心可能落到地图外或另一栋楼，保留规划观察点。
    const building = hit?.canEnterNow ? { ...hit, x: p[0], y: p[1] } : null;
    const unknownRoof = stationed && (m.roof ?? 0) > 0 && !hit;
    const pos: Point | null = (card?.rotor || card?.wing) && p
      ? airbornePath(p, p, grid.w * grid.px, grid.h * grid.px) ? [...p] : null
      : building ? [building.x, building.y] : p && snapPoint(p, grid);
    if (!card || !team || !pos || unknownRoof) {
      skipped.push(m.id);
      continue;
    }
    const unit: Deployed = { id: m.id, card, team, pos: [...pos],
      heading: m.yaw == null ? (team === "A" ? 1 : -1) * Math.PI / 2 : -m.yaw };
    if (card.wing) unit.altitude=m.alt;
    if (card.rotor) unit.altitude = m.alt ?? "low";
    if (building) {
      if (denied(building, unit, start.filter(s => s.building?.idx === building.idx))) {
        skipped.push(m.id);
        continue;
      }
      unit.building = building;
    }
    start.push(unit);
  }
  return { start, skipped, depots };
}

export async function example(cards: Map<number, Card>, grid: NavGrid,
  route: (u: Placement, a: Point, b: Point) => Promise<{ path: Point[] } | null>) {
  return Promise.all(combined.map(async ([team, type, x, y, tx, ty, kind], i) => {
    const card = cards.get(type), pos = snapPoint([x, y], grid);
    if (!card || !pos) throw new Error("遭遇战示例与本地数据不匹配");
    const u: Placement = { id: "sample-" + i, team, card, pos, heading: (team === "A" ? 1 : -1) * Math.PI / 2 };
    const plan = await route(u, pos, [tx, ty]);
    if (!plan) throw new Error("示例路线不可用，请检查地图数据");
    u.order = { path: plan.path, kind };
    return u;
  }));
}

export type UnloadTarget = Point | BuildingHit | "here";
export type SessionOptions = Rules & {
  grid?: NavGrid; route?: FindRoute; depots?: Depot[];
  garrisonAt?: (point: Point) => BuildingHit | null;
};

export function createSession(hf: Terrain, start: Deployed[] = [], report: (text: string) => void = () => {},
  options: SessionOptions = {}) {
  const base = structuredClone(start);
  const houses = garrisons(hf, report);
  const { grid, route, garrisonAt, ...config } = options;
  const { depots = [], ...rules } = structuredClone(config);
  const straight: FindRoute = async (_, a, b) => ({ path: [a, b] });
  const plans = new Planner(grid ? houses.route(grid, route ?? straight) : route ?? straight, hf);
  function spawn() {
    const sim = new Encounter(houses.terrain, structuredClone(base), 42);
    sim.freeAir=!!rules.freeAir;
    houses.reset(sim.units, base);
    sim.infantry.building = houses.current;
    const transport = new Transport(sim, houses, plans, report, grid);
    const logistics = new Logistics(sim, transport, houses, depots, p => hf.ground(...p));
    const reinforcements = new Reinforcements(sim, rules, plans, transport, report);
    sim.screen = ([x,y],r,duration) => houses.smoke.push({ x,y,r,end:sim.time+duration });
    sim.groundHit = (u, p, radius, height) => logistics.impact(u, p, radius, height);
    sim.arrived = (u, o) => {
      if (u.air && (o.onArrival === "unloadAll" || o.onArrival === "deliver" || o.onArrival === "unload") &&
          !canLand(hf, u.pos)) {
        report("直升机无法在此降落，载荷留在机上");
        return;
      }
      if (o.onArrival === "unloadAll") {
        const landed = transport.unload(u);
        logistics.deliver(u, o.unloadAt === "here" ? undefined : o.unloadAt);
        // UnloadInfantry +1357 assigns the follow-up to each dismounted squad.
        // Leave entry, capacity and close combat to the normal garrison order.
        const target = o.unloadBuilding;
        if (target && landed.length) {
          const b = garrisonAt ? garrisonAt([target.x, target.y]) : target;
          if (!b?.canEnterNow || b.idx !== target.idx) {
            report("目标建筑已无法驻守，步兵留在车旁");
            return;
          }
          for (const squad of landed) {
            void plans.issue(squad, houses.target(b), "move", false)
              .then(path => { if (path === null) report("步兵无法抵达目标建筑"); })
              .catch(() => report("步兵进楼寻路失败"));
          }
        }
      }
      if (o.onArrival === "deliver") logistics.deliver(u);
      if (o.onArrival === "unload") transport.unload(u);
      if (o.onArrival === "withdraw" && !reinforcements.withdraw(u)) report("需要抵达己方入口才能撤出");
    };
    for (const u of sim.units) {
      if (u.carrierId) {
        const vehicle = sim.units.find(v => v.id === u.carrierId);
        if (!vehicle || !u.squad || u.team !== vehicle.team || !vehicle.card.seats || houses.current(u))
          throw new Error("初始乘车部署无效");
        command(u);
        u.pos = [...vehicle.pos];
      }
      validatePayload(u, transport);
    }
    return { sim, transport, logistics, reinforcements };
  }
  let world = spawn(), credit = 0, running = false, ticks = 0;
  function stop(u: Unit) {
    plans.cancel(u);
    command(u);
    if (u.flight) {
      u.flight.holding = true;
      u.flight.target = undefined;
    }
  }
  function canUnload(v: Unit) {
    return !world.sim.finished && !!v.hp && !v.carrierId && world.sim.units.includes(v) &&
      (v.freight > 0 || world.transport.passengers(v).length > 0);
  }
  // U plus a point and a second U share one order. The latter requires no path.
  async function unloadAt(v: Unit, target: UnloadTarget, append = false) {
    if (!canUnload(v)) return false;
    if (target === "here" && !append && !v.air) {
      stop(v);
      const landed = world.transport.unload(v);
      return !!world.logistics.deliver(v) || !!landed.length;
    }
    const from = plans.origin(v, append);
    // A ray-picked building has priority. Coordinate-only callers must hit the
    // actual footprint, not just the wider placement snap radius.
    let point: Point = target === "here" ? [...from] : Array.isArray(target) ? [...target] : [target.x, target.y];
    if (!point.every(Number.isFinite)) return false;
    const picked = target === "here" ? undefined : Array.isArray(target) ? garrisonAt?.(point) : target;
    const building = picked && (!Array.isArray(target) || picked.dist === 0) ? picked : undefined;
    if (building) {
      if (!grid || !building.canEnterNow) return false;
      const approach = doorstep(building, from, grid);
      if (!approach) return false;
      point = approach;
    }
    const here = target === "here" || (!v.air && !append && inUnloadRange(from, point));
    const end = grid && target !== "here" ? snapPoint(point, grid, 15) : point;
    if (!end || !inUnloadRange(end, point)) return false;
    if (v.air && !canLand(hf, end)) {
      report("请在空地卸载");
      return false;
    }
    return !!await plans.issue(v, end, "move", append, {
      onArrival: "unloadAll", unloadAt: target === "here" ? "here" : point, unloadBuilding: building, stationary: here,
    });
  }
  function check(p: Deployed) {
    if (!p.pos.every(Number.isFinite) || p.carrierId || (p.freight ?? 0) < 0 ||
        !Number.isFinite(p.freight ?? 0) || (p.freight ?? 0) > (p.card.freightCapacity ?? 0))
      throw new Error("部署位置或载重无效");
    if (p.building) {
      const reason = denied(p.building, p, world.sim.units.filter(u => u.hp && houses.current(u)?.idx === p.building?.idx));
      if (reason) throw new Error(reason);
    }
  }
  function add(p: Deployed) {
    check(p);
    if (world.reinforcements.pending.has(p.id.split("/")[0])) throw new Error("单位编号已被在途增援占用");
    const u = world.sim.add(structuredClone(p));
    world.reinforcements.track(u);
    if (p.building) houses.place(u, world.sim, p.building);
    return u;
  }
  function remove(u: Unit) {
    const { sim, transport, reinforcements, logistics } = world;
    if (!sim.units.includes(u)) return;
    for (const rider of transport.passengers(u)) {
      rider.carrierId = undefined;
      rider.pos = [...u.pos];
    }
    stop(u);
    houses.place(u, sim);
    reinforcements.forget(u);
    logistics.forget(u.id);
    // Administrative edits may reuse IDs. Never let an old projectile or
    // pending route hit the replacement; casualties use the ordinary kill path.
    sim.shots = sim.shots.filter(s => s.from !== u.id && s.to !== u.id);
    for (const v of sim.units) {
      if (v.order?.focus === u.id || v.order?.embark === u.id) stop(v);
      if (v.lock?.id === u.id) { v.lock = undefined; v.support = []; }
    }
    sim.units.splice(sim.units.indexOf(u), 1);
  }
  // A local pre-start loadout only owns squads it created. Never remove an
  // existing squad that boarded under orders, or bypass a configured budget.
  function canOutfit(v: Unit) {
    return !running && world.sim.time === 0 && !world.sim.finished && !!v.hp &&
      !!(v.card.seats || v.card.freightCapacity) && !rules.economy?.[v.team] &&
      !v.carrierId && world.sim.units.includes(v) &&
      world.transport.passengers(v).every(u=>u.id.startsWith(v.id+"/crew/"));
  }
  function canRefit(u:Unit) {
    return !running && !world.sim.time && !world.sim.finished && !!u.hp && !u.carrierId &&
      !rules.economy?.[u.team] && world.sim.units.includes(u);
  }
  function refit(u:Unit, card:Card) {
    if (!canRefit(u) || u.card.id!==card.id) throw Error("请在自由推演开始前改装当前单位");
    checkCargo(card,world.transport.passengers(u).map(v=>v.card),u.freight);
    const b=houses.current(u);
    if (b) {
      const reason=denied(b,{id:u.id,team:u.team,card,pos:u.pos,heading:u.heading},
        world.sim.units.filter(v=>v.hp && houses.current(v)?.idx===b.idx));
      if(reason) throw Error(reason);
    }
    world.sim.refit(u,structuredClone(card));
  }
  function outfit(v: Unit, passengers: Card[], freight = 0) {
    if (!canOutfit(v)) throw new Error("仅可在自由推演开局前设置载荷");
    checkCargo(v.card, passengers, freight);
    const old = world.transport.passengers(v);
    const occupied = new Set(world.sim.units.filter(u=>!old.includes(u)).map(u=>u.id));
    let index = 0;
    const ids = passengers.map(()=>{
      const prefix = v.id+"/crew/";
      while (occupied.has(prefix+index)) index++;
      return prefix+index++;
    });
    for (const rider of old) remove(rider);
    v.freight = freight;
    passengers.forEach((card,i)=>{
      const u = world.sim.add({ id:ids[i], card, carrierId:v.id, pos:[...v.pos], team:v.team, heading:v.heading });
      world.reinforcements.track(u);
    });
  }
  function relocate(u: Unit, p: Deployed) {
    if (!world.sim.units.includes(u) || !u.hp || p.id !== u.id || p.team !== u.team || p.card.id !== u.card.id)
      throw new Error("移动的单位与原部署不匹配");
    check(p);
    stop(u);
    u.carrierId = undefined;
    u.velocity = [0, 0];
    u.pos = [...p.pos];
    u.heading = p.heading;
    if (u.flight) launchPlane(u,p.altitude);
    else if (u.air) u.air = hover(hf, u.pos, p.altitude);
    u.lock = undefined;
    u.support = [];
    houses.place(u, world.sim, p.building);
    for (const rider of world.transport.passengers(u)) rider.pos = [...u.pos];
  }
  function advance(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error("推进时间无效");
    if (world.sim.finished) return;
    credit += seconds / DT;
    while (credit + 1e-8 >= 1 && !world.sim.finished) {
      houses.step(world.sim);
      world.transport.step();
      if (++ticks % 2 === 0) world.logistics.step();
      world.reinforcements.step();
      if (ticks % 20 === 0) world.reinforcements.collect(remove);
      credit--;
    }
  }
  // Fast-forward waits for worker routes created *during* the requested
  // interval. Wall-clock frames keep using the nonblocking tick path.
  async function advanceAsync(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new Error("推进时间无效");
    const active = world;
    while (seconds > 1e-10) {
      if (plans.size) await plans.settled();
      if (active !== world || world.sim.finished) return;
      const dt = Math.min(seconds, DT);
      advance(dt);
      seconds -= dt;
    }
    if (plans.size) await plans.settled();
  }
  function checkpoint() {
    if (plans.size) throw new Error("请等待寻路完成再保存局面");
    // Clone as ONE graph. Aim crews, passengers, in-flight fire sources,
    // queued building routes and economy tracking share object identities.
    const saved = structuredClone({ ticks, credit, sim: world.sim.state(), houses: houses.state(world.sim),
      transport: world.transport.state(), logistics: world.logistics.state(), economy: world.reinforcements.state() });
    return {
      time: saved.sim.time,
      restore() {
        if (world.sim.finished) throw new Error("当前推演已关闭");
        plans.clear();
        running = false;
        const s = structuredClone(saved);
        world = spawn();
        ticks = s.ticks;
        credit = s.credit;
        world.sim.restore(s.sim);
        houses.restore(world.sim, s.houses);
        world.transport.restore(s.transport);
        world.logistics.restore(s.logistics);
        world.reinforcements.restore(s.economy);
      },
    };
  }
  return {
    airStrike(u:Unit,point:Point,task:StrikeRequest,append=false) {
      if (world.sim.finished || !world.sim.units.includes(u) || !u.flight || !u.hp) return false;
      const valid=([x,y]:Point)=>Number.isFinite(x+y) && (!grid || (x>=0 && y>=0 && x<grid.w*grid.px && y<grid.h*grid.px));
      if(!valid(point) || task.end && !valid(task.end) || task.count!==undefined && (!Number.isSafeInteger(task.count) || task.count<1)) return false;
      const strike=planStrike(u,plans.origin(u,append),point,task);
      if(!strike) return false;
      if(!append) plans.cancel(u);
      command(u,{kind:"move",path:[plans.origin(u,append),strike.end],strike},append);
      return true;
    },
    fireMission(u: Unit, point: Point, mission: FireMission, append = false) {
      if (world.sim.finished || !world.sim.units.includes(u) || !u.hp || u.carrierId) return false;
      const onMap = ([x,y]: Point) => !grid || (x>=0 && y>=0 && x<grid.w*grid.px && y<grid.h*grid.px);
      if (!onMap(point) || (mission.end && !onMap(mission.end))) return false;
      const plan = planMission(u,plans.origin(u,append),point,mission,hf);
      if (!plan) { report("没有可用的炮弹，或炮击区域超出射程"); return false; }
      const { approach, site } = plan;
      return approach ? plans.issue(u,approach,"move",append,{ approach:site }) :
        plans.issue(u,point,"move",append,{ force:site });
    },
    houses, plans, stop, add, remove, canOutfit, outfit, canRefit, refit, relocate, advance, advanceAsync, checkpoint, canUnload, unloadAt,
    get sim() { return world.sim; },
    get field() { return world.sim.units.filter(u => u.hp && !u.carrierId); },
    get logistics() { return world.logistics; },
    get transport() { return world.transport; },
    get reinforcements() { return world.reinforcements; },
    get running() { return running; },
    play() { if (!world.sim.finished) running = true; },
    pause() { running = false; },
    tick(seconds: number) { if (running) advance(seconds); },
    reset() { plans.clear(); running = false; credit = ticks = 0; world = spawn(); },
    close() { running = false; plans.clear(); world.sim.finished = true; },
  };
}

function validatePayload(u: Unit, t: Transport) {
  const cap = u.card.freightCapacity ?? 0;
  const { used } = t.space(u);
  if (!Number.isFinite(u.freight) || u.freight < 0 || u.freight > cap ||
      used > (u.card.seats ?? 0) || (cap && used * SEAT_WEIGHT + u.freight > cap))
    throw new Error("初始部署超过载具容量");
}
export type Session = ReturnType<typeof createSession>;
