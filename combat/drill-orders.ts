import type { OrderIconKey } from "../src/game-icons.ts";
import type { Point } from "../src/route.ts";
import { configuredCard } from "./catalog.ts";
import { ability, fireGate, type FireMission } from "./commands.ts";
import { acceptsAbility } from "./controls.ts";
import { formation } from "./engine/drill-orders.ts";
import { arm, bearing, command, distance, fireControl, type Card, type Team, type Unit } from "./engine/engagement.ts";
import { boost } from "./flight.ts";
import type { Sandbox } from "./live.ts";
import type { Purchase } from "./reinforcements.ts";
import type { StrikeRequest } from "./strike.ts";
import { checkCargo } from "./transport.ts";

export type Control = "all" | Team | "watch";
export function canControl(control: Control, unit: Pick<Unit, "team">) {
  return control === "all" || control === unit.team;
}
export type Issue = (order: DrillOrder, signal?: AbortSignal) => Promise<void>;
type CardSpec = { unitId: number; mods?: Card["mods"] };
type PurchaseSpec = CardSpec & { passengers?: CardSpec[]; freight?: number };
type Selection = { ids: string[]; append?: boolean };
type GroundOrder = { kind: "move" | "attackMove" | "fast" | "reverse" | "fire"; point: Point; building?: boolean; end?: Point };
export type DrillOrder =
  | { kind: "freeAir"; enabled: boolean }
  | { kind: "reinforce"; team: Team; point: Point; purchases: PurchaseSpec[] }
  | (Selection & (
    | { kind: "stop" | "refill" | "retreat" | "clearLaser" }
    | { kind: "returnFire" | "weaponsOff"; enabled: boolean }
    | { kind: "weapon"; weaponId: number; enabled: boolean }
    | { kind: "ability"; ability: OrderIconKey }
    | { kind: "refit"; mods: NonNullable<Card["mods"]> }
    | ({ kind: "outfit" } & PurchaseSpec)
    | { kind: "attack"; target: string }
    | { kind: "unload"; point?: Point; building?: boolean }
    | { kind: "laser" | "load"; point?: Point; target?: string }
    | { kind: "airStrike"; point: Point; task: StrikeRequest }
    | { kind: "fireMission"; point: Point; task: FireMission }
    | GroundOrder
  ));

const cardSpec = (card: Card): CardSpec => ({ unitId: card.id, ...(card.mods && { mods: { ...card.mods } }) });
export function purchaseSpec({ card, passengers, freight }: Purchase): PurchaseSpec {
  return { ...cardSpec(card), ...(passengers && { passengers: passengers.map(cardSpec) }),
    ...(freight !== undefined && { freight }) };
}

// Every caller sends the same data. The owner resolves units, cards, terrain and
// permissions from the active session before changing any part of the world.
function check(ok: unknown, reason = "推演指令无效"): asserts ok {
  if (!ok) throw new Error(reason);
}

function resolveCard(world: Sandbox, spec: CardSpec) {
  check(spec && Number.isSafeInteger(spec.unitId), "未知单位");
  const { unitId, mods } = spec;
  if (mods !== undefined) {
    check(mods && typeof mods === "object" && !Array.isArray(mods) &&
      Object.entries(mods).every(([k,v]) => /^(0|[1-9]\d*)$/.test(k) && Number.isSafeInteger(v) && v >= 0),
      "改装配置无效");
  }
  const base = world.cards.get(unitId);
  const card = base && configuredCard(base, mods);
  check(card, "找不到单位或改装配置");
  return card;
}

export const MAX_BATCH = 96;
function purchases(world: Sandbox, specs: PurchaseSpec[]): Purchase[] {
  check(Array.isArray(specs) && specs.length > 0 && specs.length <= MAX_BATCH, "增援批次无效");
  let count = specs.length;
  return Array.from(specs, spec => {
    const card = resolveCard(world, spec);
    const { passengers = [], freight = 0 } = spec;
    check(Array.isArray(passengers) && (count += passengers.length) <= MAX_BATCH, "请分批增援，每批最多 " + MAX_BATCH + " 个单位，含载员");
    const crew = Array.from(passengers, rider => resolveCard(world, rider));
    checkCargo(card, crew, freight);
    return { card, passengers: crew, freight };
  });
}

function mapPoint(world: Sandbox, point?: Point): Point {
  check(Array.isArray(point) && point.length === 2 && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    world.hf.inside(point[0], point[1]), "请在地图内选择落点");
  return [point[0], point[1]];
}

function buildingAt(world: Sandbox, point: Point, picked?: boolean) {
  check(picked === undefined || typeof picked === "boolean");
  if (!picked) return;
  const building = world.garrisonAt(point);
  check(building, "这座建筑已不可用");
  return building;
}

function mission(world: Sandbox, task: FireMission): FireMission {
  check(task && ["he","guided","smoke"].includes(task.ammo) && ["short","normal","long"].includes(task.duration));
  const { ammo, duration, ammoId, mode, radius } = task;
  check(ammoId === undefined || Number.isSafeInteger(ammoId));
  if (mode === "line" || mode === "creeping") {
    check(radius === undefined);
    return { ammo, duration, ammoId, mode, end: mapPoint(world, task.end) };
  }
  check((mode === undefined || mode === "point") && task.end === undefined);
  check(radius === undefined || (Number.isFinite(radius) && radius >= 0 && radius <= Math.hypot(world.hf.W, world.hf.H)));
  return { ammo, duration, ammoId, mode, radius };
}

function strike(world: Sandbox, task: StrikeRequest): StrikeRequest {
  check(task && ["bomb","precision","strafe"].includes(task.mode));
  const { mode, ammo, count, end } = task;
  check(ammo === undefined || Number.isSafeInteger(ammo));
  check(count === undefined || (Number.isSafeInteger(count) && count > 0));
  return { mode, ammo, count, end: end === undefined ? undefined : mapPoint(world, end) };
}

function useAbility(world: Sandbox, units: Unit[], icon: OrderIconKey) {
  const users = units.filter(u => acceptsAbility(u, icon));
  const { sim, houses } = world.session;
  const boostOn = !users.every(u => u.flight?.boost);
  const radarOn = !users.every(u => u.radar);
  const results = users.map(u => {
    if (icon === "afterburner") return boost(u, boostOn);
    if (icon === "radar" || icon === "radarOff") return world.radar(u, radarOn);
    const key = icon === "altUp" || icon === "altDown" ? "KeyV" : icon === "sprint" ? "KeyZ" : "KeyX";
    return ability(u, key, sim.time, houses);
  });
  check(results.some(Boolean), "能力暂不可用");
}

async function groundOrder(world: Sandbox, units: Unit[], cmd: GroundOrder, append: boolean, notify: (message:string)=>void) {
  const { houses, plans } = world.session;
  const point = mapPoint(world, cmd.point);
  const building = buildingAt(world, point, cmd.building);
  const end = cmd.end === undefined ? undefined : mapPoint(world, cmd.end);
  const facing = end ? bearing(point, end) - (units.length > 1 ? Math.PI / 2 : 0) : undefined;
  const slots = formation(units.map(u => plans.origin(u, append)), point, end);
  const movingIn = building && units.some(u => u.squad);
  const jobs: ReturnType<typeof plans.issue>[] = [];
  let stopped = false;
  let reason = "";
  units.forEach((u, i) => {
    if (cmd.kind === "fire") {
      if (u.flight) { reason = "固定翼请使用空袭指令"; return; }
      const site = { point: [...point] as Point, height: world.hf.ground(...point) + (building?.eye || 1), building };
      const gate = !append && fireGate(houses.terrain, u, site);
      if (gate) { reason = gate; return; }
      jobs.push(plans.issue(u, point, "move", append, { force: site }));
      return;
    }
    if (building && u.squad) {
      if (!building.canEnterNow) { reason = "这座建筑不能驻守"; return; }
      if (houses.current(u)?.idx === building.idx && !append) {
        plans.cancel(u);
        command(u);
        stopped = true;
        return;
      }
      jobs.push(plans.issue(u, houses.target(building), cmd.kind === "fast" ? "fast" : "move", append));
      return;
    }
    if (movingIn) return;
    if (cmd.kind === "reverse" && (u.squad || u.air)) { reason = "只有地面载具可以倒车"; return; }
    const move = cmd.kind === "attackMove" ? "attack" : cmd.kind;
    jobs.push(plans.issue(u, slots[i], move, append, { facing }));
  });
  check(stopped || jobs.length, reason);
  const results = await Promise.all(jobs);
  check(!results.includes(null), "有单位无法到达，请换一个落点");
  if (results.some(r => r?.fallback)) notify("部分路径使用地表寻路");
}

async function load(world: Sandbox, units: Unit[], target: Unit | undefined, point: Point, append: boolean, notify: (message:string)=>void) {
  const { transport, logistics } = world.session;
  const team = units[0].team;
  if (target) {
    check(target.team === team, "请选择友军单位");
    const riders = target.squad ? [target] : units.filter(u => u.squad);
    const carrier = target.squad ? units.find(u => u.card.seats) : target;
    if (carrier && riders.length) {
      const results = await Promise.all(riders.map(rider => transport.board(rider, carrier, append)));
      check(results.every(Boolean), "有单位无法登车，请检查路线和座位");
      return;
    }
  }
  const depot = [...logistics.depots.values()].find(d => d.team === team && distance(d.pos, point) < d.radius);
  const kg = depot ? units.reduce((n,u) => n + logistics.load(u, depot.id), 0) : 0;
  check(kg > 0, "选择友军步兵或载具，装货需在补给区停稳");
  notify("已装载 " + Math.floor(kg) + " kg 补给");
}

export async function executeDrillOrder(world: Sandbox, order: unknown, control: Control,
    signal?: AbortSignal, notify: (message:string)=>void = () => {}): Promise<void> {
  signal?.throwIfAborted();
  const s = world.session;
  check(!s.sim.finished, "推演已结束");
  check(control === "all" || control === "A" || control === "B", "旁观时不能下达指令");
  const cmd = order as DrillOrder;
  check(cmd && typeof cmd === "object" && !Array.isArray(cmd));
  if (cmd.kind === "freeAir") {
    check(control === "all" && typeof cmd.enabled === "boolean", "不能更改推演规则");
    s.sim.freeAir = cmd.enabled;
    if (s.sim.freeAir) for (const u of s.field) if (u.flight) {
      u.flight.fuel = 1;
      u.ammo = u.card.guns.map(g => g.quantity);
    }
    return;
  }
  if (cmd.kind === "reinforce") {
    check((cmd.team === "A" || cmd.team === "B") && (control === "all" || control === cmd.team), "不能替对方增援");
    await world.reinforceBatchAt(cmd.team, mapPoint(world, cmd.point), purchases(world, cmd.purchases), signal);
    return;
  }

  const field = new Map(s.field.map(u => [u.id, u]));
  const unit = (id: string) => {
    const u = field.get(id);
    check(u, "单位已不在场上");
    return u;
  };
  check(Array.isArray(cmd.ids) && cmd.ids.length && cmd.ids.length <= field.size &&
    new Set(cmd.ids).size === cmd.ids.length, "请选择有效单位");
  const units = Array.from(cmd.ids, unit);
  const first = units[0];
  check(units.every(u => u.team === first.team && canControl(control, u)), "不能操作对方单位");
  const { append = false } = cmd;
  check(typeof append === "boolean");
  if (append) check(units.every(u => (u.queue?.length ?? 0) < 128), "排队指令已满，请等待部分指令执行");

  switch (cmd.kind) {
    case "stop":
      for (const u of units) {
        s.stop(u);
        if (u.designation) world.designate(u, null);
      }
      return;
    case "clearLaser":
      for (const u of units) world.designate(u, null);
      return;
    case "retreat": {
      const results = await Promise.all(units.map(u => s.reinforcements.retreat(u, undefined, append)));
      const failed = results.filter(ok => !ok).length;
      check(!failed, failed + " 个单位无法返回基地，请检查己方入口和路线");
      return;
    }
    case "refill": {
      const kg = units.reduce((n,u) => n + s.reinforcements.refill(u), 0);
      check(kg > 0, "请在己方入口停稳，检查剩余载重和点数");
      notify("已装载 " + Math.floor(kg) + " kg 补给");
      return;
    }
    case "returnFire":
    case "weaponsOff":
      check(typeof cmd.enabled === "boolean");
      for (const u of units) {
        if (cmd.kind === "returnFire") u.returnFire = cmd.enabled;
        else fireControl(u, cmd.enabled);
      }
      return;
    case "weapon":
      check(typeof cmd.enabled === "boolean" && Number.isSafeInteger(cmd.weaponId) &&
        units.every(u => u.card.guns.some(g => g.weaponId === cmd.weaponId)), "找不到这门武器");
      for (const u of units) arm(u, cmd.weaponId, cmd.enabled);
      return;
    case "ability":
      return useAbility(world, units, cmd.ability);
    case "refit":
      check(units.length === 1 && cmd.mods !== undefined, "请选择一个单位改装");
      return s.refit(first, resolveCard(world, { unitId: first.card.id, mods: cmd.mods }));
    case "outfit": {
      check(units.length === 1 && cmd.unitId === first.card.id, "请选择当前载具配载");
      const [order] = purchases(world, [cmd]);
      return s.outfit(first, order.passengers ?? [], order.freight);
    }
    case "unload": {
      check(cmd.point !== undefined || cmd.building === undefined, "请指定卸载位置");
      const point = cmd.point === undefined ? undefined : mapPoint(world, cmd.point);
      const dest = point ? buildingAt(world, point, cmd.building) ?? point : "here";
      const results = await Promise.all(units.map(u => s.unloadAt(u, dest, append)));
      check(results.some(Boolean), point ? "无法在此处卸载" : "没有可卸载的乘员或物资");
      return;
    }
    case "laser":
    case "load": {
      const target = cmd.target === undefined ? undefined : unit(cmd.target);
      const point = target?.pos ?? mapPoint(world, cmd.point);
      if (cmd.kind === "load") return load(world, units, target, point, append, notify);
      const results = units.map(u => world.designate(u, target ?? point));
      check(results.some(Boolean), "无法照射，请检查目标、距离与视线");
      return;
    }
    case "airStrike": {
      const point = mapPoint(world, cmd.point);
      const task = strike(world, cmd.task);
      const results = units.map(u => world.airStrike(u, point, task, append));
      check(results.some(Boolean), "请检查挂载、弹药和地图落点");
      return;
    }
    case "fireMission": {
      const point = mapPoint(world, cmd.point);
      const task = mission(world, cmd.task);
      const results = await Promise.all(units.filter(u => u.card.guns.some(g => g.artillery?.ammo === task.ammo))
        .map(u => world.fireMission(u, point, task, append)));
      check(results.some(Boolean), "炮击任务无法执行，请检查射程、弹种与弹药");
      return;
    }
    case "attack": {
      const target = unit(cmd.target);
      check(target.team !== first.team, "请选择敌方目标");
      const results = await Promise.all(units.map(u => world.interact(u, target, append)));
      check(!results.some(r => r === null || r === false), "有单位无法到达，请换一个落点");
      return;
    }
    case "move":
    case "fast":
    case "attackMove":
    case "reverse":
    case "fire":
      return groundOrder(world, units, cmd, append, notify);
    default:
      throw new Error("未知推演指令");
  }
}
