// 托管端持有完整推演。输入只认席位和命令，输出按双方视角分别重建，不复制整个 Unit 或事件。
import type { BuildingHit } from "../../src/buildings.ts";
import { HeightField } from "../../src/heightfield.ts";
import { makeGrid, snapPoint, type NavGrid } from "../../src/navigation.ts";
import { decodeGraphs, GraphNavigator } from "../../src/game-navigation.ts";
import { packCrit } from "../../src/unit-status.ts";
import { createUnitCatalog } from "../../src/units.ts";
import { verifyCombat } from "../binding.ts";
import { createSandbox } from "../sandbox.ts";
import { observed, canCommand, spotted } from "../perspective.ts";
import { DT, distance, type Card, type Event, type Unit } from "../engine/engagement.ts";
import { formation } from "../engine/drill-orders.ts";
import { assault, canEngage } from "../commands.ts";
import type { ActionFrame, Frame, OrderFrame, Point, Side, UnitFrame } from "../room-contract.ts";
import { entryCosts } from "../spawns.ts";
import { createSupplies } from "./supplies.ts";
import { inside, normalizeOrder, type Opening } from "./contract.ts";

type Route = Parameters<typeof createSandbox>[0]["route"];

// 命中与击毁只给看得见受击者的一方。若射手未暴露，连射线起点也不发送。
function effect(e: Event, visible: Map<string, Unit>, side: Side): ActionFrame | undefined {
  const shooter = visible.get(e.who);
  const target = e.to ? visible.get(e.to) : undefined;
  if (e.kind === "fire" && shooter) {
    return target ? { kind: "fire", team: shooter.team, from: [...e.point], point: [...target.pos] }
      : { kind: "fire", team: shooter.team, point: [...e.point] };
  }
  const from = shooter ? { from: [...shooter.pos] as Point } : {};
  if (e.kind === "hit" && target) return { kind: "hit", team: target.team, point: [...target.pos], ...from };
  if (e.kind === "kill" && e.loss && (e.loss.team === side || e.loss.spotted))
    return { kind: "kill", team: e.loss.team, point: [...e.loss.pos], ...from };
}

type ModelInput = Pick<Opening, "marks" | "houses"> & {
  costs?: Parameters<typeof createSandbox>[0]["costs"];
  hf: HeightField; cards: Map<number, Card>; grid: NavGrid; route: Route;
};

export function createHostModel({ hf, cards, grid, route, costs, marks, houses }: ModelInput) {
  const world = createSandbox({
    hf, cards, grid, map: hf.data.info.slug, spawns: hf.data.info.spawns, route, costs, marks: () => marks,
    garrisonAt: p => houses.get(p.join(",")) ?? null,
  });
  const s = world.session;
  if (world.skipped.length) throw Error("有 " + world.skipped.length + " 个单位无法部署，请检查改装、楼容量或落点");
  if (!s.field.some(u => u.team === "A") || !s.field.some(u => u.team === "B"))
    throw Error("蓝方和红方都需要至少一个可部署单位");
  const pending: Record<Side, ActionFrame[]> = { A: [], B: [] };
  const lookup = (side: Side) => new Map(observed(s, side).units.map(u => [u.id, u]));
  // 与驻楼指令一样按路径对象绑定。寻路、追击、冲楼都可能产生新终点，
  // 只有玩家主动选择的移动或攻击移动才会回传坐标。取消/切换后旧路径可回收。
  const destinations = new WeakMap<Point[], Point>();
  const supplies = createSupplies(world, destinations);
  function currentOrder(u: Unit, visible: Map<string, Unit>): OrderFrame | undefined {
    if (!u.order) return;
    const queued = u.queue?.length ? { queued: u.queue.length } : {};
    const point = destinations.get(u.order.path);
    if (point) return { kind: u.order.kind === "attack" ? "attackMove" : "move", point: [...point], ...queued };
    const id = u.order.focus;
    return { kind: "attack", ...(id && visible.has(id) ? { target: id } : {}), ...queued };
  }
  function frame(side: Side): Frame {
    const units: UnitFrame[] = [];
    const visible = lookup(side);
    for (const u of visible.values()) {
      const house = s.houses.current(u);
      const item: UnitFrame = { id: u.id, team: u.team, unitId: u.card.id, pos: [...u.pos], heading: u.heading,
        hp: u.hp, maxHp: u.card.hp, ...(u.card.mods ? { mods: { ...u.card.mods } } : {}),
        ...(u.air ? { altitude: u.air.height } : {}), ...(house ? { roof: house.standH } : {}) };
      if (u.team === side) {
        if (u.card.seats) item.cargo = s.transport.passengers(u).length;
        if (u.card.freightCapacity) item.freight = u.freight;
        const levels = u.parts?.levels;
        item.crit = !u.squad && levels ? packCrit(levels.火控, levels.装填, levels.观瞄, levels.机动) : 0;
        item.stressPct = Math.min(100, Math.round(100 * u.pressure / (u.card.maxStress || 1)));
        const order = currentOrder(u, visible);
        if (order) item.order = order;
      }
      units.push(item);
    }
    return { tick: Math.round(s.sim.time / DT), time: s.sim.time, paused: !s.running, units,
      events: pending[side].splice(0), ...supplies.status(side) };
  }
  // 不可达时避免每个模拟步都重跑整张图的寻路。成功改道或收到新命令均会
  // 换掉当前 order 对象，只有失败后继续执行同一条追击才需等待半秒重试。
  const retryAt = new WeakMap<NonNullable<Unit["order"]>, number>();
  // 使用真实点亮状态追踪指定目标。失去视野后只沿原有路径前往上次已知位置。
  function pursue() {
    const field = s.field;
    for (const u of field) {
      if (!u.order?.focus || u.routing || u.flight || (retryAt.get(u.order) ?? 0) > s.sim.time) continue;
      const v = field.find(o => o.id === u.order!.focus);
      if (!v?.seen) continue;
      const b = s.houses.current(v);
      const enter = b && assault(u, v, b, hf);
      if (!enter && (u.lock || (!u.order.stationary && distance(u.order.path.at(-1)!, v.pos) <= 10) ||
          canEngage(u, v, s.houses.terrain))) continue;
      retryAt.set(u.order, s.sim.time + .5);
      if (enter) void s.plans.redirect(u, s.houses.target(b), true);
      else void s.plans.redirect(u, [...v.pos], false);
    }
  }
  function step() {
    if (!s.running) return;
    s.tick(DT);
    pursue();
    if (!s.sim.events.length) return;
    for (const side of ["A", "B"] as const) {
      const visible = lookup(side), events = pending[side];
      for (const e of s.sim.events) {
        const action = effect(e, visible, side);
        if (action) events.push(action);
      }
      if (events.length > 64) events.splice(0, events.length - 64);
    }
    // 事件只在发生的那一步裁决，之后即使视野变化也不回补。
    s.sim.events.length = 0;
  }
  async function order(side: Side, raw: unknown, building?: BuildingHit) {
    if (s.sim.finished || (side !== "A" && side !== "B")) return false;
    const cmd = normalizeOrder(raw, hf.W, hf.H);
    if (!cmd) return false;
    if (cmd.kind === "reinforce" || cmd.kind === "refit") return supplies.order(side, cmd);
    const mine = new Map(s.field.filter(u => canCommand(side, u)).map(u => [u.id, u]));
    const units: Unit[] = [];
    for (const id of cmd.ids) {
      const u = mine.get(id);
      if (!u || ("append" in cmd && cmd.append && (u.queue?.length ?? 0) >= 32)) return false;
      units.push(u);
    }
    if (cmd.kind === "unload") {
      if (!units.every(s.canUnload)) return false;
      if (building && cmd.point) houses.set([building.x, building.y].join(","), building);
      const results = await Promise.all(units.map(async u => {
        const accepted = await s.unloadAt(u, cmd.point ? building ?? cmd.point : "here");
        if (accepted && u.order?.onArrival === "unloadAll")
          destinations.set(u.order.path, cmd.point ?? [...u.pos]);
        return accepted;
      }));
      return results.every(Boolean);
    }
    if (cmd.kind === "stop") {
      units.forEach(s.stop);
      return true;
    }
    const append = !!cmd.append;
    if (cmd.kind === "attack") {
      const enemy = s.field.find(u => u.id === cmd.target && u.team !== side);
      if (!enemy || !spotted(s, enemy)) return false;
      const outcomes = await Promise.all(units.map(u => world.interact(u, enemy, append)));
      return outcomes.every(r => !!r);
    }
    const slots = formation(units.map(u => s.plans.origin(u, append)), cmd.point!);
    const mode = cmd.kind === "attackMove" ? "attack" : "move";
    const results = await Promise.all(units.map(async (u, i) => {
      const point = inside(slots[i], hf.W, hf.H);
      const result = await s.plans.issue(u, point, mode, append);
      if (result) destinations.set(result.path, point);
      return result;
    }));
    return results.every(Boolean);
  }
  return {
    order, step, frame, close: s.close,
    pause(on: boolean) {
      if (on) s.pause();
      else { supplies.start(); s.play(); }
    },
    get paused() { return !s.running; },
  };
}

/** 在独立工作线程内复用沙盘的 BNG2 图、局部寻路和真实高度差，无需再启一个 DOM 导航客户端。 */
export async function prepareHost(input: Opening, cardBytes: ArrayBuffer) {
  const { data, profile, catalog, marks, houses } = input;
  const cards = await verifyCombat(profile, createUnitCatalog(catalog), cardBytes);
  const hf = new HeightField(data, profile.rules);
  hf.setRubble([...input.rubble], "host");
  hf.setSmokes([...input.smokes]);
  const grid = makeGrid(data.info.landcover, data.landcover, data.building, data.roadPatches,
    input.rubble.length ? (x, y) => hf.building(x, y) : undefined);
  if (!data.navigation) throw Error("当前地图缺少导航数据，请重新打开地图");
  const raw = data.navigation.stream().pipeThrough(new DecompressionStream("gzip"));
  const graphs = decodeGraphs(await new Response(raw).arrayBuffer(), data.info.slug, grid);
  const nav = new GraphNavigator(grid, graphs);
  const route: Route = async (unit, from, point, fast) => {
    const dest = snapPoint(point, grid, 18);
    if (!dest) return null;
    const height = hf.ground(...from);
    const result = nav.route(from, dest, fast ? "fast" : "move", unit.card.speed,
      undefined, height - hf.ground(...dest), height);
    return result && { path: result.path, fallback: result.source === "fallback" };
  };
  return createHostModel({ hf, cards, grid, route, marks, houses,
    costs: async (from, to) => entryCosts(graphs.main, from, to) });
}
