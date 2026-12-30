import { normalizeOrder, requestId, validMods } from "./hosted/contract.ts";
import type { Frame, Order, Point, Side, UnitFrame } from "./room-contract.ts";

export interface Observation extends Frame {
  match: string;
  map: string;
  size: Point;
  side: Side;
  units: (UnitFrame & { name: string })[];
}

type Result = { ok: true; tick: number } | { ok: false; reason: string };
export interface CombatSeat {
  observe(): Observation | undefined;
  subscribe(fn: (observation: Observation) => void): () => void;
  issue(order: Order): Result;
}

const side = (t: unknown) => t === "A" || t === "B";
const coord = (n: unknown) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e6;
const point = (p: unknown): p is Point => Array.isArray(p) && p.length === 2 && coord(p[0]) && coord(p[1]);

// 线路上传来的对象来自另一个浏览器。重建有限字段，避免意外转发内部对象、路径或引用。
function decode(frame: unknown, seat: Side): Frame | undefined {
  const f = frame as Frame;
  if (!f || !Number.isSafeInteger(f.tick) || f.tick < 0 || !Number.isFinite(f.time) || f.time < 0 ||
    typeof f.paused !== "boolean" || !Array.isArray(f.units) || f.units.length > 96 ||
    !Array.isArray(f.events) || f.events.length > 64) return;
  const ids = new Set<string>(), enemies = new Set<string>();
  const units: UnitFrame[] = [];
  for (const u of f.units) {
    if (!u || typeof u.id !== "string" || !u.id || u.id.length > 128 || ids.has(u.id) ||
      !side(u.team) || !Number.isSafeInteger(u.unitId) || !point(u.pos) ||
      !Number.isFinite(u.heading) || !Number.isFinite(u.hp) || !Number.isFinite(u.maxHp) ||
      u.hp < 0 || u.maxHp <= 0 || (u.altitude !== undefined && !Number.isFinite(u.altitude)) ||
      (u.roof !== undefined && !Number.isFinite(u.roof))) return;
    if (u.mods !== undefined && !validMods(u.mods)) return;
    ids.add(u.id);
    const item: UnitFrame = { id: u.id, team: u.team, unitId: u.unitId, pos: [...u.pos], heading: u.heading, hp: u.hp,
      maxHp: u.maxHp, mods: u.mods && { ...u.mods }, altitude: u.altitude, roof: u.roof };
    units.push(item);
    if (u.team !== seat) {
      if (u.hp > 0) enemies.add(u.id);
      continue;
    }
    const { stressPct, crit, order, cargo, freight } = u;
    if (cargo !== undefined) {
      if (!Number.isInteger(cargo) || cargo < 0 || cargo > 96) return;
      item.cargo = cargo;
    }
    if (freight !== undefined) {
      if (!Number.isFinite(freight) || freight < 0) return;
      item.freight = freight;
    }
    if (stressPct !== undefined) {
      if (!Number.isFinite(stressPct) || stressPct < 0 || stressPct > 100) return;
      item.stressPct = stressPct;
    }
    if (crit !== undefined) {
      if (!Number.isInteger(crit) || crit < 0 || crit > 255 || [0, 2, 4, 6].some(i => ((crit >> i) & 3) === 3)) return;
      item.crit = crit;
    }
    if (order !== undefined) {
      if (!order || !["move", "attackMove", "attack"].includes(order.kind)) return;
      item.order = { kind: order.kind };
      if (order.queued !== undefined) {
        if (!Number.isInteger(order.queued) || order.queued < 0 || order.queued > 32) return;
        item.order.queued = order.queued;
      }
      if (order.kind === "attack") {
        if (typeof order.target === "string") item.order.target = order.target;
      } else if (order.point !== undefined) {
        if (!point(order.point)) return;
        item.order.point = [...order.point];
      }
    }
  }
  for (const { order } of units) {
    if (order?.target !== undefined && !enemies.has(order.target)) delete order.target;
  }
  const events: Frame["events"] = [];
  for (const e of f.events) {
    if (!e || !side(e.team) || !["fire", "hit", "kill"].includes(e.kind) || !point(e.point) ||
      (e.from !== undefined && !point(e.from))) return;
    events.push({ team: e.team, kind: e.kind, point: [...e.point], from: e.from && [...e.from] });
  }
  const result: Frame = { tick: f.tick, time: f.time, paused: f.paused, units, events };
  if (f.started !== undefined) {
    if (typeof f.started !== "boolean") return;
    result.started = f.started;
  }
  if (f.incoming !== undefined) {
    if (!Number.isInteger(f.incoming) || f.incoming < 0 || f.incoming > 96) return;
    result.incoming = f.incoming;
  }
  if (f.receipts !== undefined) {
    if (!Array.isArray(f.receipts) || f.receipts.length > 8) return;
    result.receipts = [];
    for (const r of f.receipts) {
      if (!r || !requestId(r.request) || typeof r.ok !== "boolean" ||
          (r.reason !== undefined && (typeof r.reason !== "string" || r.reason.length > 160))) return;
      result.receipts.push({ request: r.request, ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) });
    }
  }
  return result;
}

/** 人、脚本、远程控制器共用的单方席位。关闭后持有旧引用也无法对下一局发令。 */
export function createSeat(meta: Pick<Observation, "match" | "map" | "side" | "size">,
  name: (u: UnitFrame) => string, send: (order: Order) => void) {
  let latest: Observation | undefined, closed = false;
  const listeners = new Set<(obs: Observation) => void>();
  const player: CombatSeat = {
    observe: () => latest && structuredClone(latest),
    subscribe(fn) {
      if (closed) return () => {};
      if (latest) fn(structuredClone(latest));
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    issue(order) {
      if (closed || !latest) return { ok: false, reason: "席位尚未连接" };
      const { units } = latest;
      // 席位按本方观察值识别单位。托管端还会独立核对权属、目标视野、容量和配置。
      const msg = normalizeOrder(order, ...meta.size, id => typeof id === "string");
      if (!msg) return { ok: false, reason: order?.kind === "reinforce"
        ? "请检查增援队列和落点，含乘员最多 96 个单位" : "请检查所选单位和指令" };
      if (msg.kind !== "reinforce" && msg.ids.some(id => !units.some(u => u.id === id && u.hp > 0 && u.team === meta.side)))
        return { ok: false, reason: "请选择己方单位" };
      if (msg.kind === "attack" && !units.some(u => u.id === msg.target && u.team !== meta.side && u.hp > 0))
        return { ok: false, reason: "目标已丢失" };
      if (msg.kind === "refit" && (latest.started || !latest.paused || latest.time > 0))
        return { ok: false, reason: "已部署单位只能在开局前改装" };
      try { send(msg); }
      catch (e) { return { ok: false, reason: (e as Error).message }; }
      return { ok: true, tick: latest.tick };
    },
  };
  return {
    player,
    accept(value: unknown) {
      if (closed) return;
      const frame = decode(value, meta.side);
      if (!frame || (latest && frame.tick < latest.tick)) return;
      latest = { ...meta, ...frame, units: frame.units.map(u => ({ ...u, name: name(u) })) };
      for (const listener of listeners) {
        try { listener(structuredClone(latest)); }
        catch (e) { console.error("战斗观察回调异常", e); }
      }
      return frame;
    },
    close() { closed = true; listeners.clear(); latest = undefined; },
  };
}
