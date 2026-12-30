import test from "node:test";
import assert from "node:assert/strict";
import { supplyOrders } from "./room-supply.ts";

const refill = {kind: "reinforce", point: [100, 200], purchases: [{unitId: 57}]};
const refit = {kind: "refit", ids: ["u2"], mods: {4:10}};

test("相同 tick 的增援与改装按请求匹配，重复帧不会错认下一次下单", async () => {
  const commands = [];
  const orders = supplyOrders({ issue(cmd) { commands.push(cmd); return {ok: true, tick: 0}; } }, new AbortController().signal);
  const a = orders.submit(refill), b = orders.submit(refit);
  const [first, second] = commands.map(c => c.request);
  assert.notEqual(first, second);
  const receipts = [{request: second, ok:false, reason:"已经开局"}];
  orders.accept(receipts);
  await assert.rejects(b, /已经开局/);
  orders.accept([...receipts, { request: first, ok:true }]);
  await a;
  const c = orders.submit(refill);
  orders.accept([{request:first, ok:true}, {request:commands[2].request, ok:false}]);
  await assert.rejects(c, /指令未执行/);
  assert.equal(commands.length, 3);
});

test("离席终止所有等待，发送失败立即反馈，超时不自动重发", async t => {
  t.mock.timers.enable({ apis:["setTimeout"] });
  const ctl = new AbortController();
  let count = 0;
  const orders = supplyOrders({ issue() {
    return ++count === 1 ? {ok:false, reason:"连接中断"} : {ok:true, tick:1};
  } },ctl.signal);
  await assert.rejects(orders.submit(refill), /连接中断/);
  const pending = orders.submit(refill);
  t.mock.timers.tick(15000);
  await assert.rejects(pending, /没收到确认/);
  const a = orders.submit(refill), b = orders.submit(refit);
  ctl.abort();
  for (const p of [a,b,orders.submit(refill)]) await assert.rejects(p, {name:"AbortError"});
  assert.equal(count,4);
});
