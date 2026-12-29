import test from "node:test";
import assert from "node:assert/strict";
import { createSeat } from "./room-player.ts";

const unit = (id, team) => ({ id, team, unitId: 5, hp: 10, maxHp: 10, pos: [15, 20], heading: 0 });
const frame = { tick: 40, time: 2, paused: true,
  units: [unit("x","A"), { ...unit("y","B"), order: { path: [[20,90]] } }], events: [] };

function setup() {
  const commands = [];
  const seat = createSeat({ match: "1", side: "A", size: [100, 100], map: "sample" },
    u => "name " + u.unitId, o => commands.push(o));
  return { ...seat, commands };
}

test("席位只发布观察值，订阅者与客户端不能修改下一个读者的状态", () => {
  const { player, accept } = setup();
  const calls = [];
  const cancel = player.subscribe(o => { calls.push(o.tick); o.units[0].pos[0] = 9; });
  assert.equal(player.observe(), undefined);
  accept(frame);
  cancel();
  const snapshot = player.observe();
  assert.equal(snapshot.units[0].pos[0], 15);
  assert.equal(snapshot.units[1].order, undefined);
  snapshot.units[1].team = "A";
  assert.equal(player.observe().units[1].team, "B");
  assert.equal(accept({ ...frame, tick: 39 }), undefined);
  assert.equal(accept({ ...frame, tick: 42, events: [{ kind: "fire", point: [NaN, 20] }] }), undefined);
  assert.equal(accept({ ...frame, tick: 42, units: [unit("x","A"), unit("x","B")] }), undefined);
  accept({ ...frame, tick: 41, units: [unit("x","A")] });
  assert.deepEqual(calls, [40]);
  assert.equal(player.observe().tick, 41);
  assert.equal(player.issue({kind:"attack",ids:["x"],target:"y"}).ok, false);
});

test("人机指令边界拒绝越权、越界和过期句柄，过滤额外字段", () => {
  const { player, accept, commands, close } = setup();
  accept(frame);
  const a = { kind:"attack", ids:["x"], target:"y" };
  for (const bad of [null, {}, {...a,kind:"reset"}, {...a,ids:["x","y"]}, {...a,ids:["x","x"]}, {...a,ids:Array(1)}, {...a,append:"yes"},
      {kind:"move",ids:["x"],point:Array(2)},
      {...a,target:"ghost"}, {...a,target:"x"}, {kind:"move",ids:["x"],point:[101,10]},
      {kind:"attackMove",ids:["x"],point:[NaN,10]}]) assert.equal(player.issue(bad).ok, false);
  assert.equal(commands.length,0);
  assert.deepEqual(player.issue({ ...a, side:"B", force:true }), {ok:true,tick:40});
  assert.deepEqual(commands,[{...a,append:false}]);
  close();
  assert.equal(player.observe(), undefined);
  assert.equal(player.issue(a).ok, false);
  assert.equal(accept(frame), undefined);
});

test("同一暂停帧可刷新指令；双方复用席位时忽略敌军状态和多余字段", () => {
  const { player, accept } = setup();
  const status = { stressPct: 32, crit: 0b01010010 };
  const attack = { kind: "attack", target: "y", queued: 1, point: [42, 18], path: [[4, 8]] };
  const mine = { ...unit("x","A"), ...status, order: attack };
  const theirs = { ...unit("y","B"), ...status, order: { kind: "move", point: [82, 17] } };
  accept({ ...frame, units: [mine, theirs] });
  const [a, b] = player.observe().units;
  assert.deepEqual(a.order, { kind: "attack", target: "y", queued: 1 });
  assert.equal(a.stressPct, status.stressPct);
  assert.equal(a.crit, status.crit);
  assert.ok(!("order" in b || "crit" in b || "stressPct" in b));
  accept({ ...frame, units: [mine] });
  assert.deepEqual(player.observe().units[0].order, { kind: "attack", queued: 1 });
  const move = { kind: "attackMove", point: [55, 60], target: "y" };
  accept({ ...frame, units: [{ ...mine, order: move }] });
  move.point[0] = 0;
  assert.deepEqual(player.observe().units[0].order, { kind: "attackMove", point: [55, 60] });
  for (const bad of [{ stressPct: -1 }, { stressPct: 101 }, { crit: 3 }, { crit: 256 },
      { order: { kind: "attack", queued: 33 } }, { order: { kind: "move", point: [NaN, 0] } }])
    assert.equal(accept({ ...frame, units: [{ ...mine, ...bad }] }), undefined);
});
