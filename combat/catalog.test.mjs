import { test } from "node:test";
import assert from "node:assert/strict";
import { cards, units } from "./fixtures.mjs";
import { resolveUnit } from "../src/units.ts";
import { configuredCard } from "./catalog.ts";
import { deployment } from "./session.ts";
import { createSandbox } from "./sandbox.ts";
import { arrange } from "./manifest.ts";
import { DT } from "./engine/engagement.ts";

const grid={px:10,w:400,h:400,cells:new Uint8Array(160000)};
const mark=(unitId,mods)=>({id:"one",type:"unit",map:"test",color:"own",pts:[[500,500]],unitId,mods});
const board=(marks=[],rules={})=>createSandbox({
  map:"test", marks:()=>marks, cards, grid, garrisonAt:()=>null,
  hf:{ground:()=>0,cover:()=>0,lineOfSight:()=>({physicalVisible:true,visible:true,shootableWhenSpotted:true,requiredOptics:0})},
  spawns:[{team:0,unit:"aircraft",p:[2000,-500],yaw:-Math.PI},{team:0,unit:"ground",p:[1500,100]}],
  costs:async()=>[1], route:async(_u,a,b)=>({path:[a,b]}),
},rules);
const refit=(id,mods)=>configuredCard(cards.get(id),mods);
const empty={293:826};
const ammo=(u,name)=>u.ammo[u.card.guns.findIndex(g=>g.ammo===name)];

// Enumerate the public selector independently so an omitted slot in the packed
// catalogue cannot make the coverage test silently skip the affected choices.
function* choices([slot,...rest],mods={}) {
  if(!slot) { yield mods; return; }
  yield* choices(rest,mods);
  for(const opt of slot.opts) if(opt.id!==slot.def)
    yield* choices(rest,{...mods,[slot.id]:opt.id});
}

test("沙盘所有可见单位和槽位组合均可部署，改型、点数、人数、防护、视野和机动与沙盘一致",()=>{
  assert.equal(cards.size,units.length);
  let count=0,singles=0;
  for(const def of units) for(const mods of choices(def.mods??[])) {
    const {start,skipped}=deployment([mark(def.id,mods)],cards,grid);
    const label=def.name+" "+JSON.stringify(mods);
    assert.deepEqual(skipped,[],label);
    const c=start[0].card,d=resolveUnit(def,mods);
    assert.deepEqual(c.mods??{},mods,label);
    assert.deepEqual([c.name,c.cost,c.hp,...c.armor[0],c.roster?.length,...c.speed,
      c.optics,c.lowOptics,c.highOptics,c.stealth],
      [d.name,d.cost,...d.arm,d.men,...d.speed,...d.vision,d.stealth],label);
    assert.ok(c.guns.every(g=>g?.quantity>0),label);
    for(const w of d.weapons) {
      assert.ok(c.guns.some(g=>g.ammo===w.a)||c.unsupported?.includes(w.a),label+" "+w.a);
    }
    const abilities=d.ab??[];
    assert.equal(!!c.designator,abilities.includes("激光照射"),label);
    assert.equal(!!c.radar,abilities.includes("雷达"),label);
    assert.equal(c.aps?.count??0,Number(abilities.find(a=>a.startsWith("APS×"))?.slice(4)??0),label);
    assert.equal(c.smoke?.quantity??0,Number(abilities.find(a=>a.startsWith("烟幕×"))?.slice(3)??0),label);
    count++;
    if(Object.keys(mods).length===1) singles++;
  }
  assert.deepEqual([units.length,count,singles],[392,34398,1418]);
});

test("过期的槽位或跨槽选项不能悄悄变成默认配置",()=>{
  for (const mods of [{99999:826},{293:832},{293:null},{293:"826"}]) {
    const result=deployment([mark(283,mods)],cards,grid);
    assert.deepEqual(result.skipped,["one"]);
    assert.equal(result.start.length,0);
  }
  assert.equal(refit(283,{293:831}),cards.get(283));
});

test("局内改装重建备弹和续航，快照恢复局内配置，复位回到原沙盘且不写回",()=>{
  const source=mark(283,empty), w=board([source]), s=w.session, [u]=s.field;
  assert.equal(ammo(u,"AMRAAM"),2);
  s.refit(u,refit(283,{294:832}));
  assert.equal(u,s.field[0]);
  assert.equal(ammo(u,"AMRAAM"),6);
  assert.equal(u.card.wing.endurance,270);
  assert.deepEqual(w.marks()[0].mods,{294:832});
  const shot=w.checkpoint();
  s.advance(1);
  assert.throws(()=>s.refit(u,cards.get(283)),/开始前/);
  w.reset();
  assert.equal(ammo(s.field[0],"AMRAAM"),2);
  assert.equal(s.field[0].card.wing.endurance,450);
  shot.restore();
  assert.equal(ammo(s.field[0],"AMRAAM"),6);
  assert.deepEqual(source,mark(283,{293:826}));
  source.mods=undefined;
  w.sync();
  assert.equal(s.field[0].card.wing.endurance,450);
  assert.equal(w.marks()[0].mods,undefined);
});

test("同型号分开改装，增援抵达后按各自的挂架和实际备弹作战",async()=>{
  const w=board([],{freeAir:true}),s=w.session;
  await w.reinforceBatchAt("A",[2000,3000],[{card:cards.get(283)},{card:refit(283,empty)}]);
  s.advance(DT);
  assert.deepEqual(s.field.map(u=>ammo(u,"AMRAAM")),[6,2]);
  assert.deepEqual(s.field.map(u=>u.card.cost),[270,210]);
  assert.deepEqual(w.marks().map(m=>m.mods),[undefined,empty]);
});

test("装甲改装和班组换装同时带入增援，乘员分别保留燃烧弹和温压弹",async()=>{
  const w=board(),s=w.session;
  const carrier=refit(235,{211:552,495:1784}), squad=refit(122,{422:1519});
  const rows=arrange([carrier,cards.get(122),squad].map(card=>({card})));
  assert.equal(rows.length,1);
  await w.reinforceBatchAt("A",[2000,3000],rows.map(r=>r.order));
  s.advance(4);
  const [v]=s.field;
  assert.deepEqual([v.hp,v.card.armor[1][1],...v.card.speed,v.card.cost],[17,400,70,55,75]);
  assert.deepEqual(s.transport.passengers(v).map(u=>u.card.guns[1].ammo),["73mm Incendiary","Thermobaric rocket"]);
  assert.equal(s.transport.space(v).used,8);
});

test("挂载占用直升机座位时，开局配载不丢乘员，增援队列则重新分配",()=>{
  const s=board([mark(258)]).session, [heli]=s.field;
  const armed=refit(258,{713:3028}), squad=refit(57,{814:3346});
  s.outfit(heli,[squad]);
  assert.throws(()=>s.refit(heli,armed),/座位/);
  assert.equal(s.transport.passengers(heli)[0].squad.people.length,7);
  assert.equal(heli.card.seats,7);
  assert.equal(arrange([armed,squad].map(card=>({card}))).length,2);
  s.outfit(heli,[]);
  s.refit(heli,armed);
  assert.equal(heli.card.seats,0);
});

test("未接入的弹药显式标注，不换成其他武器",()=>{
  const c=[...cards.values()].find(c=>c.name==="Tochka-U");
  assert.deepEqual(c.unsupported,["9M79-1F"]);
  assert.equal(c.guns.length,0);
});
