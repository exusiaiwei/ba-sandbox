import { test } from "node:test";
import assert from "node:assert/strict";
import { HeightField } from "../src/heightfield.ts";
import { cards } from "./fixtures.mjs";
import { createSession } from "./session.ts";
import { command } from "./engine/engagement.ts";
import { canCommand, observed, spotted } from "./perspective.ts";

function map() {
  const grid = { w: 3600, h: 12, px: 1 }, n = grid.w * grid.h;
  return new HeightField({
    info: { size: [grid.w, grid.h], height: grid, landcover: grid },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  });
}
const place = (id, team, x, type) => ({
  id, team, pos:[x,6], heading:Math.PI/2, card:cards.get(type),
});
const ids = (s, side) => observed(s,side).units.map(u => u.id);

test("开局选边不推进时间、不建立锁定，双方独立发现敌军和补给", () => {
  const s = createSession(map(),[place("blue","A",100,51),place("red","B",1150,235)],undefined,{
    depots: [{ id:"red-supply",team:"B",pos:[1100,6],points:100,radius:75 }],
  });
  const [a,b] = s.field;
  assert.ok(canCommand("all",a) && canCommand("all",b));
  assert.ok(canCommand("A",a) && !canCommand("A",b));
  assert.ok(canCommand("B",b) && !canCommand("B",a));
  assert.deepEqual(ids(s,"A"),["blue","red"]);
  assert.deepEqual(ids(s,"B"),["red"]);
  assert.equal(observed(s,"A").depots.length,1);
  assert.equal(s.sim.time,0);
  assert.equal(s.sim.events.length,0);
  assert.ok(s.field.every(u=>!u.seen && !u.lock));
  a.weaponsOff=b.weaponsOff=true;
  s.advance(.05);
  assert.ok(b.seen && !a.seen);
  const saved = s.checkpoint();
  s.houses.smoke.push({x:600,y:6,r:35,end:.5});
  s.advance(.2);
  assert.deepEqual(ids(s,"A"),["blue"]);
  assert.deepEqual(ids(s,"all"),["blue","red"]);
  assert.equal(observed(s,"A").depots.length,0);
  assert.equal(observed(s,"B").depots.length,1);
  assert.ok(!b.seen);
  s.advance(.4);
  assert.deepEqual(ids(s,"A"),["blue","red"]);
  saved.restore();
  assert.deepEqual(ids(s,"B"),["red"]);
  assert.deepEqual(ids(s,"A"),["blue","red"]);
});

test("中立视角不会给 Su-25T 开视野，普通飞越和自由空战都要友军发现地面目标", () => {
  for (const freeAir of [false,true]) for (const scout of [false,true]) {
    const s = createSession(map(),[place("plane","A",100,374),place("tank","B",1500,235),
      ...scout ? [place("observer","A",1200,51)] : []],undefined,{freeAir});
    const [u,v,a] = s.field;
    v.weaponsOff=true;
    if(a) a.weaponsOff=true;
    command(u,{kind:"move",path:[u.pos,[3300,6]]});
    assert.ok(ids(s,"all").includes("tank"));
    assert.equal(ids(s,"A").includes("tank"),scout);
    assert.equal(spotted(s,v),scout);
    for(let i=0;i<55;i++){
      s.advance(.2);
      assert.equal(ids(s,"A").includes("tank"),!!v.hp && v.seen);
      assert.ok(ids(s,"all").includes("plane"));
    }
    const fired = new Set(s.sim.events.filter(e=>e.kind==="fire" && e.who===u.id).map(e=>e.ammo));
    assert.deepEqual(fired,new Set(scout ? ["Kh-29TD","Vikhr","30x165mm"] : []));
    assert.equal(u.order.kind,"move");
  }
});
