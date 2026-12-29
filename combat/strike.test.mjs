import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { configurations } from "./catalog.ts";
import { createSession } from "./session.ts";
import { command, arm } from "./engine/engagement.ts";
import { commandTiles } from "./controls.ts";
import { available, precision } from "./strike.ts";
import { designate } from "./designation.ts";
import { setRadar } from "./guidance.ts";

const flat={ground:()=>0,cover:()=>0,lineOfSight:()=>({
  physicalVisible:true,visible:true,shootableWhenSpotted:true,requiredOptics:0,
})};
const place=(type,team="A",x=2000,y=4000,id=team)=>({
  id,team,pos:[x,y],heading:Math.PI/2,card:typeof type==="number"?cards.get(type):type,
});
const scene=(id,units=[],freeAir=false)=>createSession(flat,[place(id),...units],undefined,{freeAir});
const events=(s,kind)=>s.sim.events.filter(e=>e.kind===kind);
const move=u=>command(u,{kind:"move",path:[u.pos,[6000,4000]]});

test("每个可选固定翼挂载都能入场，逐种投放炸弹和巡航导弹",()=>{
  const examples=new Map();
  for(const base of cards.values()) if(base.wing) for(const card of configurations(base)) {
    assert.equal(card.unsupported,undefined,card.name);
    for(const g of card.guns) if(g.payload && !examples.has(g.ammoId)) examples.set(g.ammoId,[card,g]);
  }
  assert.equal(examples.size,68);
  for(const [ammo,[card,g]] of examples) {
    const s=scene(card), [u]=s.field, label=card.name+" · "+g.ammo;
    const mode=precision(g)?"precision":"bomb";
    const count=mode==="precision"?1:available(u,mode,ammo);
    const x=g.payload.cruise?6100:4300;
    assert.ok(s.airStrike(u,[x,4000],{mode,ammo}),label);
    s.advance(45);
    assert.equal(u.order,undefined,label);
    assert.equal(u.shots,count,label);
    assert.equal(events(s,"impact").length,count,label);
    assert.equal(s.sim.shots.length,0,label);
    assert.ok(events(s,"impact").every(e=>e.point.every(Number.isFinite)),label);
    if(g.fire?.duration===40) assert.ok(s.sim.infantry.fires.length,label);
  }
});

test("只给移动命令也会开火，视野、射界、弹种与挂载开关分别限制选敌",()=>{
  for(const [id,ammo] of [[307,"80mm S-8"],[282,"AGM-65H"],[374,"Kh-29TD"]]) {
    const s=scene(id,[place(235,"B",3000),place(51,"A",2940,4060,"scout")]);
    const [u,v,a]=s.field;
    a.weaponsOff=v.weaponsOff=true;
    move(u);
    s.advance(4);
    assert.ok(events(s,"fire").some(e=>e.ammo===ammo));
    assert.ok(events(s,"fire").some(e=>e.ammo.startsWith("30x")));
    assert.ok(u.card.guns.every((g,i)=>!g.payload || g.quantity===u.ammo[i]));
    assert.equal(u.order.kind,"move");
  }
  for(const [x,scout] of [[3000,false],[1400,true]]) {
    const s=scene(307,[place(235,"B",x),...scout?[place(51,"A",x,4060,"scout")]:[]]);
    const [u,...rest]=s.field;
    for(const v of rest) v.weaponsOff=true;
    move(u);
    s.advance(3);
    assert.equal(u.shots,0);
  }
});

test("I 盲扫不需要敌军，P 和 O 按挂载出现，关掉挂架就不能下令",()=>{
  const s=scene(307),[u]=s.field;
  const tiles=()=>commandTiles(s,{units:[u]}), at=k=>tiles().find(t=>t.key===k);
  assert.equal(at("I").icon,"strafingRun");
  assert.equal(at("O").icon,"bombingRun");
  assert.equal(at("P"),undefined);
  assert.equal(tiles().length,new Set(tiles().map(t=>t.key)).size);
  arm(u,u.card.guns.find(g=>g.payload).weaponId,false);
  assert.equal(at("O").disabled,true);
  assert.equal(s.airStrike(u,[4000,4000],{mode:"bomb"}),false);
  assert.ok(s.airStrike(u,[4000,4000],{mode:"strafe",end:[5000,4000]}));
  assert.equal(u.order.strike.length,400);
  s.advance(22);
  assert.ok(u.shots>0);
  assert.equal(u.order,undefined);
  assert.ok(events(s,"fire").every(e=>!e.to));
  const other=scene(292);
  assert.equal(commandTiles(other,{units:other.field}).find(t=>t.key==="P").icon,"precisionStrike");
});

test("高低空区分，投弹线从头到尾覆盖，自由空战只释放一轮",()=>{
  for(const [id,mode] of [[285,"low"],[282,"high"]]) {
    const s=scene(id,[],true),[u]=s.field;
    const n=available(u,"bomb");
    assert.ok(s.airStrike(u,[4000,4000],{mode:"bomb",end:[4450,4000]}));
    s.advance(1);
    assert.equal(u.air.mode,mode);
    assert.equal(u.shots,0);
    s.advance(30);
    assert.equal(available(u,"bomb"),n);
    assert.equal(u.shots,n);
    assert.equal(u.order,undefined);
    const hits=events(s,"impact");
    assert.ok(hits[0].point[0]<4100 && hits.at(-1).point[0]>4350);
    assert.ok(hits[0].time>events(s,"fire")[0].time);
  }
});

test("低飞发起精确打击需先爬升，近点会拉开，Shift 队列可取消",()=>{
  const s=scene(292), [u]=s.field;
  u.air.mode="low"; u.air.height=100;
  assert.ok(s.airStrike(u,[2450,4000],{mode:"precision",ammo:288}));
  assert.ok(s.airStrike(u,[5550,4000],{mode:"precision",ammo:478},true));
  s.advance(1.5);
  assert.equal(u.shots,0);
  assert.ok(u.air.height>100 && u.air.height<400);
  s.advance(45);
  assert.deepEqual(events(s,"fire").map(e=>e.ammo),["GBU-54 500lb","AGM-84"]);
  assert.ok(!u.order && !u.queue);
  assert.ok(s.airStrike(u,[3500,4000],{mode:"precision"}));
  s.stop(u);
  s.advance(15);
  assert.equal(u.shots,2);
});

test("外部激光捕获发生在离机之后，普通投弹不会重定向",()=>{
  for(const id of [292,285]) {
    const s=scene(id,[place(51,"A",3380,4200,"spot"),place(235,"B",3800)]), [u,a,v]=s.field;
    a.weaponsOff=v.weaponsOff=true;
    assert.ok(s.airStrike(u,[3825,4000],id===292 ? {mode:"precision",ammo:288} : {mode:"bomb"}));
    s.advance(3);
    assert.ok(designate(s.sim,flat,a,v));
    s.advance(18);
    assert.equal(events(s,"laser").length,id===292?1:0);
    if(id===292) {
      assert.equal(events(s,"laser")[0].designator,a.id);
      assert.ok(Math.abs(events(s,"impact")[0].point[0]-3800)<5);
    }
  }
});

test("巡航导弹沿途飞行，关掉载机武器后继续，恢复检查点可以重现落点",()=>{
  const s=scene(293),[u]=s.field;
  assert.ok(s.airStrike(u,[6200,4000],{mode:"precision",count:3}));
  s.advance(10);
  assert.equal(u.shots,3);
  assert.ok(s.sim.shots.every(x=>x.drop.track && x.drop.pos[0]<6200));
  assert.ok(s.sim.shots[0].drop.pos[2]<150);
  u.weaponsOff=true;
  const saved=s.checkpoint();
  s.advance(16);
  const hits=structuredClone(events(s,"impact"));
  assert.equal(hits.length,3);
  saved.restore();
  s.advance(8);s.advance(8);
  assert.deepEqual(events(s,"impact"),hits);
  const loft=scene(318);
  loft.airStrike(loft.field[0],[6200,4000],{mode:"precision"});
  loft.advance(3);
  assert.ok(loft.sim.shots[0].drop.track.path.some(p=>p[2]>1000));
});

test("开机雷达可被反辐射导弹单独发现，关机后弹着点不会跟着雷达车移动",()=>{
  const s=scene(286,[place(12,"B",4950)]), [u,v]=s.field;
  move(u);
  v.weaponsOff=true;
  s.advance(1);
  assert.equal(u.shots,0);
  assert.ok(setRadar(v,true,s.sim.time));
  s.advance(4);
  assert.equal(u.shots,0);
  s.advance(2.5);
  assert.equal(u.shots,1);
  assert.ok(setRadar(v,false,s.sim.time));
  v.pos=[4950,4250];
  s.advance(12);
  assert.equal(events(s,"lostLock").length,1);
  assert.ok(Math.abs(events(s,"impact")[0].point[1]-4000)<5);
  assert.equal(v.hp,v.card.hp);
});

test("防空拦截要占用武器和弹药，拦截成功后取消地面伤害，回退保留拦截关系",()=>{
  const s=scene(293,[{...place(12,"B",6200),radar:true}]),[u,v]=s.field;
  s.airStrike(u,v.pos,{mode:"precision"});
  s.advance(12);
  assert.ok(s.sim.shots.some(s=>s.guard));
  const saved=s.checkpoint();
  for(let i=0;i<2;i++) {
    s.advance(10);
    assert.equal(events(s,"airIntercept").length,1);
    assert.equal(events(s,"impact").length,0);
    const aa=s.field.find(v=>v.id==="B");
    assert.equal(aa.hp,aa.card.hp);
    assert.ok(aa.ammo.some((n,k)=>n<aa.card.guns[k].quantity));
    if(!i) saved.restore();
  }
});
