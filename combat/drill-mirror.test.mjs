import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { configurations } from "./catalog.ts";
import { createSession } from "./session.ts";
import { createMirror } from "./drill-mirror.ts";
import { command } from "./engine/engagement.ts";

const terrain = { ground:()=>0, cover:()=>0, lineOfSight:()=>({
  physicalVisible:true, visible:true, shootableWhenSpotted:true, requiredOptics:0,
}) };
const place = (id, type, team="A", x=2000) => ({
  id, card:typeof type === "number" ? cards.get(type) : type, team, pos:[x,4000], heading:Math.PI/2,
});
function board(start=[], rules={}, garrisonAt=()=>null) {
  const session = createSession(terrain,start,undefined,rules);
  const mirror = createMirror({session,cards,garrisonAt});
  return {s:session, mirror, frame:()=>JSON.parse(JSON.stringify(mirror.encode()))};
}
function sync(a,b) { assert.equal(b.mirror.accept(a.frame()),true); }

test("空盘、单色开局、暂停和换局；普通帧保留棋子引用，坏帧不污染现有盘面", () => {
  const host=board(), guest=board();
  sync(host,guest);
  assert.equal(guest.s.field.length,0);
  host.s.add(place("armor",57));
  sync(host,guest);
  const sim=guest.s.sim, [copy]=guest.s.field, [unit]=host.s.field;
  assert.notEqual(copy,unit);
  command(unit,{kind:"reverse",path:[unit.pos,[1000,4000]]});
  command(unit,{kind:"attack",path:[[1000,4000],[2100,3900]]},true);
  host.s.play();
  host.s.tick(.3);
  sync(host,guest);
  assert.equal(guest.s.running,true);
  assert.equal(guest.s.sim,sim);
  assert.equal(guest.s.field[0],copy);
  assert.equal(copy.order.kind,"reverse");
  assert.equal(copy.queue[0].kind,"attack");
  assert.deepEqual(copy.pos,unit.pos);
  assert.notEqual(copy.pos,unit.pos);
  assert.equal(sim.time,host.s.sim.time);
  const bad=host.frame();
  bad[1]++; // A late validation error must not trigger reset.
  bad.at(-1).push(["malformed"]);
  assert.equal(guest.mirror.accept(bad),false);
  assert.equal(guest.mirror.accept(JSON.parse(JSON.stringify(host.frame()).replace('"armor"','"__proto__"'))),false);
  assert.equal(guest.mirror.accept(JSON.parse(JSON.stringify(host.frame()).replace('"armor"','"<img>"'))),false);
  assert.equal(guest.s.sim,sim);
  assert.equal(guest.s.field[0],copy);
  host.s.pause();
  sync(host,guest);
  assert.equal(guest.s.running,false);
  host.s.reset();
  sync(host,guest);
  assert.notEqual(guest.s.sim,sim);
  assert.equal(guest.s.field.length,0);
});

test("中途加入看到载员、驻楼离开进度、补给、烟幕、受损、冷却与在途单位", () => {
  const house={idx:12,x:3000,y:4000,eye:5,cap:25,standH:4,canEnterNow:true,footprints:[]};
  const host=board([place("ifv",235),{...place("inf",122,"A",3000),building:house},place("tank",230)],{
    entries:[{id:"west",team:"A",pos:[2100,4000],delay:2}],
    depots:[{id:"depot",team:"A",pos:[2200,4000],points:500,radius:25}],
  });
  const [v,squad,tank]=host.s.field;
  host.s.outfit(v,[cards.get(122)]);
  host.s.reinforcements.request({entry:"west",card:cards.get(235),passengers:[cards.get(122)]});
  host.s.houses.smoke.push({x:2000,y:4100,r:45,end:30});
  host.s.play();
  host.s.tick(.2);
  squad.exitRemaining=2;
  tank.parts.levels.机动=1;
  tank.smokeReady=5;
  tank.disabled=[tank.card.guns[0].weaponId];
  const guest=board([],{},()=>house);
  sync(host,guest);
  const [v2,inf2,tank2]=guest.s.field;
  assert.equal(guest.s.transport.passengers(v2).length,1);
  assert.equal(guest.s.houses.current(inf2).idx,12);
  assert.equal(guest.s.houses.exitProgress(inf2),host.s.houses.exitProgress(squad));
  assert.deepEqual(guest.s.houses.smoke,host.s.houses.smoke);
  assert.equal(guest.s.logistics.depots.get("depot").points,host.s.logistics.depots.get("depot").points);
  assert.equal(guest.s.reinforcements.pending.size,1);
  assert.deepEqual(tank2.disabled,tank.disabled);
  assert.equal(tank2.parts.levels.机动,1);
  assert.equal(tank2.smokeReady,5);
});

test("中途加入用本机配置表恢复改装、投弹航线、在空弹药和命中特效", () => {
  const jet=[...cards.values()].filter(c=>c.wing).flatMap(c=>[...configurations(c)])
    .find(c=>c.mods && c.guns.some(g=>g.payload?.kind==="bomb"));
  const ammo=jet.guns.find(g=>g.payload?.kind==="bomb").ammoId;
  const host=board([place("air",jet)]);
  const [u]=host.s.field;
  assert.equal(host.s.airStrike(u,[4300,4000],{mode:"bomb",ammo}),true);
  host.s.play();
  host.s.tick(.1);
  const guest=board();
  sync(host,guest);
  const [plane]=guest.s.field;
  assert.equal(plane.order.strike.remaining,u.order.strike.remaining);
  assert.deepEqual(plane.card.mods,u.card.mods);
  assert.equal(plane.card.name,jet.name);
  let live=false, impact=false;
  for(let i=0;i<200 && !impact;i++) {
    host.s.tick(.2);
    sync(host,guest);
    if(guest.s.sim.shots.some(s=>s.drop)) live=true;
    const event=guest.s.sim.events.find(e=>e.kind==="impact");
    if (event) {
      impact=true;
      sync(host,guest);
      assert.ok(guest.s.sim.events.includes(event));
    }
  }
  assert.ok(live && impact);
  assert.equal(guest.s.field[0],plane);
  assert.equal(plane.flight.trail.length,u.flight.trail.length);
  assert.deepEqual(plane.ammo,u.ammo);
});

test("全目录同屏不传卡面、地图或历史，帧大小留出足够房间信封余量", () => {
  const all=[...cards.values()].map((card,i)=>place("unit-"+i,card));
  const host=board(all), guest=board();
  host.s.sim.time=3600;
  for(let i=0;i<1500;i++) host.s.sim.events.push({time:i,kind:"fire",who:"unit-1",point:[0,0]});
  const data=JSON.stringify(host.frame());
  assert.ok(Buffer.byteLength(data)<256*1024);
  assert.ok(!data.includes("armor") && !data.includes(all[0].card.name));
  sync(host,guest);
  assert.equal(guest.s.field.length,all.length);
  assert.equal(guest.s.sim.events.length,0);
});
