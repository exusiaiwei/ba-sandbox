import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { spend } from "./engine/drill-squad.ts";
import { ability } from "./commands.ts";
import { createSession } from "./session.ts";
import { createSandbox } from "./sandbox.ts";

const flat = {
  ground: () => 0, cover: () => 0,
  lineOfSight: () => ({ physicalVisible: true, visible: true, shootableWhenSpotted: true, requiredOptics: 0 }),
};
const grid = { px: 1, w: 400, h: 200, cells: new Uint8Array(80000) };
const place = (id, type, x = 50, team = "A") => ({ id, card: cards.get(type), pos: [x, 50], team, heading: Math.PI / 2 });
const create = (list, options = {}) => createSession(flat, list, undefined, { grid, ...options });
const approx = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} ≠ ${y}`);
const entries = [{ id: "west", team: "A", pos: [50, 50], delay: 2, heading: Math.PI / 2 }];
const depot = (points = 1000) => ({ id: "s", pos: [50, 50], team: "A", points, radius: 75 });
const route = async (_, a, b) => ({ path: [a, b] });

test("同车两队，乘坐时不交火、不受地面火区二次伤害，下车恢复独立状态", async () => {
  const s = create([place("v", 235), place("a", 122), place("b", 122), place("c", 122), place("enemy", 57, 110, "B")]);
  const [v, a, b, c, enemy] = s.sim.units;
  for (const u of [v, c, enemy]) u.weaponsOff = true;
  await assert.rejects(s.transport.board(enemy, v));
  await s.transport.board(a, v);
  await s.transport.board(b, v);
  assert.deepEqual(s.transport.space(v), { used: 8, seats: 0, freight: 0 });
  await assert.rejects(s.transport.board(c, v), /空间/);
  assert.equal(ability(a, "KeyZ", 0, s.houses), false);
  assert.equal(s.field.length, 3);
  assert.equal(s.transport.passengers(v).length, 2);
  s.sim.infantry.fires.push({ start: 0, elapsed: 0, point: [50, 50], height: 0, gun: a.card.guns[1], source: enemy });
  s.advance(.6);
  assert.equal(a.hp, a.card.hp);
  assert.equal(a.pressure, 0);
  assert.equal(a.seen, false);
  s.sim.infantry.fires.length = 0;
  await s.plans.issue(v, [90, 50], "move", false);
  s.advance(8);
  assert.ok(v.pos[0] > 60);
  assert.deepEqual(a.pos, v.pos);
  assert.equal(a.shots + b.shots, 0);
  assert.equal(s.transport.unload(v, a).length, 1);
  assert.equal(b.carrierId, v.id);
  s.advance(5);
  assert.ok(a.shots > 0);
  assert.equal(b.shots, 0);
});

test("出楼、走向载具、取消、登车和到点卸客共用同一条命令链", async () => {
  const b = { idx: 1, x: 50, y: 50, cap: 8, canEnterNow: true, eye: 10, standH: 15,
    footprints: [{ wx: 50, wz: 50, hx: 8, hz: 8, c: 1, s: 0 }] };
  const s = create([{ ...place("a", 57), building: b }, place("v", 22, 80)]);
  const [u,v] = s.sim.units;
  await s.transport.board(u,v);
  s.advance(2);
  assert.ok(s.houses.current(u));
  s.stop(u);
  s.advance(4);
  assert.equal(u.carrierId, undefined);
  await s.transport.board(u,v);
  s.advance(3);
  assert.equal(s.houses.current(u), undefined);
  assert.equal(u.carrierId, undefined);
  s.advance(4);
  assert.equal(u.carrierId, v.id);
  await s.plans.issue(v, [130, 50], "fast", false, { onArrival: "unload" });
  s.advance(12);
  assert.equal(u.carrierId, undefined);
  assert.ok(Math.abs(u.pos[0] - 130) < 10);
});

test("载具毁伤只结算一次，乘员伤亡和压力随复位可复现", async () => {
  const s = create([place("v", 235), place("u", 122), place("e", 22, 120, "B")]);
  async function run() {
    const [v,u,e] = s.sim.units;
    e.weaponsOff = true;
    await s.transport.board(u,v);
    v.hp = 1;
    s.sim.receive(e, v, 3, 0, v.pos, "test");
    s.advance(.05);
    assert.equal(u.carrierId, undefined);
    const hp = u.hp;
    assert.equal(u.pressure, u.card.maxStress);
    s.advance(.5);
    assert.equal(u.hp, hp);
    return [hp, u.squad.people.length, s.sim.events.filter(e => e.to === u.id).length];
  }
  const first = await run();
  assert.equal(first[2], 1);
  s.reset();
  assert.deepEqual(await run(), first);
});

test("BMO-T 随车补给按 MRO-Z 实际弹价和耗时补到射手，不能修车", async () => {
  const s = create([place("v",235), place("u",122), place("tank",22)]);
  const [v,u,tank] = s.sim.units;
  tank.hp -= 3;
  tank.supply = 0;
  await s.transport.board(u,v);
  assert.ok(spend(u, 1, u.squad.people.filter(m => m.stock[1])));
  s.advance(9.95);
  assert.equal(u.ammo[1],7);
  s.advance(.05);
  assert.equal(u.ammo[1],8);
  assert.equal(u.squad.people.reduce((n,m)=>n+m.stock[1],0),8);
  approx(v.supply,225);
  assert.equal(tank.hp, tank.card.hp - 3);
  assert.equal(tank.supply,0);
});

test("运输载重与步兵共用，卸完才修车修部件，装回剩余货物守恒", async () => {
  const s = create([{ ...place("truck",52), freight:2000 }, place("u",57), place("v",22)]);
  const [truck,u,v] = s.sim.units;
  assert.equal(truck.card.guns.length,0);
  assert.equal(s.transport.space(truck).seats,0);
  v.hp -= 3.5;
  v.parts.levels.机动 = 2;
  s.advance(2);
  approx(v.hp,10.5);
  const d = s.logistics.deliver(truck);
  assert.equal(d.points,2000);
  assert.equal(truck.freight,0);
  assert.equal(s.logistics.deliver(truck), undefined);
  s.advance(10);
  approx(v.hp,14);
  assert.equal(v.parts.levels.机动,0);
  approx(d.points,1750);
  await s.transport.board(u,truck);
  approx(s.logistics.load(truck,d.id),1250);
  approx(d.points,500);
  s.transport.unload(truck);
  approx(s.logistics.load(truck,d.id),500);
  assert.equal(s.logistics.depots.size,0);
  approx(truck.freight,1750);
});

test("治疗恢复成员但不会凭空补弹，移动、压力和敌我限制生效，余量不可透支", async () => {
  const s = create([place("a",57), place("b",57,55,"B")], { depots: [depot(3)] });
  const [u,v] = s.sim.units;
  u.weaponsOff = v.weaponsOff = true;
  s.sim.receive(v,u,5,0,u.pos,"test");
  u.pressure = u.card.maxStress;
  v.hp -= 5;
  const d = s.logistics.depots.get("s");
  s.advance(.5);
  approx(d.points,3);
  u.pressure = 0;
  await s.plans.issue(u,[70,50],"move",false);
  s.advance(1);
  approx(d.points,3);
  s.stop(u);
  d.ammo = false;
  const before = [...u.ammo];
  s.advance(5);
  assert.equal(u.squad.people.length,6);
  assert.deepEqual(u.ammo,before);
  approx(d.points,.5);
  assert.equal(v.hp,25);
  d.ammo = true;
  s.advance(2);
  assert.equal(s.logistics.depots.size,0);
  for (const [i,n] of u.ammo.entries()) approx(n,u.squad.people.reduce((sum,m)=>sum+m.stock[i],0));
});

test("清场不停表，暂停不计时，空图也可增援，撤单退分和满载增援整体扣费", () => {
  const s = create([place("blue",57), place("red",60,200,"B")], {
    entries, economy: { A: { initial: 160, perMinute: 60, limits: {235:1,122:2} } },
  });
  const r = s.reinforcements;
  s.sim.units[0].hp = 0;
  s.play();
  s.tick(2);
  assert.equal(s.sim.finished,false);
  assert.equal(s.sim.time,2);
  s.pause();
  s.tick(20);
  assert.equal(s.sim.time,2);
  const req = { entry:"west", card:cards.get(235), passengers:[cards.get(122), cards.get(122)] };
  assert.throws(()=>r.request({ ...req, passengers:[...req.passengers, cards.get(122)] }));
  approx(r.status("A").funds,162);
  const id = r.request(req);
  approx(r.status("A").funds,2);
  assert.equal(r.available("A",122),0);
  assert.throws(()=>r.request(req));
  assert.ok(r.cancel(id));
  assert.equal(r.cancel(id),false);
  approx(r.status("A").funds,162);
  const dispatched = r.request(req);
  s.advance(1.95);
  assert.equal(s.sim.units.length,2);
  s.advance(.05);
  const arrival = s.sim.units.find(u=>u.id===dispatched);
  assert.deepEqual(arrival.pos,[50,50]);
  assert.equal(s.transport.passengers(arrival).length,2);
  approx(r.status("A").funds,4);
  s.reset();
  assert.equal(s.sim.units.length,2);
  approx(s.reinforcements.status("A").funds,160);
});

test("从空图购买补给、到点卸货、回入口再装货，撤出与阵亡分别进入冷却", async () => {
  const s = create([], { entries, economy:{A:{initial:300, perMinute:0, limits:{52:1,57:1}}} });
  const r = s.reinforcements;
  const id = r.request({entry:"west",card:cards.get(52),freight:2000,rally:[120,50],drop:"deliver"});
  approx(r.status("A").funds,240);
  s.advance(2);
  const truck = s.sim.units.find(u=>u.id===id);
  assert.equal(r.available("A",52),0);
  assert.equal(s.logistics.depots.size,0);
  await s.advanceAsync(15);
  assert.equal(s.logistics.depots.size,1);
  assert.equal(r.refill(truck),0);
  await s.plans.issue(truck,[50,50],"fast",false);
  s.advance(20);
  approx(r.refill(truck),2000);
  approx(r.status("A").funds,220);
  assert.ok(r.withdraw(truck));
  assert.equal(r.withdraw(truck),false);
  assert.equal(r.available("A",52),0);
  const squad = s.add(place("u",57));
  squad.hp = 0;
  s.advance(40);
  assert.equal(r.available("A",52),1);
  assert.equal(r.available("A",57),0);
  s.advance(216);
  assert.equal(r.available("A",57),1);
});

test("动态沙盘复用地图出生点和既有补给标注，增删移动保留伤情、时钟和原稿", async () => {
  const m = { id:"unit", type:"unit", map:"test", color:"own", pts:[[55,50]], unitId:57 };
  const marks = [m, {...m,id:"s",type:"supply",r:50}];
  const w = createSandbox({ map:"test", hf:flat, grid, cards, route, marks:()=>marks, garrisonAt:()=>null,
    spawns:[{ unit:"ground",team:0,p:[30,50] },{ unit:"aircraft",team:1,p:[220,50] }] });
  const s = w.session;
  assert.equal(s.reinforcements.entries.size,2);
  assert.ok(s.reinforcements.entries.get("B-P1").plane);
  assert.equal(s.logistics.depots.get("s").radius,50);
  s.sim.units[0].hp = 23;
  s.advance(1);
  const hp = s.sim.units[0].hp;
  assert.ok(hp > 23);
  m.pts = [[85,50]];
  marks.push({...m,id:"new",unitId:22});
  w.sync();
  const [a,v] = s.sim.units;
  assert.equal(a.hp,hp);
  assert.equal(s.sim.time,1);
  assert.deepEqual(a.pos,[85,50]);
  approx(s.logistics.depots.get("s").points,999.5);
  await w.interact(a,v);
  assert.equal(w.marks().length,2);
  const snapshot = structuredClone(marks);
  await w.move(v,[120,50]);
  s.advance(6);
  w.sync();
  assert.deepEqual(marks,snapshot);
  assert.ok(v.pos[0]>100);
  marks.pop();
  w.sync();
  assert.equal(a.carrierId,undefined);
  assert.equal(s.field.length,1);
  assert.equal(s.sim.time,7);
});

test("同一存点可多次推演，随机流、乘员弹药、火力、半发补给和在途增援一并恢复", async () => {
  const s = create([place("v",235),place("a",122),place("opponent",22,260,"B")],
    { entries, economy:{ A:{initial:300, perMinute:60} } });
  const [v,u] = s.sim.units;
  await s.transport.board(u,v);
  spend(u,1,u.squad.people.filter(m=>m.stock[1]));
  s.advance(1);
  s.reinforcements.request({entry:"west",card:cards.get(57)});
  s.advance(.225);
  const c = s.checkpoint();
  const result = () => {
    s.advance(11);
    return structuredClone({time:s.sim.time,events:s.sim.events,units:s.sim.units,stock:s.reinforcements.status("A")});
  };
  const expected = result();
  assert.ok(expected.events.some(e=>e.kind==="fire"));
  c.restore();
  assert.ok(s.sim.units[0]!==v);
  assert.equal(s.transport.passengers(s.sim.units[0])[0],s.sim.units[1]);
  assert.equal(s.reinforcements.pending.size,1);
  assert.deepEqual(result(),expected);
  c.restore();
  s.transport.unload(s.sim.units[0]);
  s.advance(1);
  assert.equal(s.field.length,3);
  c.restore();
  assert.deepEqual(result(),expected);
});

test("排队进楼的路径与已在楼内的出楼读条跨存点保持对应", async () => {
  const b = { idx: 1, x: 50, y: 50, cap: 16, canEnterNow: true, eye: 10, standH: 15,
    footprints: [{ wx: 50, wz: 50, hx: 8, hz: 8, c: 1, s: 0 }] };
  const s = create([{ ...place("a",57), building:b },place("b",57,20)]);
  const [a,u] = s.sim.units;
  await s.plans.issue(a,[150,50],"move",false);
  await s.plans.issue(u,s.houses.target(b),"move",false);
  s.advance(1.5);
  const c = s.checkpoint();
  s.advance(7);
  c.restore();
  const [x,y] = s.sim.units;
  approx(s.houses.exitProgress(x),.5);
  assert.equal(s.houses.destination(y).idx,1);
  s.advance(7);
  assert.equal(s.houses.current(x),undefined);
  assert.equal(s.houses.current(y).idx,1);
});

test("双方争夺时补给归原主，守方离开后易手，强制射击命中库存会殉爆", async () => {
  const s = create([place("a",57),place("b",60,55,"B"),place("gun",22,260)],{depots:[depot()]});
  const [a,b,gun] = s.sim.units;
  for (const u of [a,b,gun]) u.weaponsOff = true;
  s.advance(.1);
  assert.equal(s.logistics.depots.get("s").team,"A");
  s.remove(a);
  s.advance(.1);
  assert.equal(s.logistics.depots.get("s").team,"B");
  const point = [50,50];
  gun.weaponsOff = false;
  await s.plans.issue(gun,point,"move",false,{force:{point,height:1}});
  s.advance(8);
  assert.equal(s.logistics.depots.size,0);
  assert.ok(s.sim.events.some(e=>e.to===b.id && e.ammo==="补给殉爆"));
});

test("停令丢弃迟到的登车路线，读档后不再执行旧集结指令", async () => {
  let reply;
  const s = create([place("v",22,110), place("a",57)], {
    route: (_,a,b)=>new Promise(resolve=>{reply=()=>resolve({path:[a,b]})}),
  });
  const [v,u] = s.sim.units;
  const saved = s.checkpoint();
  const order = s.transport.board(u,v);
  assert.throws(()=>s.checkpoint(),/寻路/);
  s.stop(u);
  reply();
  assert.equal(await order,false);
  assert.equal(u.order,undefined);
  const old = s.plans.issue(v,[90,50],"fast",false);
  saved.restore();
  reply();
  await old;
  s.advance(10);
  assert.deepEqual(s.sim.units[0].pos,[110,50]);
  assert.equal(s.sim.units[1].carrierId,undefined);
});

test("移动目标重新寻路，登车时重查剩余容量，失败者留在场上", async () => {
  const s = create([place("v",235,80),place("a",57),place("b",122,85)]);
  const [v,a,b] = s.sim.units;
  await s.transport.board(a,v);
  await s.plans.issue(v,[130,50],"fast",false);
  await s.advanceAsync(19);
  assert.equal(a.carrierId,v.id);
  s.reset();
  const [x,y,z] = s.sim.units;
  await s.transport.board(y,x);
  await s.transport.board(z,x);
  s.advance(10);
  assert.equal(y.carrierId,undefined);
  assert.equal(y.order,undefined);
  assert.equal(z.carrierId,x.id);
  assert.equal(b.carrierId,undefined);
});

test("补烟按单发支付，低余量换源后续接，冷却独立于弹数", () => {
  const s = create([place("a",57)],{depots:[depot(25)]});
  const u = s.sim.units[0], max = u.smokeLeft;
  assert.ok(ability(u,"KeyX",0,s.houses));
  s.advance(5);
  assert.equal(u.smokeLeft,max-1);
  assert.equal(s.logistics.depots.size,0);
  s.logistics.add(depot(25));
  s.advance(5);
  assert.equal(u.smokeLeft,max);
  assert.equal(s.logistics.depots.size,0);
  assert.equal(u.smokeReady,u.card.smoke.cooldown);
});

test("部署金额影响收入曲线，买不起整批时不产生扣费或队列", () => {
  const s = create([place("u",57)], {entries,economy:{A:{initial:30,perMinute:300,deckValue:200}}});
  const r = s.reinforcements;
  approx(r.status("A").perMinute,195);
  assert.throws(()=>r.request({entry:"west",card:cards.get(22),passengers:[cards.get(57)]}), /分数/);
  assert.equal(r.pending.size,0);
  approx(r.status("A").funds,30);
  s.advance(60);
  approx(r.status("A").funds,225);
  s.remove(s.sim.units[0]);
  approx(r.status("A").perMinute,300);
  s.advance(60);
  approx(r.status("A").funds,525);
});

test("载客增援行进到集结点卸人，空车从最近入口撤退，不会把步兵一起撤走", async () => {
  const s = create([], { entries, economy:{A:{initial:100,perMinute:0,limits:{22:1,57:1}}} });
  const r = s.reinforcements;
  const id = r.request({entry:"west",card:cards.get(22),passengers:[cards.get(57)],rally:[130,50],drop:"unload"});
  await s.advanceAsync(3);
  const v = s.field.find(u=>u.id===id);
  assert.equal(s.transport.passengers(v).length,1);
  assert.ok(v.pos[0]>50 && v.pos[0]<130);
  await s.advanceAsync(12);
  assert.equal(s.field.length,2);
  assert.deepEqual(v.pos,[130,50]);
  assert.ok(await r.retreat(v));
  assert.equal(r.available("A",22),0);
  await s.advanceAsync(30);
  assert.equal(s.sim.units.length,1);
  assert.equal(s.field[0].card.id,57);
  assert.ok(r.status("A").funds>5);
  assert.equal(r.available("A",57),0);
  s.advance(30);
  assert.equal(r.available("A",22),1);
});

test("空场连续推演，零散时间与整秒推进一致，多轮增援回收不挤占新队列", async () => {
  const s = create([],{entries,economy:{A:{initial:10000,perMinute:60}}});
  for (let i=0;i<20;i++) {
    const id = s.reinforcements.request({entry:"west",card:cards.get(52)});
    s.advance(2);
    assert.equal(s.field[0].id,id);
    assert.ok(s.reinforcements.withdraw(s.field[0]));
    for (let k=0;k<60;k++) s.advance(.1);
  }
  assert.equal(s.sim.time,160);
  assert.equal(s.sim.units.length,0);
  assert.equal(s.sim.finished,false);
  assert.equal(s.reinforcements.pending.size,0);
});

test("同样剩 1 HP，致命一击按整次伤害结算乘员，日志仍只记 1 HP", async () => {
  const s = create([place("v", 235), place("u", 122), place("e", 22, 120, "B")]);
  const [v,u,e] = s.sim.units;
  await s.transport.board(u,v);
  v.hp = 1;
  s.sim.receive(e, v, v.card.hp, 0, v.pos, "heavy");
  assert.equal(s.sim.events.at(-1).damage, 1);
  s.sim.events.length = 0;
  s.transport.step();
  assert.equal(u.hp, 0);
  assert.equal(u.squad.people.length, 0);
  assert.equal(s.sim.events.at(-1).who, e.id);
});

test("重复下车只补到载具压力比例的一半，不重复累加或冲掉已有压力", async () => {
  const s = create([place("v", 235), place("u", 122)]);
  const [v,u] = s.sim.units;
  v.pressure = .8 * v.card.maxStress;
  u.pressure = .2 * u.card.maxStress;
  for (const fraction of [.4,.4,.7]) {
    if (fraction === .7) u.pressure = .7 * u.card.maxStress;
    await s.transport.board(u,v);
    assert.deepEqual(s.transport.unload(v), [u]);
    approx(u.pressure, fraction * u.card.maxStress);
  }
});

test("有货撤出时先限制车价再退剩余货款，复购时间使用总退款", () => {
  const s = create([], { entries, economy: { A: { initial: 100, perMinute: 0 } } });
  const r = s.reinforcements, truck = cards.get(52);
  r.request({ entry: "west", card: truck, freight: 2000 });
  s.advance(2);
  assert.ok(r.withdraw(s.field[0]));
  approx(r.status("A").funds, 100 - .1 * truck.cost);
  approx(r.recovery[0].ready, 2 + Math.max(1, 30 + .5 * (.1 * truck.cost - 20) + truck.refundTime));
});

test("范围伤害与压力各算各的半径，超压只在严格小于阈值时改为顶甲", async () => {
  const { blastFactors } = await import("./infantry.ts");
  const { supplyExplosion } = await import("./logistics.ts");
  const a = supplyExplosion(1000), b = supplyExplosion(8000);
  assert.deepEqual(blastFactors(a, -1), { health: 1, stress: 1, top: true });
  assert.equal(blastFactors(a, 6).top, false);
  assert.equal(blastFactors(a, 60).health, 0);
  approx(blastFactors(a, 60).stress, 1/3);
  assert.equal(blastFactors(b, 90).stress, 0);
  approx(b.damage, 10 * 8 ** .33);
  approx(b.stress / a.stress, b.damage / a.damage);
  const fire = cards.get(122).guns.find(g => g.ammoId === 522);
  assert.deepEqual(blastFactors(fire, 24.9), { health: 1, stress: 1, top: true });
  assert.equal(blastFactors(fire, 25).health, 0);
});

test("直击目标不重复吃爆炸，周围按三维距离减半对角线，远端只有压力", () => {
  const s = create([place("gun",22,300),place("a",235,50),place("b",235,65),place("c",235,85)]);
  const [u,a,b,c] = s.sim.units;
  const gun = {...u.card.guns[0], radius:20, stressRadius:40, noFalloff:false,
    damage:1, stress:10, pen:1000, far:1000, kind:1, critical:0};
  const h = a.card.height/2;
  s.sim.infantry.impact({from:u.id,gun,altitude:h,gravity:0,velocity:[-1,0],climb:0,distance:250}, a.pos,0,a);
  const radius = .5 * Math.hypot(b.card.height,b.card.width,b.card.length);
  assert.equal(s.sim.events.filter(e=>e.to==="a").length,1);
  approx(a.card.hp-a.hp,1);
  approx(b.card.hp-b.hp,1-(15-radius)/20);
  approx(c.hp,c.card.hp);
  approx(c.pressure,10*(1-(35-radius)/40));
  s.sim.infantry.blast(u,gun,a.pos,100);
  assert.equal(s.sim.events.length,3);
});

test("补给搜索包含半径外 10 米，剩余库存逐堆连爆且只结算一次", () => {
  const s = create([place("gun",22,200)], {depots:[depot(),{...depot(),id:"next",pos:[120,50]}]});
  const u = s.sim.units[0];
  s.logistics.impact(u,[30,50],10,10);
  assert.equal(s.logistics.depots.size,2);
  s.logistics.impact(u,[30,50],10,0);
  assert.equal(s.logistics.depots.size,0);
  assert.equal(s.sim.events.filter(e=>e.ammo==="补给殉爆").length,1);
});

test("多入口用道路图逆向累计，绕行公路胜过近处林地，单向断路不得反走", async () => {
  const { entryCosts } = await import("./spawns.ts");
  // Nodes 0 and 1 are entries. Query 2 has a road to 3 with no return link.
  const g = { x:[90,60,100,110],y:[50,50,50,50],step:1,start:[0,1,2,5,6],
    target:[2,2,0,1,3,1],mask:[17,8,8,8,8,1],length:[10,40,10,40,10,30] };
  assert.deepEqual(entryCosts(g,[[90,50],[60,50],[110,50]],[100,50]),[100,40,Infinity]);
});

test("点增援保留原始出生点和朝向，只从己方地面入口选择，沿已验证的路线到点待命", async () => {
  const spawns = [{unit:"ground",team:0,p:[30.5,50],yaw:.75},{unit:"ground",team:1,p:[65,50]},
    {unit:"ground",team:0,p:[90,50]},{unit:"aircraft",team:0,p:[67,50]}];
  const local = {...grid,cells:grid.cells.slice()};
  local.cells[50*grid.w+30]=4;
  const w = createSandbox({map:"demo",hf:flat,grid:local,cards,marks:()=>[],garrisonAt:()=>null,
    spawns, route, costs:async (origins,to)=>{
      assert.deepEqual(origins,[[30.5,50],[90,50]]);
      assert.deepEqual(to,[70,50]);
      return [25,75];
    }}, {economy:{A:{initial:160,perMinute:0}}});
  const s = w.session;
  const order = {card:cards.get(235),passengers:[cards.get(122),cards.get(122)]};
  const result = await w.reinforceAt("A",[70,50],order);
  assert.deepEqual(result.origin,[30.5,50]);
  s.advance(2.45);
  assert.equal(s.field.length,0);
  s.advance(.05);
  const v = s.field[0];
  assert.deepEqual(v.pos,[30.5,50]);
  assert.equal(v.heading,-.75);
  assert.equal(v.order.kind,"fast");
  approx(s.reinforcements.status("A").funds,0);
  s.advance(20);
  assert.deepEqual(v.pos,[70,50]);
  assert.equal(s.transport.passengers(v).length,2);
  assert.equal(v.order,undefined);
});

test("不可达、缺入口、过期的增援请求均不扣费，不创建临时出生点", async () => {
  let reply;
  const w = createSandbox({map:"demo",hf:flat,grid,cards,marks:()=>[],garrisonAt:()=>null,
    spawns:[{unit:"ground",team:0,p:[30,50]}],route:()=>new Promise(resolve=>{reply=resolve})},
    {economy:{A:{initial:100,perMinute:0}}});
  const order = {card:cards.get(52)}, s=w.session;
  await assert.rejects(w.reinforceAt("B",[70,50],order), /没有己方/);
  await assert.rejects(w.reinforceAt("A",[-1,50],order),/不可通行/);
  const bad=w.reinforceAt("A",[70,50],order);
  reply(null);
  await assert.rejects(bad,/未扣费/);
  const old=w.reinforceAt("A",[70,50],order);
  s.reset();
  reply({path:[[30,50],[70,50]]});
  await assert.rejects(old,/推演已切换/);
  s.advance(10);
  assert.equal(s.field.length,0);
  approx(s.reinforcements.status("A").funds,100);
});

test("林地内步兵保持越野移速，普通载具降到一半", async () => {
  async function travel(type,cover) {
    const s = createSession({...flat,cover:()=>cover},[place("u",type)]);
    const u=s.field[0];
    await s.plans.issue(u,[1500,50],"move",false);
    s.advance(20);
    return Math.hypot(...u.velocity);
  }
  const infantry=await travel(57,0), vehicle=await travel(235,0);
  assert.ok(infantry>0 && vehicle>0);
  approx(await travel(57,2),infantry);
  approx(await travel(235,2),vehicle/2);
});

test("单按 U 只选点，二次按 U 原地卸人卸货，右键取消不影响原行进指令", async () => {
  const { unloadControl } = await import("./unload.ts");
  const s = create([{ ...place("v",52),freight:1000 },place("i",122),place("b",235)]);
  const [v,u,b] = s.sim.units, key = unloadControl(s);
  await s.transport.board(u,v);
  await s.plans.issue(v,[210,50],"fast",false);
  const old = v.order;
  assert.equal(await key.press([v,b]),undefined);
  assert.ok(key.pending);
  assert.equal(v.order,old);
  assert.equal(v.freight,1000);
  assert.equal(u.carrierId,v.id);
  key.cancel();
  assert.equal(await key.confirm([180,50]),0);
  assert.equal(v.order,old);
  s.advance(.5);
  const here=[...v.pos];
  await key.press([v,b]);
  assert.equal(await key.press([v,b]),1);
  assert.equal(key.pending,false);
  assert.equal(v.order,undefined);
  assert.equal(u.carrierId,undefined);
  assert.deepEqual([...s.logistics.depots.values()][0].pos, here);
  assert.equal(await key.press([v]),0);
});

test("U 点地按严格水平 15 米判定，补给落在点击处，步兵只从载具身边出来", async () => {
  const { unloadControl } = await import("./unload.ts");
  const s = create([{ ...place("v",52),freight:1000 },place("i",122)]);
  const [v,u]=s.sim.units, key=unloadControl(s);
  await s.transport.board(u,v);
  const dest=[130,50];
  await key.press([v]);
  assert.equal(await key.confirm(dest),1);
  s.advance(.1);
  assert.equal(v.freight,1000);
  assert.equal(u.carrierId,v.id);
  v.pos=[115,50];
  s.advance(.05);
  assert.equal(v.freight,1000);
  assert.ok(v.pos[0]>115);
  s.advance(.05);
  assert.equal(u.carrierId,undefined);
  assert.equal(v.freight,0);
  assert.deepEqual([...s.logistics.depots.values()][0].pos,dest);
  assert.ok(Math.hypot(u.pos[0]-v.pos[0],u.pos[1]-v.pos[1])<10);
  assert.ok(v.pos[0]<120);
  s.advance(1);
  assert.equal(s.logistics.depots.size,1);
});

test("U 点地支持 Shift 排队、暂停存读、改道和停车，过期或不可达命令不能卸货", async () => {
  const s = create([{...place("v",52),freight:1000}]);
  const [v]=s.sim.units;
  await s.plans.issue(v,[130,50],"fast",false);
  assert.equal(await s.unloadAt(v,[70,50],true),true);
  assert.deepEqual(v.queue[0].path[0],[130,50]);
  const saved=s.checkpoint();
  s.advance(2);
  assert.equal(v.freight,1000);
  s.stop(v);
  s.advance(30);
  assert.equal(s.logistics.depots.size,0);
  assert.equal(await s.unloadAt(v,[-1,50]),false);
  await s.unloadAt(v,[230,50]);
  await s.plans.issue(v,[60,50],"move",false);
  s.advance(20);
  assert.equal(v.freight,1000);
  saved.restore();
  await s.advanceAsync(60);
  assert.deepEqual([...s.logistics.depots.values()][0].pos,[70,50]);
  assert.equal(s.field[0].freight,0);
});

test("登车使用严格三维距离，正好 10 米或悬崖两侧不能原地登车", async () => {
  for (const [dx,dz] of [[10,0],[6,8],[9,9],[9,0]]) {
    const s = createSession({...flat,ground:x=>x>50?dz:0},[place("v",235),place("u",122,50+dx)]);
    const [v,u]=s.sim.units;
    await s.transport.board(u,v);
    assert.equal(!!u.carrierId,Math.hypot(dx,dz)<10);
  }
});

test("载具行进时仅为乘员提供随车补给，停稳后才恢复对附近下车人员的治疗", async () => {
  const s = create([place("v",235),place("a",122),place("b",122)]);
  const [v,a,b] = s.sim.units;
  await s.transport.board(a,v);
  a.hp--; b.hp--;
  await s.plans.issue(v,[210,50],"fast",false);
  s.advance(.2);
  approx(a.hp,19.1);
  approx(b.hp,19);
  s.stop(v);
  s.advance(1);
  assert.ok(b.hp>19);
});

test("余量不足一次维修时仍完成最后一次脉冲，接近满血才按比例缩短", () => {
  const s=create([place("v",22)],{depots:[depot(.25)]});
  const v=s.field[0];
  v.hp -= 1;
  s.advance(.1);
  approx(v.hp, v.card.hp - .965);
  assert.equal(s.logistics.depots.size,0);
  v.hp = v.card.hp - .0175;
  s.logistics.add(depot(3));
  s.advance(.1);
  approx(v.hp, v.card.hp);
  approx(s.logistics.depots.get("s").points,1.75);
});

test("露天步兵 36 点判断取范围修正后的基础伤害，俯射超过 30 度才切顶甲", () => {
  const s = create([place("gun",22,300),place("i",122,120),place("v",235)]);
  const [u,i,v] = s.sim.units;
  const round = {...u.card.guns[0], radius:0, stressRadius:0, damage:36, ignoreCover:0};
  assert.equal(s.sim.infantry.cover(i,round),1);
  approx(s.sim.infantry.cover(i,round,.99),.44);
  const shot = {from:u.id,gun:{...round,damage:.1,critical:0,topAttack:false},altitude:1,
    gravity:0,velocity:[-1,0],distance:250};
  for (const [angle,side] of [[30,0],[30.1,3]]) {
    s.sim.infantry.impact({...shot,climb:-Math.tan(angle*Math.PI/180)},v.pos,0,v);
    assert.equal(s.sim.events.at(-1).face,side);
  }
});

const largeHouse = () => ({
  idx: 208, x: 150, y: 50, dist: 0, cap: 8, canEnterNow: true, eye: 10, standH: 12,
  footprints: [{ wx: 150, wz: 50, hx: 27, hz: 17, c: 1, s: 0 }],
});
const loaded = () => [place("v",235), {...place("a",122),carrierId:"v"}, {...place("b",122),carrierId:"v"}];

test("U 点楼保留建筑实例，车辆走向近侧楼外，两队步兵分别从下车位置走向入口", async () => {
  const b = largeHouse(), routed = [];
  const s = create(loaded(), { route: async (u,a,z)=>{
    routed.push([u.id,[...a],[...z]]);
    return {path:[a,z]};
  }});
  const [v,a,c] = s.sim.units;
  const { unloadControl }=await import("./unload.ts");
  const key=unloadControl(s);
  await key.press([v]);
  assert.equal(await key.confirm(b),1);
  assert.deepEqual(routed,[["v",[50,50],[122,50]]]);
  assert.equal(s.houses.destination(v),undefined);
  for (let i=0;i<400 && a.carrierId;i++) await s.advanceAsync(.05);
  assert.equal(a.carrierId,undefined);
  assert.equal(c.carrierId,undefined);
  assert.equal(routed.length,3);
  assert.ok(v.pos[0]<123);
  for (const u of [a,c]) {
    assert.equal(s.houses.current(u),undefined);
    assert.equal(s.houses.destination(u)?.idx,b.idx);
    assert.deepEqual(routed.find(x=>x[0]===u.id)[1],u.pos);
  }
  await s.advanceAsync(20);
  assert.equal(s.houses.count(s.sim.units,b),8);
  assert.equal(s.houses.current(v),undefined);
  assert.deepEqual(a.pos,[150,50]);
  assert.deepEqual(c.pos,[150,50]);
});

test("排队卸兵进楼可存读，停令取消整条命令，到楼时重新检查容量", async () => {
  const b = largeHouse(), messages=[];
  const s = createSession(flat,loaded(),m=>messages.push(m),{grid,route,garrisonAt:()=>b});
  const v=s.field[0];
  await s.plans.issue(v,[75,50],"move",false);
  assert.equal(await s.unloadAt(v,b,true),true);
  const saved=s.checkpoint();
  s.stop(v);
  await s.advanceAsync(30);
  assert.equal(s.transport.passengers(v).length,2);
  assert.equal(s.houses.count(s.sim.units,b),0);
  saved.restore();
  b.cap=4;
  await s.advanceAsync(35);
  assert.equal(s.houses.count(s.sim.units,b),4);
  assert.equal(s.transport.passengers(s.field[0]).length,0);
  assert.ok(messages.some(m=>m.includes("容量不足")));
});

test("点楼途中建筑失效不会误进邻楼，下车步兵的后续命令可以单独取消", async () => {
  const b=largeHouse();
  let active=b;
  const s=create(loaded(),{garrisonAt:()=>active});
  await s.unloadAt(s.field[0],b);
  active={...b,idx:1};
  await s.advanceAsync(25);
  assert.equal(s.field.length,3);
  assert.ok(s.field.every(u=>!s.houses.current(u)));
  s.reset();
  active=b;
  const [v,a,c]=s.sim.units;
  await s.unloadAt(v,b);
  for(let i=0;i<400 && a.carrierId;i++) await s.advanceAsync(.05);
  s.stop(a);
  await s.advanceAsync(20);
  assert.equal(s.houses.current(a),undefined);
  assert.equal(s.houses.current(c)?.idx,b.idx);
});

test("按坐标向楼体内卸载会进楼，楼外空地和双按 U 不吸附到附近建筑",async()=>{
  const b=largeHouse();
  const s=create(loaded(),{garrisonAt:([x])=>({...b,dist:Math.max(0,123-x)})});
  for(const [where,n] of [[[150,50],8],[[119,50],0],["here",0]]){
    s.reset();
    assert.equal(await s.unloadAt(s.field[0],where),true);
    await s.advanceAsync(35);
    assert.equal(s.houses.count(s.sim.units,b),n);
    assert.equal(s.field.length,3);
  }
});

test("整批增援只选一次地面入口，按车保留乘员，按到场位置分散且不自动卸载", async () => {
  let searches=0;
  const w=createSandbox({map:"demo",hf:flat,grid,cards,marks:()=>[],garrisonAt:()=>null,
    spawns:[{unit:"ground",team:0,p:[30,50]},{unit:"ground",team:0,p:[230,50]}],
    route, costs:async (_,p)=>{searches++; assert.deepEqual(p,[120,80]);return [20,30];}},
    {economy:{A:{initial:310,perMinute:0}}});
  const s=w.session, rider=cards.get(122), vehicle=cards.get(235);
  const orders=[{card:vehicle,passengers:[rider,rider]},{card:vehicle,passengers:[rider]},{card:cards.get(52)}];
  const response=w.reinforceBatchAt("A",[120,80],orders);
  orders[0].passengers.length=0;
  await w.settled();
  const tickets=await response;
  assert.equal(searches,1);
  assert.deepEqual(tickets.map(t=>t.rally),[[120,80],[138,80],[138,62]]);
  assert.ok(tickets.every(t=>t.entry==="A-1"));
  assert.equal(s.reinforcements.status("A").funds,0);
  s.advance(2.5);
  assert.equal(s.field.length,1);
  assert.equal(s.field[0].id,tickets[2].id); // Faster truck leaves first.
  const saved=s.checkpoint();
  s.advance(2.5);
  assert.equal(s.field.length,2);
  saved.restore();
  s.advance(5);
  assert.equal(s.field.length,3);
  const byOrder=tickets.map(t=>s.field.find(v=>v.id===t.id));
  assert.deepEqual(byOrder.map(v=>s.transport.passengers(v).length),[2,1,0]);
  s.advance(40);
  assert.deepEqual(byOrder.map(v=>v.pos),tickets.map(t=>t.rally));
  assert.equal(s.field.length,3);
});

test("整批增援未通过余额、路径、取消或复位校验时不留下半批订单", async () => {
  let fail=false;
  const w=createSandbox({map:"demo",hf:flat,grid,cards,marks:()=>[],garrisonAt:()=>null,
    spawns:[{unit:"ground",team:0,p:[30,50]}],
    route:async (u,a,b)=> fail && b[0]>120 ? null : route(u,a,b)},{economy:{A:{initial:80,perMinute:0}}});
  const s=w.session, pair=[{card:cards.get(52)},{card:cards.get(52)}];
  const submit = signal=>w.reinforceBatchAt("A",[120,80],pair,signal);
  await assert.rejects(w.reinforceBatchAt("A",[120,80],[...pair,pair[0]]),/分数不足/);
  assert.equal(s.reinforcements.status("A").funds,80);
  fail=true;
  await assert.rejects(submit(),/未扣费/);
  fail=false;
  const abort = new AbortController();
  const pending = submit(abort.signal);
  abort.abort();
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(s.reinforcements.pending.size,0);
  assert.equal(s.reinforcements.status("A").funds,80);
  const stale=submit();
  s.reset();
  await assert.rejects(stale,/推演已切换/);
  const ok=await submit();
  assert.equal(ok[0].id,"arrival-1");
  assert.equal(s.reinforcements.status("A").funds,0);
});

test("同一落点的直升机和地面增援独立排队，连续点击不会重叠出生", async () => {
  const w=createSandbox({map:"demo",hf:flat,grid,cards,marks:()=>[],garrisonAt:()=>null,
    spawns:[{unit:"ground",team:0,p:[30,50]},{unit:"helicopter",team:0,p:[30,30]}],route});
  const truck={card:cards.get(52)}, heli={card:cards.get(7),passengers:[cards.get(122)]};
  const first=await w.reinforceBatchAt("A",[120,80],[truck,heli]);
  const next=await w.reinforceAt("A",[115,75],truck);
  assert.deepEqual(first.map(t=>t.entry),["A-1","A-H1"]);
  const s=w.session;
  s.advance(2.5);
  assert.deepEqual(s.field.map(v=>v.id),first.map(t=>t.id));
  assert.equal(s.transport.passengers(s.field[1]).length,1);
  s.advance(2.5);
  assert.equal(s.field[2].id,next.id);
});

test("混编返回基地时各走己方最近的同类入口，载员随车撤出", async () => {
  const s=create([place("ifv",235,75),place("men",122,85),place("heli",7,95),place("jet",283,100)],{
    entries:[
      {id:"red",team:"B",pos:[75,50]},
      {id:"far",team:"A",pos:[350,50]},
      {id:"gate",team:"A",pos:[140,50]},
      {id:"pad",team:"A",pos:[240,50],helicopter:true},
      {id:"runway",team:"A",pos:[600,50],plane:true},
    ],
  });
  const units=s.field;
  s.outfit(units[0],[cards.get(122)]);
  assert.equal(s.transport.passengers(units[0]).length,1);
  assert.ok((await Promise.all(units.map(u=>s.reinforcements.retreat(u)))).every(Boolean));
  assert.deepEqual(units.map(u=>u.order.path.at(-1)),[[140,50],[140,50],[240,50],[600,50]]);
  assert.ok(units.every(u=>u.order.onArrival==="withdraw"));
  s.advance(60);
  assert.equal(s.field.length,0);
  assert.equal(s.sim.units.filter(u=>u.hp).length,0);
});

test("己方缺少空中入口时，地面单位仍能返回，空中单位不能误走公路", async () => {
  const s=create([place("men",122,100),place("heli",7,105),place("jet",283,110)],{entries});
  const result=await Promise.all(s.field.map(u=>s.reinforcements.retreat(u)));
  assert.deepEqual(result,[true,false,false]);
  assert.ok(s.field.slice(1).every(u=>!u.order));
});


test("图外直升机入口照原图进出，普通移动与地面入口仍不能越界", async () => {
  const pos = [30, -40];
  const w = createSandbox({ map:"demo", hf:flat, grid, cards, marks:()=>[], garrisonAt:()=>null,
    spawns:[{ unit:"ground", team:0, p:pos }, { unit:"helicopter", team:0, p:pos }], route });
  const s = w.session;
  assert.equal(s.reinforcements.entries.size, 1);
  const ticket = await w.reinforceAt("A", [130,80], { card:cards.get(7) });
  assert.deepEqual(ticket.origin, pos);
  s.advance(2.5);
  const [heli] = s.field;
  assert.deepEqual(heli.pos, pos);
  s.advance(15);
  assert.ok(heli.pos[1] > 0);
  assert.equal(await w.move(heli, pos), null);
  assert.ok(await s.reinforcements.retreat(heli));
  assert.deepEqual(heli.order.path.at(-1), pos);
  s.advance(40);
  assert.equal(s.field.length, 0);
});
