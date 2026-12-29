import { test } from "node:test";
import assert from "node:assert/strict";
import { arrange } from "./manifest.ts";
import { checkCargo } from "./transport.ts";

const bus={id:235, seats:8}, squad={id:122, roster:Array(4)}, large={id:57, roster:Array(6)};
const pick=card=>({card});
const groups=picks=>arrange(picks).map(({order})=>[order.card.id,...order.passengers.map(c=>c.id)]);

test("三辆空车轮流上人，增删车辆后按原始点选重新分配",()=>{
  const picks=[bus,bus,bus,squad,squad,squad,squad].map(pick);
  assert.deepEqual(groups(picks),[[235,122,122],[235,122],[235,122]]);
  picks.shift();
  assert.deepEqual(groups(picks),[[235,122,122],[235,122,122]]);
  picks.shift();
  assert.deepEqual(groups(picks),[[235,122,122],[122],[122]]);
  picks.push(pick(bus),pick(bus),pick(bus));
  assert.deepEqual(groups(picks),Array(4).fill([235,122]));
  picks.pop();
  assert.deepEqual(groups(picks),[[235,122,122],[235,122],[235,122]]);
  assert.ok(picks.every(p=>!p.passengers));
});

test("先点步兵也能上车，跳过容量不足的车，不拆班，落单的步兵单独行军",()=>{
  const small={id:1,seats:4}, gun={id:12};
  const picks=[large,small,gun,bus,large,squad].map(pick);
  assert.deepEqual(groups(picks),[[1,122],[12],[235,57],[57]]);
  assert.equal(arrange(picks)[3].source,picks[4]);
  assert.deepEqual(groups([squad,bus,squad,bus,squad].map(pick)),[[235,122,122],[235,122]]);
  assert.deepEqual(groups([squad,squad].map(pick)),[[122],[122]]);
});

test("多用途车先安排座位，再按剩余载重补货，撤一队后自动回填",()=>{
  const truck={id:52,seats:14,freightCapacity:1000};
  const picks=[{card:truck,fill:true},pick(squad),pick(squad),pick(squad)];
  let rows=arrange(picks);
  assert.equal(rows.length,2);
  assert.equal(rows[0].order.freight,0);
  assert.equal(rows[0].order.passengers.length,2);
  picks.splice(1,2);
  rows=arrange(picks);
  const {card,passengers,freight}=rows[0].order;
  assert.equal(freight,500);
  assert.equal(passengers.length,1);
  checkCargo(card,passengers,freight);
});
