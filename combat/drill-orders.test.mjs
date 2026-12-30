import assert from "node:assert/strict";
import { test } from "node:test";
import { cards } from "./fixtures.mjs";
import { configuredCard } from "./catalog.ts";
import { executeDrillOrder, purchaseSpec } from "./drill-orders.ts";
import { createSandbox } from "./sandbox.ts";

const hf = {
  W: 5000, H: 600, inside: (x, y) => x >= 0 && x <= 5000 && y >= 0 && y <= 600,
  ground: () => 0, cover: () => 0,
  lineOfSight: () => ({ physicalVisible: true, visible: true, shootableWhenSpotted: true, requiredOptics: 0 }),
};
const house = { idx: 13, x: 150, y: 50, dist: 0, cap: 8, canEnterNow: true, eye: 10, standH: 15,
  footprints: [{ wx: 150, wz: 50, hx: 8, hz: 8, c: 1, s: 0 }] };
const garrisonAt = ([x,y]) => x === house.x && y === house.y ? house : null;
const mark = (id, unitId, x = 50, color = "own") => ({ map: "demo", type:"unit", id, unitId, color, pts:[[x,50]] });
const path = async (_, a, b) => ({ path:[a,b] });
function scene(marks, route = path) {
  const grid = { px: 1, w: 5000, h: 600, cells: new Uint8Array(3000000) };
  const spawns = [{unit:"ground",team:0,p:[30,50]}, {unit:"ground",team:1,p:[4800,50]}];
  const w = { ...createSandbox({ map:"demo", hf, grid, spawns, cards, route, marks:()=>marks, garrisonAt }), hf, garrisonAt };
  const send = (order, control = "A", signal) => executeDrillOrder(w, order, control, signal);
  return { send, s: w.session };
}

test("授权来自席位，旁观、混选、失效单位和越界目标不会改动沙盘", async () => {
  const {send,s} = scene([mark("a",22), mark("b",235,300,"enemy")]);
  const [a,b] = s.field;
  const move = {kind:"move",ids:["a"],point:[100,50]};
  for (const control of ["B","watch",null,"other"]) await assert.rejects(send({...move,team:"B"},control));
  for (const cmd of [null, {}, {...move,ids:["a","a"]}, {...move,ids:["a","b"]}, {...move,ids:["other"]},
    {...move,point:[-1,2]}, {...move,point:[NaN,3]}, {...move,end:[12,650]}, {...move,append:1},
    {...move,building:{idx:13}}, {...move,kind:"unknown"}, {...move,kind:"load",target:"b"},
    {...move,kind:"attack",target:"a"}, {...move,kind:"weapon",weaponId:9999,enabled:false}])
    await assert.rejects(send(cmd));
  assert.equal(a.order,undefined);
  assert.equal(b.order,undefined);
  await send({...move,ids:["b"]},"B");
  assert.deepEqual(b.order.path.at(-1),move.point);
  await send({kind:"stop",ids:["b"]},"all");
  assert.equal(b.order,undefined);
  s.close();
  await assert.rejects(send(move));
});

test("编队、倒车、Shift 追加、集火、强攻建筑与停令复用单机寻路", async () => {
  const {send,s} = scene([mark("a",22),mark("v",22,80),mark("b",235,300,"enemy")]);
  const [a,v] = s.field;
  await send({kind:"fast",ids:["a","v"],point:[100,50],end:[220,50]});
  assert.deepEqual(a.order.path.at(-1),[100,50]);
  assert.deepEqual(v.order.path.at(-1),[220,50]);
  assert.equal(a.order.facing,0);
  await send({kind:"reverse",ids:["a"],point:[80,50],append:true});
  await send({kind:"attackMove",ids:["a"],point:[300,50],append:true});
  assert.deepEqual(a.queue.map(o=>o.kind),["reverse","attack"]);
  await send({kind:"returnFire",ids:["a"],enabled:true});
  assert.equal(a.returnFire,true);
  await send({kind:"attack",ids:["a"],target:"b"});
  assert.equal(a.returnFire,false);
  assert.equal(a.order.focus,"b");
  await send({kind:"fire",ids:["a"],point:[150,50],height:999,building:true});
  assert.equal(a.order.force.building.idx,house.idx);
  assert.equal(a.order.force.height,house.eye);
  await send({kind:"stop",ids:["a","v"]});
  assert.ok(!a.order && !v.order && !a.queue?.length);
  await send({kind:"retreat",ids:["a"]});
  assert.equal(a.order.onArrival,"withdraw");
  assert.deepEqual(a.order.path.at(-1),[30,50]);
});

test("武器开关、打烟、疾跑和激光照射只对匹配的单位生效", async () => {
  const {send,s} = scene([mark("a",22),mark("v",57),mark("spot",51),mark("b",235,300,"enemy")]);
  const [a,v,spot] = s.field;
  const weaponId = a.card.guns[0].weaponId;
  await send({kind:"weapon",ids:["a"],weaponId,enabled:false});
  assert.deepEqual(a.disabled,[weaponId]);
  await send({kind:"weaponsOff",ids:["a","v"],enabled:true});
  assert.ok(a.weaponsOff && v.weaponsOff);
  await send({kind:"ability",ids:["a","v"],ability:"sprint"});
  assert.ok(v.sprintEnd > 0 && !a.sprintEnd);
  await send({kind:"laser",ids:["spot"],target:"b"});
  assert.deepEqual(spot.designation,{id:"b"});
  await send({kind:"clearLaser",ids:["spot"]});
  assert.equal(spot.designation,undefined);
  await send({kind:"ability",ids:["a","v"],ability:"smoke"});
  assert.equal(s.houses.smoke.length,2);
  await assert.rejects(send({kind:"ability",ids:["a"],ability:"smoke"}));
  await assert.rejects(send({kind:"ability",ids:["v"],ability:"afterburner"}));
});

test("开局配载、原地下车、载具接人和点楼卸车都用本人控制的在场单位", async () => {
  const {send,s} = scene([mark("v",235)]);
  const [v] = s.field;
  const mods = {211:552,495:1784};
  await send({kind:"refit",ids:["v"],mods});
  assert.deepEqual(v.card.mods,mods);
  const purchase = purchaseSpec({card:v.card,passengers:[cards.get(122)]});
  assert.deepEqual(purchase,{unitId:235,mods,passengers:[{unitId:122}]});
  await assert.rejects(send({kind:"outfit",ids:["v"],...purchase,passengers:[{unitId:22}]}));
  await send({kind:"outfit",ids:["v"],...purchase});
  const [rider] = s.transport.passengers(v);
  await assert.rejects(send({kind:"stop",ids:[rider.id]}));
  await send({kind:"unload",ids:["v"]});
  assert.equal(rider.carrierId,undefined);
  await send({kind:"load",ids:["v"],target:rider.id});
  assert.equal(rider.carrierId,v.id);
  await send({kind:"unload",ids:["v"],point:[150,50],building:true});
  assert.equal(v.order.unloadBuilding.idx,house.idx);
  await s.advanceAsync(40);
  assert.equal(s.houses.current(rider).idx,house.idx);
  await assert.rejects(send({kind:"refit",ids:["v"],mods:{}}));
});

test("增援只接受本队入口、有效改装及本地价目，撤销和失败均不留半批订单", async () => {
  const {send,s} = scene([]);
  const card = configuredCard(cards.get(235),{211:552,495:1784});
  const spec = purchaseSpec({card, passengers:[cards.get(122)]});
  const cmd = {kind:"reinforce",team:"A",point:[250,50],purchases:[spec]};
  await assert.rejects(send(cmd, "B"));
  await assert.rejects(send(cmd, "watch"));
  await assert.rejects(send({...cmd, purchases:[spec,{unitId:235,mods:{1999:123}}]}));
  await assert.rejects(send({...cmd, purchases:[spec,{...spec,freight:10000}]}));
  const cancel = new AbortController();
  const arriving = send(cmd,"A",cancel.signal);
  cancel.abort();
  await assert.rejects(arriving);
  assert.equal(s.reinforcements.pending.size,0);
  await send({...cmd,purchases:[{...spec,card:{hp:99999},entry:"B-1",cost:0}]});
  const [ticket] = s.reinforcements.pending.values();
  assert.equal(ticket.entry,"A-1");
  assert.equal(ticket.card.hp,card.hp);
  assert.equal(ticket.cost,card.cost+cards.get(122).cost);
  assert.deepEqual(ticket.passengers.map(c=>c.id),[122]);
});

test("炮击与空袭保留弹种、方向和挂载，拒绝无效的航线和任务", async () => {
  const {send,s} = scene([mark("gun",162),mark("plane",307)]);
  const [gun,plane] = s.field;
  const mission = {kind:"fireMission",ids:["gun"],point:[1455,50],task:{ammo:"smoke",duration:"short",mode:"line",end:[1500,50]}};
  await send(mission);
  assert.equal(gun.order.force.mission.mode,"line");
  assert.deepEqual(gun.order.force.mission.end,[1500,50]);
  await assert.rejects(send({...mission,task:{...mission.task,ammo:"other"}}));
  const strike = {kind:"airStrike",ids:["plane"],point:[2300,50],task:{mode:"strafe",end:[3300,50]}};
  await send(strike);
  assert.equal(plane.order.strike.mode,"strafe");
  assert.equal(plane.order.strike.length,400);
  await assert.rejects(send({...strike,task:{mode:"bomb",end:[6000,30]}}));
  await assert.rejects(send({kind:"freeAir",enabled:true}));
  plane.flight.fuel=.3;
  await send({kind:"freeAir",enabled:true},"all");
  assert.equal(plane.flight.fuel,1);
});

test("异步寻路中停令会使旧路径失效，失败路径向调用者报错", async () => {
  let reply;
  const {send,s} = scene([mark("v",22)],()=>new Promise(resolve=>{reply=resolve;}));
  const [v] = s.field;
  const move = {kind:"move",ids:["v"],point:[200,50]};
  const late = send(move);
  await send({kind:"stop",ids:["v"]});
  reply({path:[v.pos,[200,50]]});
  await late;
  assert.equal(v.order,undefined);
  const fail = send(move);
  reply(null);
  await assert.rejects(fail,/无法到达/);
});

test("同一快捷键的雷达、加力与疾跑按面板实际能力独立执行，升降与诱饵保留原状态", async () => {
  const {send,s} = scene([mark("radar",221),mark("jet",310),mark("heli",7),mark("inf",57)]);
  const [radar,jet,heli,inf] = s.field;
  const ids = s.field.map(u => u.id);
  const use = ability => send({kind:"ability",ids,ability});
  await use("radarOff");
  assert.ok(radar.radarPending && !radar.radar && !jet.flight.boost && !inf.sprintEnd);
  await assert.rejects(use("radarOff"));
  await use("afterburner");
  assert.equal(jet.flight.boost,true);
  await use("altUp");
  assert.equal(heli.air.mode,"high");
  const count = heli.cm.count;
  await use("flares");
  assert.equal(heli.cm.count,count-1);
  assert.equal(s.houses.smoke.length,0);
  await assert.rejects(send({kind:"reverse",ids:["inf"],point:[100,50]}));
  await assert.rejects(send({kind:"fire",ids:["jet"],point:[100,50]}));
});

test("己方入口购买补给、卸货、再从野战仓库装回，选边不会转移敌方库存", async () => {
  const {send,s} = scene([mark("truck",52,30),mark("other",52,30,"enemy")]);
  const [truck,other] = s.field;
  await send({kind:"refill",ids:["truck"]});
  const kg = truck.card.freightCapacity;
  assert.equal(truck.freight,kg);
  await assert.rejects(send({kind:"unload",ids:["truck"],building:true}));
  assert.equal(truck.freight,kg);
  await send({kind:"unload",ids:["truck"]});
  assert.equal(truck.freight,0);
  await assert.rejects(send({kind:"load",ids:["other"],point:[30,50]},"B"));
  assert.equal(other.freight,0);
  await send({kind:"load",ids:["truck"],point:[30,50]});
  assert.equal(truck.freight,kg);
  assert.equal(s.logistics.depots.size,0);
});
