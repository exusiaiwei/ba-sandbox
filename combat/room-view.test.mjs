import test from "node:test";
import assert from "node:assert/strict";
import { RoomGroups, RoomTracks, fieldOrder, orderDestination, selectFriendly } from "./room-view-state.ts";

const unit = (id, team, x, heading = 0, altitude = 0) => ({
  id, team, unitId: 57, pos: [x, 30], heading, altitude, hp: 100, maxHp: 100,
});
const frame = (tick, units, paused = false) => ({ tick, time: tick / 10, paused, units, events: [] });
const roster = units => new Map(units.map(u => [u.id, u]));

test("同一席位的地面和空中单位仅在相邻可见快照内插值，朝向走短弧", () => {
  const tracks = new RoomTracks();
  const a = unit("a", "A", 30, Math.PI - .1, 100);
  const b = unit("a", "A", 40, -Math.PI + .1, 130);
  tracks.sync(frame(1, [a]), 120);
  tracks.sync(frame(2, [b]), 220);
  const mid = tracks.sample("a", 270);
  assert.deepEqual(mid.pos, [35, 30]);
  assert.equal(mid.altitude, 115);
  assert.ok(Math.abs(mid.heading - Math.PI) < 1e-8);
  assert.deepEqual(tracks.sample("a", 490).pos, [40, 30]);
  assert.ok(!tracks.moving(491));
  assert.deepEqual(a.pos, [30, 30]);
  assert.deepEqual(b.pos, [40, 30]);
});

test("丢失目标立即消失，重现、暂停、长卡顿和更换身份时均不跨段补帧", () => {
  const tracks = new RoomTracks();
  const seen = unit("b", "B", 20);
  tracks.sync(frame(0, [seen]), 0);
  tracks.sync(frame(1, []), 100);
  assert.equal(tracks.sample("b", 100), undefined);
  tracks.sync(frame(2, [unit("b", "B", 80)]), 200);
  assert.equal(tracks.sample("b", 200).pos[0], 80);
  tracks.sync(frame(3, [unit("b", "B", 90)], true), 300);
  assert.equal(tracks.sample("b", 300).pos[0], 90);
  assert.equal(tracks.sync(frame(3, [unit("b", "B", 90)]), 320), false);
  tracks.sync(frame(4, [seen]), 1600);
  assert.equal(tracks.sample("b", 1600).pos[0], 20);
  tracks.sync(frame(5, [unit("b", "A", 10)]), 1700);
  assert.equal(tracks.sample("b", 1700).pos[0], 10);
  tracks.sync(frame(6, [unit("b", "A", 10)]), 1800);
  assert.ok(!tracks.moving(1800));
  tracks.sync(frame(7, [{ ...seen, hp: 0 }]), 1900);
  assert.equal(tracks.sample("b", 1900), undefined);
});

test("两方点选、框选、Shift 增减只保留己方存活单位，单次命令最多 64 个", () => {
  for (const side of ["A", "B"]) {
    const other = side === "A" ? "B" : "A";
    const own = Array.from({ length: 68 }, (_, i) => unit("u" + i, side, i));
    const units = roster([...own, { ...unit("dead", side, 1), hp: 0 }, unit("enemy", other, 2)]);
    const current = new Set(["missing", "dead", "u0", "enemy"]);
    const selected = selectFriendly(side, units, current, ["u1", "enemy", "dead"], "extend");
    assert.deepEqual([...selected], ["u0", "u1"]);
    assert.deepEqual([...selectFriendly(side, units, selected, ["u0"], "toggle")], ["u1"]);
    assert.deepEqual([...selectFriendly(side, units, selected, units.keys(), "replace")], own.slice(0, 64).map(u => u.id));
    assert.deepEqual([...selectFriendly(side, units, selected, [], "replace")], []);
  }
});

test("普通移动、攻击移动和指定攻击相互区分，鼠标松开前丢失的目标或选择不得发令", () => {
  const units = roster([unit("fighter", "B", 1), unit("target", "A", 2)]);
  const ids = ["fighter"];
  const issue = (target, advance = false) => fieldOrder("B", units, new Set([...ids, "target"]), target, [4, 5], advance, true);
  assert.deepEqual(issue(), { ids, kind: "move", point: [4, 5], append: true });
  assert.deepEqual(issue(undefined, true), { ids, kind: "attackMove", point: [4, 5], append: true });
  assert.deepEqual(issue("target"), { ids, kind: "attack", target: "target", append: true });
  assert.equal(issue("fighter"), undefined);
  assert.equal(fieldOrder("B", units, new Set(ids), undefined, null, false, false), undefined);
  units.delete("target");
  assert.equal(issue("target"), undefined);
  units.delete("fighter");
  assert.equal(issue(), undefined);
});

test("Ctrl 编组和 Tab 子选限定本局己方，阵亡或转队后不得重新选中", () => {
  const units = roster([unit("a", "A", 0), unit("b", "A", 1), unit("c", "A", 2), unit("d", "B", 3)]);
  const ids = new Set(["a", "b", "c"]);
  const groups = new RoomGroups("A", units);
  groups.save(1, new Set(units.keys()));
  assert.deepEqual(groups.recall(1), ids);
  assert.equal(groups.recall(2), undefined);
  const a = groups.tab(ids);
  assert.deepEqual([...a], ["a"]);
  assert.deepEqual([...groups.tab(a)], ["b"]);
  assert.deepEqual([...groups.tab(a, true)], [...ids]);
  assert.deepEqual([...groups.tab(ids, true)], ["c"]);
  units.delete("b");
  assert.deepEqual([...groups.tab(a)], ["c"]);
  units.get("c").team = "B";
  assert.deepEqual([...groups.recall(1)], ["a"]);
  assert.equal(groups.tab(a), undefined);
  const next = new RoomGroups("A", units);
  assert.equal(next.recall(1), undefined);
});

test("只回显己方移动与当前可见攻击目标，丢失目标立即断线，不使用遗留坐标", () => {
  const mine = unit("a", "A", 1);
  const other = unit("b", "B", 9);
  const all = roster([mine, other]);
  for (const kind of ["move", "attackMove"]) {
    mine.order = { kind, point: [4, 9] };
    assert.deepEqual(orderDestination(mine, "A", all), [4, 9]);
    assert.equal(orderDestination(mine, "B", all), undefined);
  }
  mine.order = { kind: "attack", point: [90, 90], target: "b" };
  assert.deepEqual(orderDestination(mine, "A", all), other.pos);
  all.delete("b");
  assert.equal(orderDestination(mine, "A", all), undefined);
  mine.order.target = "a";
  assert.equal(orderDestination(mine, "A", all), undefined);
  mine.order = { kind: "attack" };
  assert.equal(orderDestination(mine, "A", all), undefined);
});

test("跟随端按收帧间隔平滑，重复的本地 UI 更新不打断移动，暂停与换视角立刻对齐", () => {
  const tracks = new RoomTracks();
  const pose = (tick,x,paused) => frame(tick,[unit("a","A",x)],paused);
  tracks.sync(pose(0,0),0);
  tracks.sync(pose(4,40),100);
  assert.equal(tracks.sample("a",150).pos[0],20);
  tracks.sync(pose(4,40),150);
  assert.equal(tracks.sample("a",175).pos[0],30);
  tracks.sync(pose(4,40,true),180);
  assert.equal(tracks.sample("a",180).pos[0],40);
  tracks.sync(pose(5,70),280,true);
  assert.equal(tracks.sample("a",280).pos[0],70);
  tracks.sync(pose(1,10),380);
  assert.equal(tracks.sample("a",380).pos[0],10);
  assert.equal(tracks.moving(380),false);
});

test("进出建筑时交还驻楼排布，不让同楼的并排兵模滑回地面", () => {
  const tracks = new RoomTracks();
  const walk = x => unit("walk","A",x);
  const squad = x => unit("squad","B",x);
  tracks.sync(frame(1,[walk(0),squad(0)]),100);
  tracks.sync(frame(2,[walk(10),{...squad(10),roof:4}]),200);
  assert.equal(tracks.sample("squad",250).pos[0],10);
  assert.equal(tracks.sample("walk",250).pos[0],5);
  tracks.sync(frame(3,[walk(20),squad(30)]),300);
  assert.equal(tracks.sample("squad",310).pos[0],30);
  assert.equal(tracks.sample("walk",350).pos[0],15);
});
