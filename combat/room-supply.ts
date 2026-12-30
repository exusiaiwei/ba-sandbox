import type { SupplyRequest, Receipt } from "./room-contract.ts";
import type { CombatSeat } from "./room-player.ts";

// issue 只确认指令已发出。收到己方的裁决后才能清空增援队列或确认改装。
// 网络中断时不自动重发，避免同一批单位被购买两次。
export function supplyOrders(player: Pick<CombatSeat, "issue">, signal: AbortSignal) {
  const pending = new Map<string, (error?: Error) => void>();
  signal.addEventListener("abort", () => {
    for (const finish of pending.values()) finish(new DOMException("已退出对战", "AbortError"));
  }, { once: true });

  function submit(order: SupplyRequest) {
    return new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const request = crypto.randomUUID();
      const finish = (error?: Error) => {
        if (!pending.delete(request)) return;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(Error("还没收到确认，请先查看己方状态再重试")), 15000);
      pending.set(request, finish);
      const result = player.issue({ ...order, request });
      if (!result.ok) finish(Error(result.reason));
    });
  }
  function accept(receipts?: readonly Receipt[]) {
    if (!pending.size || !receipts) return;
    for (const { request, ok, reason } of receipts)
      pending.get(request)?.(ok ? undefined : Error(reason || "指令未执行"));
  }
  return { submit, accept };
}
