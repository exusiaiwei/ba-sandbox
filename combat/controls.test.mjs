import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { arm, fireControl } from "./engine/engagement.ts";
import { ability } from "./commands.ts";
import { createSession } from "./session.ts";
import { acceptsAbility, commandTiles, payloads } from "./controls.ts";
import { stamp, Playback } from "./time.ts";
import { capacity, checkCargo } from "./transport.ts";
import { createSandbox } from "./sandbox.ts";

const flat = { ground: () => 0, cover: () => 0 };
function formation(...ids) {
  const s = createSession(flat, ids.map((id,i)=>({
    id: "unit-"+i, card: cards.get(id), team:"A", pos:[50+i*3,50], heading:0,
  })));
  const tiles = () => commandTiles(s, {units:s.field});
  return {s, tiles, at: key => tiles().find(t=>t.key===key)};
}

test("mission menu follows ammo, mount toggles and master fire control", () => {
  const {s,at} = formation(162);
  const [gun] = s.field;
  assert.deepEqual(payloads(s.field).sort(), ["guided","smoke"]);
  assert.equal(at("T").disabled,false);
  const index = gun.card.guns.findIndex(g=>g.artillery?.ammo==="guided");
  gun.ammo[index] = 0;
  assert.deepEqual(payloads(s.field), ["smoke"]);
  const smoke = gun.card.guns.find(g=>g.artillery?.ammo==="smoke");
  arm(gun,smoke.weaponId,false);
  assert.ok(at("T").disabled);
  arm(gun,smoke.weaponId,true);
  fireControl(gun,true);
  assert.ok(at("T").disabled && at("G").disabled && at("K").danger);
});

test("laser observers keep a distinct boarding command and real passenger count gates U", async () => {
  const {s,at,tiles} = formation(51,235,122,162);
  assert.equal(at("L").icon,"laser");
  assert.equal(at("Y").icon,"load");
  assert.equal(at("T").icon,"fireMission");
  assert.equal(new Set(tiles().map(t=>t.key)).size,tiles().length);
  assert.ok(at("U").disabled);
  const [,carrier,infantry] = s.field;
  await s.transport.board(infantry,carrier);
  assert.equal(at("U").disabled,false);
  await s.unloadAt(carrier,"here");
  assert.ok(at("U").disabled);
});

test("smoke stock follows simulation state and reset", () => {
  const {s,at} = formation(22);
  const stock = at("X").count;
  assert.ok(stock>0);
  assert.ok(ability(s.field[0],"KeyX",s.sim.time,s.houses));
  assert.equal(at("X").count,stock-1);
  assert.ok(at("X").disabled);
  s.reset();
  assert.equal(at("X").count,stock);
  assert.ok(!at("X").disabled);
});

test("shared keys target only the ability displayed for a mixed selection", () => {
  const {s,at} = formation(22,7);
  const [vehicle,heli] = s.field;
  assert.equal(at("V").icon,"altUp");
  assert.equal(acceptsAbility(vehicle,"altUp"),false);
  assert.equal(acceptsAbility(heli,"altUp"),true);
  assert.equal(acceptsAbility(vehicle,"flares"),false);
  assert.equal(acceptsAbility(heli,"smoke"),false);
  assert.equal(acceptsAbility(vehicle,"smoke"),true);
  assert.equal(at("X").icon,heli.cm?"flares":"smoke");
});

test("推演时钟跨整分进位，单步显示 50 毫秒，不提前进位", () => {
  assert.deepEqual(stamp(59.95), {main:"00:59",sub:".95"});
  assert.deepEqual(stamp(60), {main:"01:00",sub:".00"});
  assert.deepEqual(stamp(3600.05), {main:"01:00:00",sub:".05"});
});
test("慢帧不丢秒，暂停不追时，切换倍速按两段时间推进", () => {
  const clock=new Playback();
  clock.start(100);
  assert.equal(clock.elapsed(95),0);
  assert.equal(clock.elapsed(1750),1.65);
  clock.speed=2;
  assert.equal(clock.stop(2000),.5);
  assert.equal(clock.elapsed(5400),0);
  clock.start(8000);
  assert.equal(clock.elapsed(8250),.5);
});
test("开局配载能修改、卸下并随保存点恢复，不能覆盖玩家手动登车的小队", async () => {
  const {s}=formation(235,122);
  const [v,squad]=s.field, team=cards.get(122);
  s.outfit(v,[team,team]);
  assert.equal(s.transport.space(v).used,8);
  assert.equal(s.field.length,2);
  assert.throws(()=>s.outfit(v,[team,team,team]),/座位/);
  assert.equal(s.transport.space(v).used,8);
  const start=s.checkpoint();
  s.outfit(v,[team]);
  await s.transport.board(squad,v);
  assert.ok(!s.canOutfit(v));
  assert.throws(()=>s.outfit(v,[]));
  start.restore();
  assert.equal(s.transport.space(s.field[0]).used,8);
  s.advance(.05);
  assert.throws(()=>s.outfit(s.field[0],[]));
  await s.unloadAt(s.field[0],"here");
  assert.equal(s.field.length,4);
});
test("配载与增援共用座位和载重检查，有限经济下禁止免费加人", () => {
  const truck={...cards.get(235), freightCapacity:750};
  const passenger=cards.get(122);
  assert.deepEqual(capacity(truck,[passenger]),{used:4,total:6,remaining:2,freight:250});
  checkCargo(truck,[passenger],250);
  assert.throws(()=>checkCargo(truck,[passenger],251));
  assert.throws(()=>checkCargo(truck,[truck],0));
  const s=createSession(flat,[{id:"v",team:"A",card:truck,heading:0,pos:[50,50]}],undefined,{economy:{A:{}}});
  assert.throws(()=>s.outfit(s.field[0],[passenger]));
});
test("首次开始前的保存点等待在途寻路，回退后载员和到点下车命令仍在", async () => {
  const grid={px:1,w:400,h:200,cells:new Uint8Array(80000)};
  let done;
  const w=createSandbox({map:"demo",hf:flat,grid,cards,marks:()=>[],garrisonAt:()=>null,
    spawns:[{unit:"ground",team:0,p:[30,50]}],route:(_,a,b)=>new Promise(resolve=>{done=()=>resolve({path:[a,b]})})});
  const result=w.reinforceAt("A",[70,50],{card:cards.get(235),passengers:[cards.get(122)],drop:"unload"});
  const opening=w.settled().then(()=>w.checkpoint());
  done();
  const saved=await opening;
  await result;
  assert.equal(w.session.reinforcements.pending.size,1);
  w.session.advance(20);
  assert.equal(w.session.field.length,2);
  saved.restore();
  w.session.advance(2.5);
  const carrier=w.session.field[0];
  assert.equal(w.session.transport.passengers(carrier).length,1);
  assert.equal(carrier.order.onArrival,"unload");
});

test("雷达先启动后生效，关机时立即失效，时间回退保留开机进度", async () => {
  const { rangeFor } = await import("./guidance.ts");
  const {s,at} = formation(12);
  const u = s.field[0];
  const gun = { radarOnly:true, lowRange:1000, range:900, targets:8 };
  const toggle = () => ability(s.field[0],"KeyZ",s.sim.time,s.houses);
  const range = () => rangeFor(gun,s.field[0],{air:{}});
  assert.equal(u.card.radar.delay,5);
  assert.ok(toggle());
  assert.equal(u.radar,false);
  assert.equal(range(),0);
  assert.ok(at("Z").disabled && !at("Z").active);
  s.advance(2.5);
  const saved = s.checkpoint();
  assert.equal(at("Z").remaining,2.5);
  s.advance(2.45);
  assert.equal(range(),0);
  assert.equal(toggle(),false);
  s.advance(.05);
  assert.equal(range(),1250);
  assert.ok(at("Z").active && !at("Z").disabled);
  assert.ok(toggle());
  assert.equal(range(),0);
  assert.equal(at("Z").label,"雷达冷却中");
  s.advance(4.95);
  assert.equal(toggle(),false);
  s.advance(.05);
  assert.ok(toggle());
  saved.restore();
  assert.equal(range(),0);
  assert.equal(at("Z").remaining,2.5);
  s.advance(2.5);
  assert.equal(range(),1250);
});

test("固定雷达开机后开始移动会关闭，移动雷达继续工作", async () => {
  const {s} = formation(94,12);
  for (const u of s.field) assert.ok(ability(u,"KeyZ",0,s.houses));
  s.advance(5);
  for (const u of s.field) {
    assert.equal(u.radar,true);
    await s.plans.issue(u,[150,50],"move",false);
  }
  s.advance(.05);
  const [fixed,mobile] = s.field;
  assert.equal(fixed.radar,false);
  assert.equal(fixed.radarReady,s.sim.time+5);
  assert.ok(mobile.radar);
});

test("返回基地对步兵、车辆、直升机、固定翼与混编都可用，保留倒车和装卸指令", () => {
  for (const ids of [[122],[22],[235],[7],[283],[122,235,7,283]]) {
    const {at,tiles}=formation(...ids);
    assert.equal(at("B").icon,"backToBase");
    assert.equal(at("B").label,"返回基地");
    assert.ok(!at("B").disabled && !at("B").help.includes("固定翼"));
    assert.equal(tiles().filter(t=>t.key==="B").length,1);
    if (ids.length===1) assert.ok(tiles().length<=12);
    if (ids.includes(22) || ids.includes(235)) assert.equal(at("R").icon,"reverse");
    if (ids.includes(235)) {
      assert.equal(at("L").icon,"load");
      assert.equal(at("U").icon,"unload");
    }
  }
});
