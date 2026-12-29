import { test } from "node:test";
import assert from "node:assert/strict";
import { crowdedNames } from "./air-labels.ts";

const plate = (x, y) => ({x, y, width:70, selected:false, muted:false});
function frame(...plates) {
  const muted = crowdedNames(plates);
  for (const p of plates) p.muted = muted.has(p);
  return plates.map(p => p.muted);
}

test("交叉只影响名称，选中飞机的剪影和名字不会被挤走", () => {
  const a=plate(320,400), b=plate(335,400);
  assert.deepEqual(frame(a,b),[false,true]);
  b.selected=true;
  assert.deepEqual(frame(a,b),[true,false]);
  b.selected=false;
  assert.deepEqual(frame(a,b),[true,false]);
  assert.deepEqual([a.x,a.y,b.x,b.y],[320,400,335,400]);
  assert.deepEqual(frame(a),[false]);
});

test("在碰撞边缘往返不会反复切换名称", () => {
  const a=plate(0,0), b=plate(0,0);
  for (const x of [65,71,68,72,70,75]) {
    b.x=x;
    assert.deepEqual(frame(a,b),[false,true]);
  }
  b.x=80;
  assert.deepEqual(frame(a,b),[false,false]);
  b.x=73;
  assert.deepEqual(frame(a,b),[false,false]);
});

test("另一架飞机穿过文字时优先保留剪影，选择可显示名字", () => {
  const a=plate(0,0), b=plate(0,23);
  assert.deepEqual(frame(a,b),[true,false]);
  a.selected=true;
  assert.deepEqual(frame(a,b),[false,false]);
});

test("密集编队保留稳定的名称，已有编队不因新单位入场重新排序", () => {
  const group=Array.from({length:36},(_,i)=>plate(0,i%2));
  const initial=frame(...group);
  assert.equal(initial.filter(m=>!m).length,1);
  for (let i=0;i<10;i++) assert.deepEqual(frame(...group),initial);
  assert.deepEqual(frame(...group,plate(550,0)),[...initial,false]);
  assert.equal(frame(...group.slice(1)).filter(m=>!m).length,1);
});
