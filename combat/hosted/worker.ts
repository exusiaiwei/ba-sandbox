import { DT } from "../engine/engagement.ts";
import { prepareHost } from "./model.ts";
import type { Input, Output } from "./contract.ts";

let game: Awaited<ReturnType<typeof prepareHost>> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let previous = 0, carry = 0;
let published = 0, dirty = false;
const interval = 1000 * DT;
const send = (data: Output) => self.postMessage(data);

function fail(error: unknown) {
  clearTimeout(timer);
  game?.close();
  game = undefined;
  send({ op: "error", message: error instanceof Error ? error.message : "战斗托管已停止", fatal: true });
}

function publish() {
  if (!game) return;
  published = performance.now();
  dirty = false;
  send({ op: "frame", a: game.frame("A"), b: game.frame("B") });
}

// 引擎按 20 Hz 前进。后台限速或长时间挂起后不补算整段空档。
function advance(now: number) {
  if (!game || game.paused) return;
  carry += Math.min(4 * interval, Math.max(0, now - previous));
  previous = now;
  while (carry >= interval) {
    game.step();
    carry -= interval;
  }
}

function schedule() {
  clearTimeout(timer);
  if (!game) return;
  // 暂停中下单也回显，同一帧内的连续操作合并发送。静止时保留每秒一次心跳。
  const due = game.paused ? published + (dirty ? interval * 2 : 1000) : previous + interval * 2;
  timer = setTimeout(() => {
    try {
      // 定时器取整后可能早到。发送间隔只参考上一帧时刻，绝不扣除积分余量，
      // 否则 99 ms 走一步，下一次等待缩短到 51 ms，会把中继推过 12 Hz 限额。
      const now = performance.now();
      if (now >= due) {
        advance(now);
        publish();
      }
      schedule();
    } catch (error) { fail(error); }
  }, Math.max(1, Math.ceil(due - performance.now())));
}

// 追击触发的异步重新寻路也可能失败，不能让双方停在一张无提示的旧画面。
self.onunhandledrejection = () => fail(new Error("对战寻路异常，请重新开始"));

self.onmessage = async ({ data }: MessageEvent<Input>) => {
  try {
    if (data.op === "init") {
      game = await prepareHost(data.opening, data.cards);
      publish();
      schedule();
    } else if (game && data.op === "pause") {
      const now = performance.now();
      advance(now);
      previous = now;
      game.pause(data.paused);
      publish();
      schedule();
    } else if (game && data.op === "order") {
      const accepted = await game.order(data.side, data.order, data.building);
      const hasReceipt = data.order.kind === "refit" || data.order.kind === "reinforce";
      if (!accepted && !hasReceipt && data.side === "A") send({ op: "error", message: "指令未执行，请检查目标和落点" });
      if ((accepted || hasReceipt) && game.paused && !dirty) {
        dirty = true;
        schedule();
      }
    }
  } catch (error) { fail(error); }
};
