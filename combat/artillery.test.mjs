import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { DT, fireControl } from "./engine/engagement.ts";
import { configuredCard, createSession } from "./session.ts";
import { designate } from "./designation.ts";
import { groundGuns } from "./commands.ts";
import { launchSlope, flightTime } from "../src/flight.ts";
import { arcPoint, advanceArc, launchArc, scatter } from "./artillery.ts";
import { createSandbox } from "./sandbox.ts";

const gun = (id, round) => cards.get(id).guns.find(g => g.ammoId === round);
const place = (id, unit, x = 50, team = "A") => ({
  id, card: cards.get(unit), pos: [x, 50], team, heading: team === "A" ? Math.PI/2 : -Math.PI/2,
});
const flat = {
  ground: () => 0, cover: () => 0,
  lineOfSight: () => ({ physicalVisible: true, visible: true, shootableWhenSpotted: true, requiredOptics: 0 }),
};
const close = (x, y) => assert.ok(Math.abs(x-y) < 1e-6, [x, y].join(" != "));

import { configurations } from "./catalog.ts";
const rounds = new Map([...cards.values()].filter(c=>!c.wing).flatMap(c => [...configurations(c)])
  .flatMap(c => c.guns.filter(g => g.artillery).map(g => [g.ammoId,[c,g]])));
const guided = { ammo:"guided", duration:"short" };
const he = { ammo:"he", duration:"short" };
const smoke = { ammo:"smoke", duration:"short" };
const range = (id=162,d=1405,hf=flat) => createSession(hf, [
  place("blue",id),
  { ...place("red",235,d+50,"B"), weaponsOff:true },
  { ...place("spot",51), pos:[d+50,450], weaponsOff:true },
]);
const events = (s,kind) => s.sim.events.filter(e => e.kind === kind && e.who === "blue");
const until = (s,ready) => {
  for (let i=0; i<1200; i++) {
    if (ready()) return;
    s.advance(DT);
  }
  assert.fail("等候推演事件超时");
};

test("炮击弹种也随挂载切换，不能当作 G 直射武器", () => {
  assert.equal(rounds.size,89);
  assert.equal([...rounds.values()].filter(([,g]) => g.laser).length,22);
  const a = cards.get(4);
  assert.ok(!a.guns.some(g => g.ammoId===348));
  assert.ok(configuredCard(a,{386:1435}).guns.find(g => g.ammoId===348).laser);
  const s = range(), [u,t] = s.sim.units;
  assert.deepEqual(groundGuns(u,t.pos),[]);
  assert.deepEqual([261,149,426].map(id => gun(247,id).artillery.ammo),["he","smoke","guided"]);
  assert.deepEqual([gun(162,281),gun(11,928),gun(98,409)].map(g => g.artillery.short),[3,2,1]);
  s.advance(40);
  assert.equal(u.shots,0);
});

test("三类曲线的首段斜率与测距尺独立计算一致，火箭逐帧加速", () => {
  for (const [,g] of rounds.values()) {
    const {kind,maximum:top,acceleration:accel} = g.artillery;
    const a = {kind,min:g.min,max:g.range,velocity:g.speed,top,accel};
    for (const d of [g.min,(g.min+g.range)/2,g.range]) {
      const dh = d*.02;
      const f = launchArc([0,0,0],[d,0,dh],g,[0,0],1);
      const slope = launchSlope(a,d,dh);
      close(f.climb/f.velocity[0],slope);
      close(arcPoint(f.arc,0).z,0);
      close(arcPoint(f.arc,f.arc.step*2000).z,dh*(kind===30?1:.97)*2000/2001);
      const eta = flightTime(a,d,dh).seconds;
      const shot = { ...f, gun:g };
      if (kind === 40) {
        advanceArc(shot,DT,DT);
        close(shot.arc.speed,g.speed+accel*DT);
      }
      while (shot.arc.x < d && shot.arc.elapsed < 60) advanceArc(shot,shot.arc.elapsed+DT,DT);
      assert.ok(Math.abs(shot.arc.elapsed-eta) <= 2*DT,[g.ammo,d,shot.arc.elapsed,eta]);
    }
  }
});

test("极坐标散布使用逆曲线千档，横向偏角和纵向步距彼此独立", () => {
  const g = gun(162,281), to = [1200,0,0], from = [0,0,0];
  const [radius,y] = scatter(0,500.99);
  close(y,0);
  close(radius*(2-radius+.04845504090189934*radius*(radius-1)),Math.sqrt(.5));
  assert.deepEqual(scatter(0,500),scatter(0,500.99));
  const across = launchArc(from,to,g,[1,0],1), along = launchArc(from,to,g,[0,1],1);
  close(across.arc.step*2001,1200);
  close(across.velocity[1]/across.velocity[0],g.horizontal/g.range);
  close(along.arc.step*2001,1200*(1+g.vertical/g.range));
  close(along.velocity[1],0);
  const widePoint = radius => launchArc(from,to,g,[0,1],1,radius).arc.step*2001;
  close(widePoint(1),1240);
  close(widePoint(100),1300);
  close(widePoint(900),1800);
  const wide = gun(198,178);
  assert.equal(launchArc(from,[wide.min,0,0],wide,[0,-1],1.52**2),undefined);
});

test("发射后照射才接管，回到同一枚在途炮弹可对照无照射落点", async () => {
  const s = range(), [u,t] = s.sim.units;
  assert.ok(await s.fireMission(u,t.pos,guided));
  until(s,()=>u.shots===1);
  assert.equal(u.ammo[u.lastGun],gun(162,281).quantity-1);
  const save = s.checkpoint();
  s.advance(30);
  assert.equal(events(s,"laser").length,0);
  const dark = events(s,"impact");
  assert.equal(dark.length,3);
  assert.ok(dark.every(e=>!e.to));
  save.restore();
  const [a,v,o] = s.sim.units;
  assert.ok(designate(s.sim,flat,o,v));
  assert.ok(!s.sim.shots[0].missile);
  until(s,()=>events(s,"laser").length);
  assert.equal(events(s,"laser")[0].designator,"spot");
  const shell = s.sim.shots[0];
  assert.ok(shell.arc && shell.missile.laser && !shell.ground);
  const m = shell.missile;
  assert.ok(Math.hypot(...m.pos.map((v,i)=>v-s.sim.center(s.sim.units[1])[i])) <= 300);
  const terminal = s.checkpoint();
  s.advance(30);
  assert.equal(a.shots,3);
  assert.equal(a.ammo[a.lastGun],gun(162,281).quantity-3);
  assert.equal(events(s,"impact").filter(e=>e.to==="red").length,3);
  const [first,second,third] = events(s,"fire").map(e=>e.time);
  const [min,max] = gun(162,281).timing.reload;
  for (const gap of [second-first,third-second]) assert.ok(gap>=min && gap<=max+DT);
  const reference = structuredClone(s.sim.events);
  terminal.restore();
  s.advance(30);
  assert.deepEqual(s.sim.events,reference);
});

test("失去激光不会消弹，照射点恢复后可以再次接管", async () => {
  const s = range(98,730), [u,t,o] = s.sim.units;
  assert.ok(designate(s.sim,flat,o,t));
  await s.fireMission(u,t.pos,guided);
  until(s,()=>events(s,"laser").length);
  designate(s.sim,flat,o,null);
  s.advance(DT);
  assert.equal(events(s,"lostLock").length,1);
  assert.equal(s.sim.shots[0].to,"");
  assert.ok(designate(s.sim,flat,o,t));
  s.advance(4);
  assert.equal(events(s,"laser").length,2);
  assert.equal(events(s,"impact").length,1);
  assert.equal(u.shots,1);
});

test("不要求炮手看见目标，楼顶能拦下炮弹，普通弹不会追光", async () => {
  const hf = { ...flat, lineOfSight:a=>({...flat.lineOfSight(),physicalVisible:a[0]>100}),
    building:(x)=>x>440 && x<460 ? 600 : 0 };
  const s=range(247,1300,hf), [u,t,o]=s.sim.units;
  assert.ok(designate(s.sim,hf,o,t));
  assert.ok(await s.fireMission(u,t.pos,he));
  s.advance(44);
  assert.equal(events(s,"laser").length,0);
  assert.equal(events(s,"impact").length,3);
  assert.ok(events(s,"impact").every(e=>Math.abs(e.point[0]-440)<.001));
  assert.equal(t.hp,t.card.hp);
});

test("线状随机分布，徐进从起点到终点，飞行中的瞄点与后续任务分离", async () => {
  for(const mode of ["line","creeping"]){
    const s = range(154,730), [u] = s.sim.units;
    const first = [780,20], end = [780,140];
    assert.ok(await s.fireMission(u,first,{...smoke,mode,end}));
    first[1]=0; end[1]=0;
    const points = [];
    for(let i=1;i<=3;i++){
      until(s,()=>u.shots===i);
      points.push(s.sim.shots.at(-1).ground.point);
    }
    assert.ok(points.every(([x,y])=>x===780&&y>=20&&y<=140));
    if(mode==="creeping")assert.deepEqual(points,[[780,20],[780,80],[780,140]]);
    else assert.equal(new Set(points.map(p=>p[1])).size,3);
    s.advance(10);
    assert.equal(s.houses.smoke.length,3);
    for(const [i,e] of events(s,"impact").entries()){
      const {x,y,r,end} = s.houses.smoke[i];
      assert.deepEqual([x,y],e.point);
      assert.equal(r,gun(154,132).artillery.screen.radius);
      close(end-e.time,gun(154,132).artillery.screen.duration);
    }
    s.advance(90);
    assert.equal(s.houses.smoke.length,0);
  }
});

test("队列和停火遵循同一门炮的库存与冷却，无效任务不打断瞄准", async () => {
  const grid = { px:1, w:2000, h:200, cells:new Uint8Array(400000) };
  const w = createSandbox({map:"flat",grid,hf:flat,cards,marks:()=>[],garrisonAt:()=>null});
  const s=w.session, u=s.add(place("blue",247));
  assert.ok(await w.fireMission(u,[1350,50],he));
  const initial=u.order;
  for(const [p,options] of [[[60,50],he],[[2300,50],he],[[NaN,0],he],[[1300,50],{...he,ammoId:426}],
     [[500,50],{...he,mode:"line",end:[-450,50]}],[[500,50],{...he,mode:"line"}]]){
    assert.equal(await w.fireMission(u,p,options),false);
    assert.equal(u.order,initial);
  }
  assert.ok(await w.fireMission(u,[1350,50],smoke,true));
  const heSlot=u.card.guns.findIndex(g=>g.ammoId===261);
  u.ammo[heSlot]=1;
  until(s,()=>u.shots===1);
  assert.equal(u.ammo[heSlot],0);
  assert.equal(u.order.force.mission.ammo,"smoke");
  until(s,()=>u.shots===2);
  assert.ok(events(s,"fire")[1].time-events(s,"fire")[0].time >= gun(247,261).timing.reload[0]);
  fireControl(u,true);
  s.advance(30);
  assert.equal(u.shots,2);
  assert.equal(s.houses.smoke.length,1);
  assert.equal(u.order,undefined);
});

test("制导火箭捕获光点后仍需实际碰撞，近失按落点结算", async () => {
  const s=range(11),[u,t,o]=s.sim.units;
  assert.ok(designate(s.sim,flat,o,t));
  assert.ok(await s.fireMission(u,t.pos,guided));
  s.advance(40);
  assert.equal(events(s,"laser").length,2);
  const impact=events(s,"impact");
  assert.equal(impact.length,2);
  assert.ok(impact.some(e=>!e.to) && impact.some(e=>e.to==="red"));
  assert.equal(s.sim.shots.length,0);
});

test("炮车自行抵近，等远端进入射程才停车瞄准，打完再执行下一条指令", async () => {
  const s = createSession(flat,[place("blue",154)]);
  const [u] = s.sim.units;
  const point = [1000,50], end = [1000,250];
  assert.ok(await s.fireMission(u,point,{...smoke,mode:"creeping",end}));
  assert.ok(u.order.approach);
  const to = u.order.path.at(-1), d = Math.hypot(end[0]-to[0],end[1]-to[1]);
  close(d,gun(154,132).range-5);
  await s.plans.issue(u,[250,150],"move",true);
  s.advance(.5);
  assert.equal(u.shots,0);
  assert.ok(u.order.approach);
  until(s,()=>u.order?.force);
  assert.deepEqual(u.pos,to);
  assert.deepEqual(u.velocity,[0,0]);
  const start = s.sim.time;
  until(s,()=>u.shots===1);
  assert.ok(s.sim.time-start>=gun(154,132).timing.aim[0]);
  until(s,()=>u.shots===3);
  assert.deepEqual(u.order.path.at(-1),[250,150]);
  s.advance(40);
  assert.deepEqual(u.pos,[250,150]);
});

test("每种可装配曲射弹均能从最小及最大射程发射，停火不撤回在途炮弹", async () => {
  for (const [ammoId,[card,g]] of rounds) {
    for (const d of [g.min,g.range]) {
      const s=createSession(flat,[{...place("blue",card.id),card}]);
      const [u]=s.sim.units;
      assert.ok(await s.fireMission(u,[d+50,50],{...he,ammo:g.artillery.ammo,ammoId}));
      until(s,()=>u.shots===1);
      const shell=s.sim.shots[0];
      assert.equal(shell.gun.ammoId,ammoId);
      assert.ok(shell.arc);
      s.stop(u);
      until(s,()=>!s.sim.shots.length);
      const impacts=events(s,"impact");
      assert.equal(impacts.length,1);
      assert.ok(impacts[0].point.every(Number.isFinite));
    }
  }
});

test("远距离任务被取消或寻路失败，不得在旧位置隔空开火", async () => {
  let resolve;
  const grid={px:1,w:2000,h:200,cells:new Uint8Array(400000)};
  const s = createSession(flat,[place("blue",154)],undefined,{grid,route:()=>new Promise(r=>resolve=r)});
  const [u]=s.sim.units;
  const old=s.fireMission(u,[1500,50],smoke);
  s.stop(u);
  resolve({path:[u.pos,[700,50]]});
  assert.equal(await old,undefined);
  const retry=s.fireMission(u,[1500,50],smoke);
  resolve(null);
  assert.equal(await retry,null);
  s.advance(30);
  assert.equal(u.shots,0);
  assert.equal(u.order,undefined);
});

test("炮弹只接收己方锥内的地面光点，没有单位也会撞地起爆", async () => {
  const shot = async (team, point) => {
    const s = createSession(flat,[place("blue",162),{...place("spot",51,1050,team),weaponsOff:true}]);
    const [u,o] = s.sim.units;
    await s.fireMission(u,[1350,50],guided);
    if (point) assert.ok(designate(s.sim,flat,o,point));
    until(s,()=>u.shots===1);
    s.stop(u);
    s.advance(10);
    const [impact] = events(s,"impact");
    assert.ok(impact && !impact.to);
    return { point:impact.point, locks:events(s,"laser").length };
  };
  const dark = await shot("A");
  assert.deepEqual(await shot("B",[1350,50]),dark);
  assert.deepEqual(await shot("A",[1350,400]),dark);
  const target = [1338,55];
  const lit = await shot("A",target);
  assert.equal(lit.locks,1);
  assert.ok(Math.hypot(lit.point[0]-target[0],lit.point[1]-target[1])<3);
});
