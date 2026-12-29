import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { command, DT } from "./engine/engagement.ts";
import { createSession } from "./session.ts";
import { createSandbox } from "./sandbox.ts";
import { inArc } from "./flight.ts";
import { ability } from "./commands.ts";
import { rangeFor } from "./guidance.ts";


const flat = {
  ground: () => 0, cover: () => 0,
  lineOfSight: () => ({ physicalVisible: true, visible: true, shootableWhenSpotted: true, requiredOptics: 0 }),
};
const place = (id, team="A", x=2200, y=4000) => ({
  card: cards.get(id), team, id: team, pos:[x,y], heading:team==="A" ? Math.PI/2 : -Math.PI/2,
});
const duel = (freeAir=false) => {
  const s = createSession(flat, [place(283),place(169,"B",6800)], undefined, {freeAir});
  for (const u of s.field) command(u,{kind:"attack",path:[u.pos,[4500,4000]]});
  return s;
};
const board = (rules={}) => createSandbox({
  map:"example", hf:flat, cards, grid:{px:10,w:900,h:900,cells:new Uint8Array(810000)},
  marks:()=>[], garrisonAt:()=>null,
  spawns:[{team:0,unit:"aircraft",p:[2000,-500],yaw:-Math.PI},
    {team:0,unit:"helicopter",p:[4000,0]}, {team:0,unit:"ground",p:[400,200]}],
  route:async()=>{ throw Error("飞机不应调用地面寻路"); },
},rules);

test("固定翼默认配置保留相同挂点的备弹，所有机型都能持续飞行", () => {
  const jets = [...cards.values()].filter(c=>c.wing);
  assert.equal(jets.length,61);
  const rounds = id => cards.get(id).guns.filter(g=>g.guidance).map(g=>[g.ammo,g.quantity]);
  assert.deepEqual(rounds(283),[["AMRAAM",6],["AIM-9",2]]);
  assert.deepEqual(rounds(169),[["R-77-1",4],["R-37",2],["R-27ET",2],["R-73",2]]);
  for (const c of jets) {
    const s = createSession(flat,[place(c.id)]), [u] = s.field;
    s.advance(1);
    assert.ok(u.flight.speed>0 && u.flight.fuel>0 && u.air.height>0,c.name);
    assert.ok([...u.pos,...u.velocity,u.heading,u.flight.bank].every(Number.isFinite),c.name);
    assert.ok(Math.hypot(...u.velocity)>0 && u.flight.orbit,c.name);
  }
});

test("加力、变高度和盘旋都有过渡，倒飞目标在发射弧外", () => {
  const s = createSession(flat,[place(283)]), [u]=s.field, g=u.card.guns[1];
  assert.ok(inArc(u,g,[3000,4000]));
  assert.ok(!inArc(u,g,[1500,4000]));
  command(u,{kind:"move",path:[u.pos,[6500,4000]]});
  assert.ok(ability(u,"KeyZ",0,s.houses));
  assert.ok(ability(u,"KeyV",0,s.houses));
  assert.ok(ability(u,"KeyX",0,s.houses));
  assert.ok(!ability(u,"KeyX",0,s.houses));
  s.advance(1);
  assert.equal(u.flight.speed,270);
  assert.ok(u.air.height>100 && u.air.height<400 && u.air.vertical<0);
  assert.ok(Math.abs(u.flight.fuel-(1-1/150))<1e-8);
  s.stop(u);
  s.advance(1);
  assert.ok(u.flight.orbit && u.flight.bank && Math.hypot(...u.velocity)>0);
});

test("高空和直升机的目标掩码与火控距离分开，低飞不改变机型", () => {
  const s=createSession(flat,[place(12),place(283,"B",3500)]), [aa,jet]=s.field;
  const [heli]=createSession(flat,[place(7)]).field;
  const g=aa.card.guns[1];
  assert.equal(rangeFor(g,aa,jet),1200);
  assert.equal(rangeFor({...g,targets:8},aa,jet),0);
  assert.ok(ability(jet,"KeyV",0,s.houses));
  assert.ok(ability(aa,"KeyZ",0,s.houses));
  assert.equal(aa.radar,false);
  assert.equal(rangeFor(g,aa,heli),1200);
  s.advance(5);
  assert.equal(aa.radar,true);
  assert.equal(rangeFor(g,aa,heli),1500);
  assert.equal(rangeFor(g,aa,jet),1200);
});

test("迎头拦截能交火、释放诱饵和击落，保存后分段推进的结果一致", () => {
  const s=duel();
  s.advance(4);
  assert.ok(s.sim.shots.some(a=>a.missile?.trail.length>0));
  assert.ok(s.field.every(u=>u.cm.count<u.card.defense.count));
  assert.ok(s.field.some(u=>u.ammo.some((n,i)=>n<u.card.guns[i].quantity)));
  const checkpoint=s.checkpoint();
  const result=()=>structuredClone([s.sim.events,s.sim.units.map(u=>[u.hp,u.pos,u.heading,u.flight])]);
  s.advance(5);
  const expected=result();
  assert.ok(s.sim.events.some(e=>e.kind==="kill"));
  checkpoint.restore();
  s.advance(2);
  s.advance(3);
  assert.deepEqual(result(),expected);
});

test("自由空战无限燃油、无限武器弹药，仍然按射击周期发射", () => {
  const s=duel(true), regular=duel(false);
  s.advance(4);
  regular.advance(4);
  assert.ok(s.sim.shots.length>0);
  assert.deepEqual(s.sim.events,regular.sim.events);
  for (const u of s.field) {
    assert.equal(u.flight.fuel,1);
    assert.deepEqual(u.ammo,u.card.guns.map(g=>g.quantity));
  }
  const checkpoint=s.checkpoint();
  s.sim.freeAir=false;
  checkpoint.restore();
  assert.ok(s.sim.freeAir);
});

test("自由模式零预算三机齐飞，图外入场，退出自由模式后返航不退点、不占卡组", async () => {
  const w=board({freeAir:true,economy:{A:{initial:0,perMinute:0,limits:{283:1}}}});
  const s=w.session, r=s.reinforcements;
  const orders=Array.from({length:3},()=>({card:cards.get(283)}));
  const tickets=await w.reinforceBatchAt("A",[2000,4500],orders);
  assert.ok(tickets.every(t=>t.entry==="A-P1" && t.origin[1]===-500));
  assert.ok([...r.pending.values()].every(t=>!t.due && !t.cost));
  await assert.rejects(w.reinforceAt("A",[3200,3000],{card:cards.get(7)}),/卡组/);
  s.advance(DT);
  assert.equal(s.field.length,3);
  assert.equal(new Set(s.field.map(u=>u.pos[0])).size,3);
  s.advance(4);
  assert.ok(s.field.every(u=>u.pos[1]>0));
  s.sim.freeAir=false;
  assert.equal(r.available("A",283),1);
  for (const u of s.field) assert.ok(await r.retreat(u));
  s.advance(60);
  assert.equal(s.field.length,0);
  assert.equal(r.status("A").funds,0);
  assert.equal(r.recovery.length,0);
});

test("普通推演照常排队，油尽后自动飞回固定翼入口", async () => {
  const w=board(), s=w.session, r=s.reinforcements;
  const jet={card:cards.get(283)};
  await w.reinforceBatchAt("A",[2000,4500],[jet,jet]);
  assert.deepEqual([...r.pending.values()].map(t=>t.due),[2.5,5]);
  s.advance(7);
  const [u]=s.field;
  u.flight.fuel=.00001;
  s.advance(DT);
  assert.equal(u.order.onArrival,"withdraw");
  assert.deepEqual(u.order.path.at(-1),[2000,-500]);
  s.advance(50);
  assert.ok(!s.field.includes(u));
  assert.equal(s.field.length,1);
});

test("射程内点敌仍追击移动目标，显式盘旋时不会被自动锁定带走", async () => {
  const w=board(), s=w.session;
  const u=s.add(place(283)), v=s.add(place(169,"B",4400,4250));
  command(v,{kind:"move",path:[v.pos,[600,4250]]});
  await w.interact(u,v);
  assert.equal(u.order.focus,v.id);
  assert.ok(!u.order.stationary);
  s.advance(.2);
  assert.equal(u.flight.target,v.id);
  assert.ok(u.lock);
  s.stop(u);
  s.advance(.1);
  assert.ok(u.lock);
  assert.equal(u.flight.target,undefined);
  assert.ok(u.flight.orbit);
  await w.interact(u,v);
  s.advance(.1);
  assert.equal(u.flight.target,v.id);
});
