import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { createSession } from "./session.ts";
import { installDrillAgent } from "./drill-agent.ts";
import { executeDrillOrder } from "./drill-orders.ts";

test("控制器沿用推演指令、单方观察和回执，切换操控方和退房立即生效", async t => {
  const hf={W:9000,H:9000,ground:()=>0,cover:()=>0,lineOfSight:()=>({visible:false}),inside:()=>true};
  const session=createSession(hf,["A","B"].map((team,i)=>({
    id:team,team,card:cards.get(425),pos:[3000+3000*i,4000],heading:0,
  })));
  session.sim.time=.1;
  const [blue,red]=session.field;
  const requests=[];
  const world={hf,session,reinforceBatchAt:async(team,point)=>requests.push([team,point]),cards};
  const shared={current:()=>true,channel:{state:{id:"match",map:"test"}}};
  const stop=new AbortController();
  const hooks=new Set();
  const previous=globalThis.window;
  const sb={};
  globalThis.window={sb};
  t.after(()=>{ if (previous) globalThis.window=previous; else delete globalThis.window; });
  let role="watch";
  installDrillAgent(world,shared,()=>role,(o,signal)=>executeDrillOrder(world,o,role,signal),
    stop.signal,fn=>{hooks.add(fn);return ()=>hooks.delete(fn);});
  const player=sb.player;
  assert.equal(player.observe(),undefined);
  assert.equal((await player.issue({kind:"stop",ids:["B"]})).ok,false);
  role="B";
  const first=player.observe();
  assert.deepEqual(first.units.map(u=>u.id),["B"]);
  first.units[0].pos[0]=0;
  assert.equal(red.pos[0],6000);
  assert.equal((await player.issue({kind:"attack",ids:["B"],target:"A"})).ok,false);
  blue.seen=true;
  const updates=[];
  const off=player.subscribe(frame=>updates.push(frame));
  assert.equal(updates[0].units.length,2);
  assert.equal((await player.issue({kind:"weaponsOff",ids:["A"],enabled:true})).ok,false);
  assert.equal((await player.issue({kind:"weaponsOff",ids:["B"],enabled:true})).ok,true);
  assert.equal(red.weaponsOff,true);
  const order={kind:"reinforce",request:"batch-1",point:[3000,3500],purchases:[{unitId:425}]};
  assert.equal((await player.issue(order)).ok,true);
  assert.deepEqual(requests,[["B",order.point]]);
  assert.deepEqual(updates.at(-1).receipts,[{request:"batch-1",ok:true}]);
  role="A";
  assert.deepEqual(player.observe().receipts,[]);
  off();
  stop.abort();
  assert.equal(hooks.size,0);
  assert.equal(sb.player,undefined);
  assert.equal(player.observe(),undefined);
  assert.equal((await player.issue({kind:"stop",ids:["A"]})).ok,false);
});
