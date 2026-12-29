import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { DT, fireControl } from "./engine/engagement.ts";
import { ability, canEngage, groundGuns } from "./commands.ts";
import { configuredCard, createSession } from "./session.ts";
import { createSandbox } from "./sandbox.ts";
import { glide, guide, hitChance, missileLaunch, motor, rangeFor, topAttack, lead } from "./guidance.ts";
import { designate } from "./designation.ts";
import { shieldContact } from "./protection.ts";
import { shiftAcceleration } from "./helicopters.ts";

const gun = (id, round) => cards.get(id).guns.find(g => g.ammoId === round);
const place = (id, unit, x = 50, team = "A") => ({
  id, card: cards.get(unit), pos: [x, 50], team, heading: team === "A" ? Math.PI/2 : -Math.PI/2,
});
const flat = {
  ground: () => 0, cover: () => 0,
  lineOfSight: () => ({ physicalVisible: true, visible: true, shootableWhenSpotted: true, requiredOptics: 0 }),
};
const grid = { px: 1, w: 2000, h: 200, cells: new Uint8Array(400000) };
const duel = (a, b, distance, hf = flat) => createSession(hf,
  [place("blue", a), { ...place("red", b, distance + 50, "B"), weaponsOff: true }], undefined, { grid });
const close = (x, y) => assert.ok(Math.abs(x-y) < 1e-6, [x, y].join(" != "));

test("1.5.0.2 默认卡组能区分直升机、对空弹、末段自主和半主动弹", () => {
  const all = [...cards.values()];
  assert.equal(all.filter(c => c.rotor).length, 42);
  assert.equal(new Set(all.flatMap(c => c.guns.filter(g => g.guidance).map(g => g.ammoId))).size, 75);
  assert.deepEqual([...new Set(all.flatMap(c=>c.guns.filter(g=>g.guidance?.seeker===200).map(g=>g.ammoId)))].sort(),[271,298]);
  assert.ok(all.every(c => !c.rotor || (c.rotor.agility > 0 && c.rotor.climb > 0 && c.rotor.acceleration > 0)));
  const stinger = gun(10,18), longbow = gun(8,13), kornet = gun(459,63);
  assert.deepEqual([stinger.guidance.seeker, stinger.lowRange, stinger.range], [10,1000,0]);
  assert.deepEqual([longbow.guidance.seeker, longbow.guidance.acquire, longbow.speed], [50,250,0]);
  assert.deepEqual([kornet.guidance.seeker, kornet.guidance.turn, kornet.guidance.burn], [100,90,4]);
  assert.equal(topAttack(longbow,296,900), false);
  assert.equal(topAttack(longbow,297,900), true);
  assert.equal(topAttack(gun(16,52),150,800), true);
  assert.equal(topAttack(kornet,650,800), false);
});

test("逐枚检查制导弹药在平地无干扰下能到达静止目标，包括垂发和近炸", () => {
  const rounds = new Map([...cards.values()].flatMap(c => c.guns)
    .filter(g => g.guidance).map(g => [g.ammoId,g]));
  // Isolate flight from target selection and probability. A successful
  // accuracy roll is deliberate and says nothing about real hit rates.
  const source = { hp:1, heading:0, velocity:[0,0], pos:[0,0], card:{ height:3 },
    radar:true, pressureBand:0, draws:{ next:()=>0 } };
  for (const [id,g] of rounds) {
    const carrier=[...cards.values()].find(c=>c.guns.includes(g));
    source.velocity=[carrier.wing?.cruise ?? 0,0];
    const air = (g.targets & 8) ? { height:8 } : (g.targets & 16) ? {height:400} : undefined;
    const target = { hp:1, heading:0, velocity:[0,0], card:{ height:3,width:3,length:7 }, air, flight:air?.height===400?{}:undefined };
    const reach = rangeFor(g,source,target);
    const point = [reach*.7,0,target.flight ? 400 : air ? 9.5 : 1.5];
    target.pos = point.slice(0,2);
    const shot = { ...missileLaunch([0,0,carrier.wing ? 400 : 1.5],point,source,g,reach,0), gun:g, previous:point, start:0 };
    let result = "flying";
    for (let i=1; i<=800 && result==="flying"; i++)
      result=guide(shot,source,target,point,flat,i*DT,DT);
    assert.ok(typeof result==="object" && Number.isFinite(result.time),
      [id,g.ammo,result].join(" "));
  }
});

test("火箭发动机逐步加速，燃尽按极速的 13% 每秒减速，跌至 30% 失效", () => {
  const g = gun(459,63), spec = g.guidance;
  const { missile: m } = missileLaunch([0,0,1],[500,0,1],{ velocity:[0,0] },g,800,0);
  assert.equal(m.speed,5);
  for (let i=0; i<20; i++) assert.ok(motor(m,spec,i*DT,DT));
  close(m.speed,63);
  for (let i=20; i<80; i++) assert.ok(motor(m,spec,i*DT,DT));
  close(m.speed,200);
  assert.ok(motor(m,spec,4,DT));
  close(m.speed,198.7);
  for (let i=0; i<106; i++) assert.ok(motor(m,spec,4.05+i*DT,DT));
  assert.equal(motor(m,spec,9.35,DT),false);
  assert.deepEqual(lead([400,0,0],[0,30,0],80,spec),[1,0,0]);
  close(lead([400,0,0],[0,30,0],180,spec)[1],.64*30/180);
  close(lead([400,0,0],[0,180,0],180,spec)[1],Math.sin(13*Math.PI/180));
});

test("同一单位高低飞都走低空视野、射程和目标掩码，雷达有切换冷却", () => {
  const s = duel(94,8,1150), [aa,h] = s.sim.units;
  const g = gun(94,69);
  assert.equal(canEngage(aa,h,flat),false);
  assert.ok(ability(h,"KeyV",0,s.houses));
  assert.ok(ability(aa,"KeyZ",0,s.houses));
  close(rangeFor(g,aa,h),1050);
  assert.equal(canEngage(aa,h,flat),false);
  s.advance(3);
  assert.equal(h.air.height,40);
  s.advance(1.95);
  assert.equal(ability(aa,"KeyZ",s.sim.time,s.houses),false);
  close(rangeFor(g,aa,h),1050);
  assert.equal(canEngage(aa,h,flat),false);
  s.advance(.05);
  close(rangeFor(g,aa,h),1050*1.25);
  assert.ok(canEngage(aa,h,flat));
  assert.ok(h.seen);
  assert.ok(ability(aa,"KeyZ",s.sim.time,s.houses));
  assert.equal(rangeFor(g,aa,h),1050);
  assert.equal(rangeFor(gun(459,63),aa,h),0);
  assert.equal(rangeFor(gun(10,18),aa,aa),0);
  assert.equal(rangeFor(gun(235,70),aa,h),400);
  assert.deepEqual(groundGuns(aa,[250,50]),[]);
});

test("飞越水面和林地不走地面图，按门槛升降，检查点恢复加速度", async () => {
  const hf = { ...flat, cover: x => x >= 110 ? 2 : 1 };
  const s = createSession(hf,[place("h",7)],undefined,{ grid, route: () => assert.fail("地面寻路") });
  const h = s.field[0];
  assert.deepEqual(shiftAcceleration([0,0],[6,8],100,.2),[3,4]);
  assert.equal(h.air.height,8);
  assert.ok(ability(h,"KeyV",0,s.houses));
  s.advance(1);
  close(h.air.height,23);
  await s.plans.issue(h,[300,50],"move",false);
  s.advance(.5);
  const c = s.checkpoint();
  s.advance(2);
  const state = structuredClone([h.pos,h.velocity,h.air]);
  c.restore();
  s.advance(2);
  const restored = s.field[0];
  assert.deepEqual([restored.pos,restored.velocity,restored.air],state);
  s.advance(10);
  assert.deepEqual(restored.pos,[300,50]);
  assert.deepEqual(restored.velocity,[0,0]);
  assert.ok(ability(restored,"KeyV",s.sim.time,s.houses));
  s.advance(1);
  assert.equal(restored.air.height,30);
  assert.equal(await s.plans.issue(restored,[-1,0],"move",false),null);
});

test("射手失去支持时短号中断，毒刺继续制导，弹药不会返还", () => {
  for (const [a,b,linked] of [[459,235,true],[10,258,false]]) {
    const s = duel(a,b,500), [u,v] = s.sim.units;
    s.advance(2.2);
    assert.equal(s.sim.shots.length,1);
    assert.equal(s.sim.shots[0].missile.terminal,!linked);
    const ammo = [...u.ammo];
    fireControl(u,true);
    s.advance(6);
    assert.deepEqual(u.ammo,ammo);
    assert.equal(v.hp === v.card.hp,linked);
    assert.equal(u.misses,linked ? 1 : 0);
  }
});

test("爬升后末段接管，射手停火仍可命中顶甲，弹道和杀伤可存读", () => {
  const s = duel(8,235,750), [u,v]=s.sim.units;
  s.advance(3.2);
  const shot = s.sim.shots[0];
  assert.ok(shot.missile.pos[2] > 40);
  assert.equal(shot.missile.terminal,false);
  const saved = s.checkpoint();
  const finish = () => {
    const m = s.sim.shots[0].missile;
    for (let i=0; i<60 && !m.terminal; i++) s.advance(DT);
    assert.equal(m.terminal,true);
    assert.ok(800-m.pos[0] < 250);
    fireControl(s.sim.units[0],true);
    s.advance(3);
    return structuredClone(s.sim.events);
  };
  const events = finish();
  assert.ok(events.some(e => e.face===3 && e.damage>0));
  assert.ok(v.hp < v.card.hp && u.contacts);
  saved.restore();
  assert.deepEqual(finish(),events);
});

test("近距离长弓地狱火不因武器库的攻顶标签强行命中顶甲", () => {
  const s=duel(8,235,215),[u]=s.sim.units;
  u.disabled=u.card.guns.filter(g=>!g.guidance).map(g=>g.weaponId);
  s.advance(4.5);
  assert.ok(s.sim.events.some(e=>e.damage>0 && e.face===0));
  assert.equal(s.sim.events.some(e=>e.face===3),false);
});

test("干扰弹按来袭时间、库存、冷却和存续时间结算，首次与追加判定分开", () => {
  const s = duel(10,7,700), [u,h] = s.sim.units;
  const g=gun(10,18);
  close(hitChance(g,h,1),.9);
  assert.ok(ability(h,"KeyX",0,s.houses));
  assert.equal(ability(h,"KeyX",.5,s.houses),false);
  assert.ok(ability(h,"KeyX",.6,s.houses));
  close(hitChance(g,h,1),.9**3);
  close(hitChance(g,h,1,true),.9**2);
  h.cm.automatic=false;
  u.weaponsOff=true;
  s.advance(3);
  assert.equal(h.cm.until.length,0);
  s.reset();
  for(let i=0;i<80 && !s.sim.shots.length;i++) s.advance(DT);
  assert.equal(s.sim.shots.length,1);
  s.advance(.5);
  assert.equal(s.field[1].cm.count,10);
  s.advance(.05);
  assert.equal(s.field[1].cm.count,9);
  assert.ok(s.sim.shots.length);
});

test("航空增援只读原生直升机入口，步兵随载机下降后才能离机", async () => {
  const w=createSandbox({map:"a",hf:flat,grid,cards,marks:()=>[],garrisonAt:()=>null,
    spawns:[{team:0,unit:"ground",p:[50,50]},{team:0,unit:"helicopter",p:[400,80]},
      {team:0,unit:"helicopter",p:[100,50]},{team:1,unit:"aircraft",p:[200,50]}],
    route:async (_,a,b)=>({path:[a,b]}),costs:()=>assert.fail("道路权重")});
  const order={card:cards.get(7),passengers:[cards.get(122)]};
  await assert.rejects(w.reinforceAt("B",[150,50],order),/直升机入口/);
  const req=await w.reinforceAt("A",[150,50],order);
  assert.deepEqual(req.origin,[100,50]);
  const s=w.session;
  s.advance(6);
  const [h,r]=s.sim.units;
  assert.equal(r.carrierId,h.id);
  assert.equal(s.transport.unload(h).length,0);
  assert.ok(await w.unloadAt(h,"here"));
  s.advance(.1);
  assert.equal(r.carrierId,h.id);
  s.advance(.5);
  assert.equal(r.carrierId,undefined);
  await s.advanceAsync(2);
  assert.ok(await s.transport.board(r,h));
  assert.equal(r.carrierId,undefined);
  await s.advanceAsync(2);
  assert.equal(r.carrierId,h.id);
  assert.ok(await w.unloadAt(h,[250,50]));
  await s.advanceAsync(10);
  assert.equal(r.carrierId,undefined);
  assert.deepEqual(h.pos,[250,50]);
});

test("短号升空后目标放烟，射手视线被挡即中断已有制导", () => {
  const hf = { ...flat, lineOfSight: (a,b,ha,hb,opts) =>
    ({ ...flat.lineOfSight(), shootableWhenSpotted: !opts?.extraSmokes?.length }) };
  const s = duel(459,235,520,hf), [u,v] = s.sim.units;
  s.advance(2.2);
  assert.equal(s.sim.shots.length,1);
  assert.ok(ability(v,"KeyX",s.sim.time,s.houses));
  s.advance(DT);
  assert.equal(s.sim.shots[0].to,"");
  assert.ok(s.sim.shots[0].missile.lost > 0);
  assert.ok(s.sim.events.some(e => e.kind === "lostLock"));
  s.advance(1.95);
  assert.equal(s.sim.shots.length,1);
  s.advance(DT);
  assert.equal(s.sim.shots.length,0);
  assert.equal(u.misses,1);
  assert.equal(v.hp,v.card.hp);
});

test("林地、水面和楼顶不能机降，保留载荷且不挂起卸载指令", async () => {
  for (const cover of [1,2,4]) {
    const hf = { ...flat, cover: x => x >= 100 ? cover : 0 };
    const s = createSession(hf,[place("h",7), { ...place("r",122), carrierId:"h" }],undefined,{ grid });
    const [h,r]=s.sim.units;
    assert.equal(await s.unloadAt(h,[210,50]),false);
    assert.ok(await s.plans.issue(h,[210,50],"move",false));
    s.advance(12);
    assert.deepEqual(h.pos,[210,50]);
    assert.equal(await s.unloadAt(h,"here"),false);
    assert.ok(!h.order);
    assert.equal(r.carrierId,h.id);
  }
});

test("同步原沙盘标记的高度变化时保留飞行位置和航路", async () => {
  const m = { id:"h",map:"a",type:"unit",color:"own",pts:[[50,50]],unitId:7 };
  const w=createSandbox({map:"a",hf:flat,grid,cards,marks:()=>[m],garrisonAt:()=>null,
    route:()=>assert.fail("地面寻路")});
  const h=w.session.sim.units[0];
  await w.move(h,[400,50]);
  w.session.advance(2);
  const x = h.pos[0];
  assert.ok(x>50);
  m.alt="high";
  w.sync();
  assert.equal(h.pos[0],x);
  assert.equal(h.air.height,8);
  assert.equal(h.air.mode,"high");
  w.session.advance(1);
  assert.ok(h.pos[0]>x);
  close(h.air.height,23);
});

const observer = (s, id="observer", unit=51, team="A", x=270, y=125) =>
  s.add({ ...place(id,unit,x,team), pos:[x,y], weaponsOff:true });

test("半主动制导失去目标后不读取目标新位置，短暂遮挡后可恢复同一锁定", () => {
  let clear=true;
  const hf={ ...flat, lineOfSight:()=>({...flat.lineOfSight(),physicalVisible:clear,shootableWhenSpotted:clear}) };
  const s=duel(459,235,520,hf), [u,v]=s.sim.units;
  s.advance(2.2);
  const shot=s.sim.shots[0], last=structuredClone(shot.missile.last);
  const stock=[...u.ammo];
  clear=false;
  v.pos=[570,75];
  s.advance(.6);
  assert.deepEqual(shot.missile.last,last);
  assert.equal(shot.to,"");
  clear=true;
  s.advance(.4);
  assert.equal(shot.to,"red");
  assert.equal(shot.missile.lost,0);
  assert.deepEqual(shot.missile.last,s.sim.center(v));
  assert.deepEqual(u.ammo,stock);
  s.advance(4);
  assert.ok(v.hp<v.card.hp);
});

test("射手仍支持的半主动弹只能转向射手选定的新目标", () => {
  const s=duel(459,235,520),[u]=s.sim.units;
  s.advance(2.2);
  const target=observer(s,"next",235,"B",545,70);
  observer(s,"nearer",235,"B",525,52);
  fireControl(u,false,target.id);
  s.advance(.1);
  assert.equal(s.sim.shots[0].to,target.id);
  assert.equal(u.shots,1);
  assert.ok(s.sim.events.some(e=>e.kind==="reacquire" && e.to===target.id));
});

test("长弓失去射手后自主重捕，排除友方、空中、视锥外和被挡目标，选择最近目标", () => {
  const hf={ ...flat, lineOfSight:(_,b)=>({...flat.lineOfSight(),shootableWhenSpotted:b[1]!==53}) };
  const s=duel(8,235,730,hf), [u,v]=s.sim.units;
  s.advance(3);
  const shot=s.sim.shots[0];
  fireControl(u,true);
  observer(s,"friendly",235,"A",730,51);
  observer(s,"air",7,"B",735,52);
  observer(s,"blocked",235,"B",733,53);
  observer(s,"outside",235,"B",700,180);
  const next=observer(s,"next",235,"B",764,68);
  s.advance(.5);
  assert.equal(shot.to,"");
  assert.ok(shot.missile.terminal);
  const save=s.checkpoint();
  s.advance(3);
  assert.equal(shot.to,next.id);
  assert.equal(shot.missile.original,v.id);
  assert.equal(v.hp,v.card.hp);
  assert.ok(next.hp<next.card.hp);
  const events=structuredClone(s.sim.events);
  save.restore();
  s.advance(3);
  assert.deepEqual(s.sim.events,events);
});

test("禁止重捕的毒刺不会在原目标消失后跳到另一架直升机", () => {
  const s=duel(10,7,700),[u,v]=s.sim.units;
  s.advance(2);
  assert.ok(s.sim.shots.length);
  assert.equal(s.sim.shots[0].gun.guidance.reacquire,false);
  const next=observer(s,"next",7,"B",745,53);
  v.hp=0;
  fireControl(u,true);
  s.advance(4);
  assert.equal(next.hp,next.card.hp);
  assert.ok(!s.sim.events.some(e=>e.kind==="reacquire"));
});

test("激光照射受阵营、三维距离、移动权限、烟幕和上下车状态限制", () => {
  const s=duel(19,235,700),[u,v]=s.sim.units;
  const scout=observer(s,"scout",68), jeep=observer(s);
  assert.equal(scout.card.designator.range,1200);
  assert.equal(jeep.card.designator.range,1500);
  assert.ok(!designate(s.sim,flat,u,v));
  assert.ok(!designate(s.sim,flat,scout,u));
  assert.ok(!designate(s.sim,flat,scout,[1600,125]));
  assert.ok(designate(s.sim,flat,scout,v));
  scout.velocity=[1,0];
  assert.ok(!designate(s.sim,flat,scout,v));
  jeep.velocity=[1,0];
  assert.ok(designate(s.sim,flat,jeep,v));
  assert.ok(designate(s.sim,flat,jeep,null));
  assert.equal(jeep.designation,undefined);
  assert.ok(!designate(s.sim,{ ...flat,lineOfSight:()=>({...flat.lineOfSight(),smokeMeters:.1}) },jeep,v));
  jeep.carrierId=u.id;
  assert.ok(!designate(s.sim,flat,jeep,v));
});

test("AGM-114K 正被射手跟踪时不抢光斑，脱离后仅接受己方有效照射", () => {
  for (const type of ["unit","point","none","enemy","behind","dead"]) {
    const s=duel(19,235,700),[u,v]=s.sim.units;
    const o=observer(s,"spot",51,type==="enemy"?"B":"A",type==="enemy"?1100:270);
    if (type!=="none") assert.ok(designate(s.sim,flat,o,type==="unit"||type==="dead"?v:
      type==="behind"?[52,60]:[750,50]));
    s.advance(3.2);
    const shot=s.sim.shots[0];
    assert.ok(shot && !shot.missile.laser);
    if(type==="dead") o.hp=0;
    fireControl(u,true);
    s.advance(.1);
    const ok=type==="unit"||type==="point";
    assert.equal(!!shot.missile.laser,ok,type);
    assert.equal(s.sim.events.filter(e=>e.kind==="laser"&&e.designator==="spot").length,+ok);
    s.advance(3);
    assert.equal(v.hp<v.card.hp,ok,type);
    assert.equal(u.shots,1);
  }
});

test("激光接力允许两名观察员照同一目标；全部停止后不跟踪移动目标", () => {
  const s=duel(19,235,700),[u,v]=s.sim.units;
  const one=observer(s,"one"), two=observer(s,"two",51,"A",295,125);
  assert.ok(designate(s.sim,flat,one,v)&&designate(s.sim,flat,two,v));
  s.advance(3.2);
  fireControl(u,true);
  s.advance(.1);
  const shot=s.sim.shots[0];
  designate(s.sim,flat,one,null);
  s.advance(.2);
  assert.equal(shot.to,v.id);
  designate(s.sim,flat,two,null);
  v.pos=[750,100];
  s.advance(.15);
  assert.equal(shot.to,"");
  assert.equal(shot.missile.last[1],50);
  assert.ok(designate(s.sim,flat,one,v));
  s.advance(.2);
  assert.equal(shot.to,v.id);
  assert.equal(shot.missile.last[1],100);
});

test("APKWS 与 DAGR 先走普通弹道，在 300 米窗口内才转入激光制导", () => {
  for (const id of [86,270]) {
    const s=duel(id,235,530),[u,v]=s.sim.units;
    u.disabled=u.card.guns.filter(g=>!g.laser).map(g=>g.weaponId);
    assert.ok(designate(s.sim,flat,observer(s),v));
    for(let i=0;i<80 && !s.sim.shots.length;i++) s.advance(DT);
    const shot=s.sim.shots[0];
    assert.ok(shot.gun.laser && !shot.missile);
    fireControl(u,true);
    for(let i=0;i<30 && !shot.missile;i++) s.advance(DT);
    assert.ok(shot.missile?.laser);
    assert.ok(Math.hypot(shot.origin[0]-v.pos[0],shot.origin[1]-v.pos[1],shot.altitude-v.card.height/2)<=300);
    s.advance(1);
    assert.ok(u.contacts);
    assert.equal(u.shots,1);
  }
});

test("T-14 首弹拦截不造成伤害，同一轮第二发在冷却期内穿透，存读保持一致", () => {
  const s=duel(8,13,750), [u,v]=s.sim.units;
  s.advance(6);
  assert.equal(v.aps.count,3);
  assert.equal(v.hp,v.card.hp);
  assert.equal(v.pressure,0);
  assert.equal(u.contacts,0);
  const first=s.sim.events.find(e=>e.kind==="intercept");
  close(v.aps.ready,first.time+6);
  const save=s.checkpoint();
  s.advance(3);
  assert.equal(v.aps.count,3);
  assert.ok(v.hp<v.card.hp);
  const events=structuredClone(s.sim.events);
  save.restore();
  s.advance(3);
  assert.deepEqual(s.sim.events,events);
});

test("防护按弹药标记处理非制导火箭，普通穿甲弹不触发", () => {
  const a=duel(365,13,340), b=duel(13,13,600);
  a.sim.units[1].heading=Math.PI/2;
  for (const s of [a,b]) s.advance(4);
  assert.equal(a.sim.units[1].aps.count,3);
  assert.equal(b.sim.units[1].aps.count,4);
  assert.ok(b.sim.units[1].hp<b.sim.units[1].card.hp);
});

test("主动防护使用两倍车体扫掠盒，冷却边界和库存独立", () => {
  const s=duel(459,13,520),[u,v]=s.sim.units;
  const shot={from:u.id,to:v.id,gun:gun(459,63),previous:s.sim.center(v),
    origin:[550,50+v.card.width*.8],altitude:v.card.height/2,velocity:[500,0],climb:0,gravity:0};
  assert.equal(shieldContact(s.sim,shot,0,.05).unit,v);
  v.aps.ready=6;
  s.sim.time=5.99;
  assert.equal(shieldContact(s.sim,shot,0,.05),undefined);
  s.sim.time=6;
  assert.equal(shieldContact(s.sim,shot,0,.05).unit,v);
  v.aps.count=0;
  assert.equal(shieldContact(s.sim,shot,0,.05),undefined);
});

test("防护补弹按每发 200、10 秒结算，半途存读保留进度且不提前清冷却", () => {
  const s=createSession(flat,[place("v",13)],undefined,{grid,
    depots:[{id:"s",pos:[50,50],points:1000,team:"A",radius:75}]});
  const v=s.sim.units[0];
  v.aps={count:3,ready:12};
  s.advance(5);
  const saved=s.checkpoint();
  const finish=()=>{
    s.advance(4.9);
    assert.equal(s.sim.units[0].aps.count,3);
    s.advance(.1);
    assert.deepEqual(s.sim.units[0].aps,{count:4,ready:12});
    close(s.logistics.depots.get("s").points,800);
  };
  finish();saved.restore();finish();
});

test("沙盘已选改装按整套解析，保留防护弹量、装甲、费用和标记", () => {
  const mods={10:1931,544:1933};
  const base=cards.get(24);
  assert.equal(configuredCard(base,{}).aps,undefined);
  assert.equal(configuredCard(base,{10:99999}),undefined);
  const m={id:"t",map:"a",unitId:24,type:"unit",pts:[[50,50]],color:"own",mods};
  const w=createSandbox({map:"a",hf:flat,grid,cards,marks:()=>[m],
    garrisonAt:()=>null,route:()=>assert.fail()});
  const v=w.session.field[0];
  assert.equal(v.aps.count,2);
  assert.equal(v.card.cost,125);
  assert.deepEqual(v.card.armor[0],[80,250]);
  assert.deepEqual(w.marks()[0].mods,mods);
  assert.equal(v.card.variants,undefined);
  m.mods=undefined;
  w.sync();
  assert.equal(w.session.field.length,1);
  assert.equal(w.session.field[0].aps,undefined);
});

test("激光滑翔独立限制抬头、俯冲和偏航，过浅时不能继续抬头", () => {
  const rad=Math.PI/180;
  const dir=a=>[Math.cos(a*rad),0,Math.sin(a*rad)];
  const turn=30*rad;
  close(glide(dir(-5),dir(5),turn,0,.1)[2],dir(-5)[2]);
  const fraction=(Math.sin(30*rad)-Math.sin(10*rad))/(1-Math.sin(10*rad));
  close(glide(dir(-30),dir(0),turn,0,.1)[2],dir(-30+3*fraction)[2]);
  close(glide(dir(0),dir(-40),turn,10*rad,.1)[2],dir(-4)[2]);
  close(glide(dir(0),[0,1,0],turn,0,.1)[1],Math.sin(3*rad));
});

test("齐射同一步到达只消耗一枚主动防护弹，第二发进入常规伤害判定", () => {
  const s=duel(459,13,550),[u,v]=s.sim.units;
  s.advance(2);
  assert.equal(s.sim.shots.length,1);
  // A second launcher at the same point, with the same flight phase.
  const second=s.add({...place("pair",459),weaponsOff:false});
  const other=structuredClone(s.sim.shots[0]);
  other.from=second.id;
  s.sim.shots.push(other);
  s.advance(4.5);
  const hits=s.sim.events.filter(e=>e.kind==="intercept"||e.kind==="hit"||e.kind==="bounce");
  assert.equal(hits[0].kind,"intercept");
  assert.equal(hits[0].to,u.id);
  assert.equal(hits[1].who,second.id);
  assert.equal(v.aps.count,3);
  assert.ok(v.hp<v.card.hp);
});

test("沙盘照射命令拒绝越界和旧实例，检查点恢复指示目标", () => {
  const marks=[[51,50,"own"],[235,550,"enemy"]].map(([unitId,x,color],i)=>
    ({id:String(i),type:"unit",map:"test",unitId,color,pts:[[x,50]]}));
  const w=createSandbox({map:"test",hf:flat,grid,cards,marks:()=>marks,
    garrisonAt:()=>null,route:()=>assert.fail()});
  const [u,v]=w.session.field;
  assert.ok(!w.designate(u,[-1,0]));
  assert.ok(w.designate(u,v));
  const saved=w.checkpoint();
  assert.ok(w.designate(u,null));
  saved.restore();
  assert.deepEqual(w.session.field[0].designation,{id:"1"});
  assert.ok(!w.designate(u,v));
  assert.ok(w.designate(w.session.field[0],[200,100]));
});
