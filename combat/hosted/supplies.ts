// 每个席位独立确认订单。只信任本局校验过的战斗卡，配载、寻路和分批出发沿用单机推演。
import { configuredCard } from "../catalog.ts";
import { checkCargo } from "../transport.ts";
import type { createSandbox } from "../sandbox.ts";
import type { CardSpec, Order, Point, Receipt, Side } from "../room-contract.ts";

type Request = Extract<Order, { request: string }>;

export function createSupplies(world: ReturnType<typeof createSandbox>, destinations: WeakMap<Point[], Point>) {
  const { session, cards } = world;
  const { pending } = session.reinforcements;
  const recent = () => ({ receipts: [] as Receipt[], requests: new Map<string, Promise<boolean>>() });
  const accounts = { A: recent(), B: recent() };
  let reserved = 0;
  let started = false;

  function resolve({ unitId, mods }: CardSpec) {
    const base = cards.get(unitId);
    const card = base && configuredCard(base, mods);
    if (!card) throw Error("单位或改装选项不可用");
    return card;
  }

  async function apply(side: Side, cmd: Request) {
    if (cmd.kind === "refit") {
      const unit = session.field.find(u => u.team === side && u.id === cmd.ids[0]);
      if (!unit) throw Error("请选择己方单位");
      if (started || !session.canRefit(unit)) throw Error("对战开始后只能改装增援队列中的单位");
      session.refit(unit, resolve({ unitId: unit.card.id, mods: cmd.mods }));
      return;
    }
    const count = cmd.purchases.reduce((n, p) => n + 1 + (p.passengers?.length ?? 0), 0);
    let used = reserved;
    for (const u of session.sim.units) if (u.hp) used++;
    for (const p of pending.values()) used += 1 + (p.passengers?.length ?? 0);
    if (count + used > 96) throw Error("本局最多 96 个单位，含载员和待发增援");
    const orders = cmd.purchases.map(p => {
      const card = resolve(p), passengers = p.passengers?.map(resolve) ?? [], freight = p.freight ?? 0;
      checkCargo(card, passengers, freight);
      return { card, passengers, freight };
    });
    // 两方可能同时规划路径。先预留整批名额，失败全部释放，不生成半批订单。
    reserved += count;
    try {
      const tickets = await world.reinforceBatchAt(side, cmd.point, orders);
      for (const { id, rally } of tickets) {
        const path = pending.get(id)?.path;
        if (path && rally) destinations.set(path, rally);
      }
    } finally { reserved -= count; }
  }

  function order(side: Side, cmd: Request) {
    const { receipts, requests } = accounts[side], { request } = cmd;
    const previous = requests.get(request);
    if (previous) return previous;
    const result = apply(side, cmd).then(() => finish({ request, ok: true }), error =>
      finish({ request, ok: false, reason: error instanceof Error ? error.message.slice(0, 160) : "指令未执行" }));
    // 重发和未结束的异步寻路共用同一结果。只回传最近的确认，较旧的编号另作有界去重。
    requests.set(request, result);
    if (requests.size > 4096) requests.delete(requests.keys().next().value!);
    return result;

    function finish(receipt: Receipt) {
      receipts.push(receipt);
      if (receipts.length > 8) receipts.shift();
      return receipt.ok;
    }
  }

  function status(side: Side) {
    let incoming = 0;
    for (const p of pending.values()) if (p.team === side) incoming++;
    return { started, incoming, receipts: accounts[side].receipts.map(r => ({ ...r })) };
  }
  return { order, status, start() { started = true; } };
}
