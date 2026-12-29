import { test } from "node:test";
import assert from "node:assert/strict";
import { cards } from "./fixtures.mjs";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { HeightField } from "../src/heightfield.ts";
import { makeGrid, snapPoint } from "../src/navigation.ts";
import { decodeGraphs, GraphNavigator } from "../src/game-navigation.ts";
import { entryCosts } from "./spawns.ts";
import { command } from "./engine/engagement.ts";
import { Planner } from "./engine/drill-orders.ts";
import { ability, assault, doubleClick, dragFacing, fireGate, groundGuns, modes } from "./commands.ts";
import { sampleMap, createSession, deployment, example } from "./session.ts";


test("deployment uses a detached pair of positions and preserves ids, sides and facing", () => {
  const grid = { w: 50, h: 50, px: 1, cells: new Uint8Array(2500) };
  const m = { id: "blue", type: "unit", pts: [[20, 20]], yaw: .8, color: "own", unitId: 57 };
  const { start, skipped } = deployment([m, { ...m, id: "red", color: "enemy", unitId: 60 },
    { ...m, id: "neutral", color: "neutral" }, { ...m, id: "custom", mods: { 3: 4 } },
    { ...m, id: "in house", roof: 8 }, { ...m, id: "unknown", unitId: -1 },
    { ...m, id: "outside", pts: [[0, 100]] }, { ...m, type: "ring" }],
    cards, grid);
  assert.deepEqual(start.map(u => [u.id, u.team, u.heading]), [["blue", "A", -.8], ["red", "B", -.8]]);
  assert.deepEqual(skipped, ["neutral", "custom", "in house", "unknown", "outside"]);
  start[0].pos[0] = 4;
  assert.equal(m.pts[0][0], 20);
  assert.equal(start[1].pos[0], 20);
});

async function loadMap(slug) {
  const file = name => readFileSync(new URL(`../public/maps/${slug}/${name}`, import.meta.url));
  const info = JSON.parse(file("map.json"));
  const rgb = await sharp(file("height.png")).removeAlpha().raw().toBuffer();
  const landcover = await sharp(file("landcover.png")).extractChannel(0).raw().toBuffer();
  const height = new Float32Array(landcover.length), building = new Float32Array(height.length);
  for (let i = 0; i < height.length; i++) {
    height[i] = info.height.base + (rgb[3 * i] * 256 + rgb[3 * i + 1]) / 100;
    building[i] = rgb[3 * i + 2] / 4;
  }
  const roadPatches = new Uint32Array(Uint8Array.from(file("roads.bin")).buffer);
  const grid = makeGrid(info.landcover, landcover, building, roadPatches);
  const hf = new HeightField({ info, height, building, landcover, roadPatches });
  const graphs = decodeGraphs(Uint8Array.from(gunzipSync(file("navigation.bin"))).buffer, slug, grid);
  return { info, grid, hf, main: graphs.main, nav: new GraphNavigator(grid, graphs) };
}

test("冷港 B 方远端增援按原生路网选入口，不能把未搜完的路线判成不可达", async () => {
  const { info, hf, main, nav } = await loadMap("cold-harbor");
  const starts = info.spawns.filter(s => s.team === 1 && s.unit === "ground").map(s => s.p);
  for (const [label, expected] of [["Bravo", 0], ["Echo", 1]]) {
    const goal = info.caps.find(cap => cap.label === label).c;
    const costs = entryCosts(main, starts, goal);
    assert.ok(costs.every(Number.isFinite), label);
    assert.equal(costs.indexOf(Math.min(...costs)), expected, label);
    const start = starts[expected], height = hf.ground(...start);
    const route = nav.route(start, goal, "fast", cards.get(235).speed, undefined, height - hf.ground(...goal), height);
    assert.equal(route.source, "roads");
    assert.deepEqual(route.path[0], start);
    assert.deepEqual(route.path.at(-1), goal);
  }
});

test("peninsula exercise supports live intervention, deterministic reset and fixed steps", async () => {
  const { grid, hf, nav } = await loadMap(sampleMap);
  const start = await example(cards, grid, async (u, a, end) => {
    const b = snapPoint(end, grid, 18), ground = hf.ground(...a);
    return nav.route(a, b, "move", u.card.speed, undefined, ground - hf.ground(...b), ground);
  });
  assert.equal(start.length, 6);
  const snapshot = structuredClone(start);
  const session = createSession(hf, start);
  session.advance(15);
  const events = session.sim.events;
  assert.equal(session.sim.units[1].hp, 0, "Stryker lost on the original route");
  for (const kind of ["fire", "hit", "kill"]) assert.ok(events.some(e => e.kind === kind), kind);
  session.reset();
  assert.equal(session.sim.time, 0);
  assert.equal(session.sim.events.length, 0);
  for (let i = 0; i < 15; i++) session.advance(1);
  assert.deepEqual(session.sim.events, events);
  session.reset();
  session.advance(4);
  command(session.sim.units[1]);
  session.advance(11);
  assert.ok(session.sim.units[1].hp > 0, "Stryker survives after stopping at 4s");
  assert.notDeepEqual(session.sim.events, events);
  assert.deepEqual(start, snapshot);
});

function block(wall = false) {
  const size = { w: 200, h: 100, px: 1 };
  const height = new Float32Array(20000), building = new Float32Array(20000), landcover = new Uint8Array(20000);
  for (let y = 40; y < 60; y++) {
    for (let x = 35; x < 65; x++) building[y * 200 + x] = 21;
    if (wall) building[y * 200 + 90] = 30;
  }
  const hf = new HeightField({ info: { size: [200, 100], height: size, landcover: size }, height, building, landcover });
  const grid = makeGrid(size, landcover, building, []);
  const b = { idx: 42, x: 50, y: 50, standH: 21, canEnterNow: true, eye: 9, cap: 12,
    footprints: [{ wx: 50, wz: 50, hx: 15, hz: 10, c: 1, s: 0, shape: "box" }] };
  const mark = { id: "in", type: "unit", pts: [[50, 50]], yaw: -Math.PI / 2, color: "own", unitId: 57, roof: 21 };
  const outside = { ...mark, id: "out", pts: [[10, 50]], roof: undefined };
  const red = { ...outside, id: "enemy", color: "enemy", unitId: 60, pts: [[150, 50]], yaw: Math.PI / 2 };
  const deploy = marks => deployment(marks, cards, grid, ([x]) => Math.abs(x - b.x) <= 15 ? b : null);
  return { hf, grid, b, mark, outside, red, deploy };
}

test("驻楼按沙盘实例恢复，使用实际观察点，双向豁免本楼，不能射穿邻楼", () => {
  for (const wall of [false, true]) {
    const { hf, b, mark, red, deploy } = block(wall);
    const { start } = deploy([mark, red]);
    const s = createSession(hf, start);
    const [blue, enemy] = s.sim.units;
    const { terrain } = s.houses;
    assert.equal(s.houses.current(blue).standH, 21);
    assert.deepEqual(blue.pos, [50, 50]);
    assert.equal(hf.lineOfSight(blue.pos, enemy.pos, b.eye, 2).physicalVisible, false);
    for (const [a, z] of [[blue, enemy], [enemy, blue]]) {
      assert.equal(terrain.lineOfSight(a.pos, z.pos, 2, 2).physicalVisible, !wall);
    }
    const heights = [];
    for (let i = 0; i < 120; i++) {
      s.advance(.05);
      for (const shot of s.sim.shots) if (shot.from === blue.id) heights.push(shot.altitude);
    }
    if (!wall) {
      assert.ok(heights.length && heights.every(h => h === b.eye));
      assert.ok(s.sim.events.some(e => e.kind === "hit"));
    } else assert.equal(s.sim.events.some(e => e.kind === "fire"), false);
  }
});

test("进楼命令在楼外落点完成，支持取消、出楼、复位，不改原部署", async () => {
  const { hf, grid, b, mark, outside, deploy } = block();
  const { start } = deploy([mark, outside]);
  const snapshot = structuredClone(start);
  const s = createSession(hf, start), h = s.houses;
  const route = h.route(grid, async (_, a, z) => ({ path: [a, z] }));
  const u = s.sim.units[1];
  async function move(to) {
    const { path } = await route(u, u.pos, to, false);
    assert.ok(path.every(p => snapPoint(p, grid, 0)));
    command(u, { path, kind: "move" });
  }
  await move(h.target(b));
  s.advance(1);
  assert.equal(h.current(u), undefined);
  assert.equal(h.destination(u).idx, b.idx);
  command(u);
  s.advance(8);
  assert.equal(h.current(u), undefined);
  await move(h.target(b));
  s.advance(8);
  assert.equal(h.current(u).idx, b.idx);
  assert.equal(h.count(s.sim.units, b), 12);
  await move([10, 50]);
  assert.equal(h.exitProgress(u), 0);
  s.advance(2.95);
  assert.equal(h.current(u).idx, b.idx);
  assert.equal(h.count(s.sim.units, b), 12);
  assert.deepEqual(u.pos, [50, 50]);
  assert.ok(Math.abs(h.exitProgress(u) - 2.95 / 3) < 1e-8);
  const door = u.order.path[0];
  s.advance(.05);
  assert.equal(h.current(u), undefined);
  assert.equal(h.exitProgress(u), undefined);
  assert.deepEqual(u.pos, door);
  assert.ok(u.pos[0] < 35);
  s.advance(9);
  assert.deepEqual(u.pos, [10, 50]);
  assert.equal(h.count(s.sim.units, b), 6);
  s.reset();
  assert.ok(h.current(s.sim.units[0]));
  assert.equal(h.current(s.sim.units[1]), undefined);
  assert.deepEqual(start, snapshot);
});

test("Shift 排队进楼再出楼，到门口立即驻守，下一个时步才开始计时", async () => {
  const { hf, grid, b, outside, deploy } = block();
  const s = createSession(hf, deploy([outside]).start), h = s.houses, u = s.sim.units[0];
  const plans = new Planner(h.route(grid, async (_, a, z) => ({ path: [a, z] })), hf);
  const entry = await plans.issue(u, h.target(b), "move", false);
  await plans.issue(u, [10, 50], "move", true);
  for (let i = 0; i < 200 && !h.current(u); i++) {
    assert.equal(h.exitProgress(u), undefined);
    s.advance(.05);
  }
  assert.equal(h.current(u)?.idx, b.idx);
  assert.equal(h.exitProgress(u), 0);
  s.advance(2.95);
  assert.deepEqual(u.pos, [b.x, b.y]);
  s.advance(.05);
  assert.equal(h.current(u), undefined);
  assert.deepEqual(u.pos, entry.path.at(-1));
  s.advance(9);
  assert.deepEqual(u.pos, [10, 50]);
});

test("同楼各队独立计时，F 不加速，Z 只加速疾跑生效的那一段", () => {
  const { hf, b, mark, deploy } = block();
  const s = createSession(hf, deploy([mark, { ...mark, id: "second" }]).start);
  const [u, v] = s.sim.units, h = s.houses;
  const walk = { kind: "fast", path: [[34, 50], [10, 50]] };
  command(u, walk);
  command(v, walk);
  assert.ok(ability(u, "KeyZ", 0, h));
  s.advance(1.5);
  assert.ok(Math.abs(h.exitProgress(u) - .75) < 1e-8);
  assert.ok(Math.abs(h.exitProgress(v) - .5) < 1e-8);
  assert.ok(ability(v, "KeyZ", s.sim.time, h));
  s.advance(.45);
  assert.equal(h.count(s.sim.units, b), 12);
  s.advance(.05);
  assert.deepEqual(u.pos, walk.path[0]);
  assert.equal(h.count(s.sim.units, b), 6);
  s.advance(.45);
  assert.ok(h.current(v));
  s.advance(.05);
  assert.equal(h.current(v), undefined);
  assert.deepEqual(v.pos, walk.path[0]);
  s.reset();
  const w = s.sim.units[0];
  ability(w, "KeyZ", 0, h);
  s.advance(9);
  command(w, walk);
  s.advance(2.45);
  assert.ok(h.current(w));
  s.advance(.05);
  assert.equal(h.current(w), undefined);
});

test("改道沿用出楼进度，停止、原地攻击和强制射击立即取消，复位清空", async () => {
  const { hf, grid, mark, deploy } = block();
  const s = createSession(hf, deploy([mark]).start), h = s.houses, u = s.sim.units[0];
  const plans = new Planner(h.route(grid, async (_, a, z) => ({ path: [a, z] })), hf);
  const walk = () => plans.issue(u, [10, 50], "move", false);
  for (const cancel of [() => command(u),
    () => plans.issue(u, [100, 50], "attack", false, { stationary: true, focus: "enemy" }),
    () => plans.issue(u, [100, 50], "move", false, { force: { point: [100, 50], height: 1 } })]) {
    await walk();
    assert.equal(h.exitProgress(u), 0);
    s.advance(1);
    await cancel();
    assert.equal(h.exitProgress(u), undefined);
  }
  await walk();
  assert.equal(h.exitProgress(u), 0);
  s.advance(2);
  await plans.issue(u, [150, 50], "move", false);
  assert.ok(Math.abs(h.exitProgress(u) - 2 / 3) < 1e-8);
  s.advance(1);
  assert.equal(h.current(u), undefined);
  assert.ok(u.pos[0] >= 65);
  s.reset();
  command(s.sim.units[0], { kind: "move", path: [[34, 50], [10, 50]] });
  s.advance(1);
  s.reset();
  assert.equal(h.exitProgress(s.sim.units[0]), undefined);
  assert.ok(h.current(s.sim.units[0]));
});

test("残骸沿用较低射击点，同侧满员拒绝进入，异队可进楼争夺", async () => {
  const { hf, grid, b, mark, outside, deploy } = block();
  Object.assign(b, { destroyed: true, standH: 4, eye: 3, cap: 6 });
  const { start, skipped } = deploy([mark, { ...mark, id: "second" }, outside]);
  assert.deepEqual(skipped, ["second"]);
  const messages = [];
  const s = createSession(hf, start, m => messages.push(m));
  const [resident, u] = s.sim.units;
  const h = s.houses;
  assert.equal(h.terrain.ground(...resident.pos) + resident.card.height / 2, 3);
  const route = h.route(grid, async (_, a, z) => ({ path: [a, z] }));
  for (const team of ["A", "B"]) {
    u.team = team;
    const { path } = await route(u, u.pos, h.target(b), false);
    command(u, { path, kind: "move" });
    s.advance(7);
    if (team === "A") {
      assert.equal(h.current(u), undefined);
      assert.ok(u.pos[0] < 35);
    } else assert.equal(h.current(u)?.idx, b.idx);
  }
  assert.match(messages[0], /容量不足/);
  assert.equal(messages.length, 1);
  assert.ok(s.sim.infantry.contested(u));
  b.canEnterNow = false;
  const survivors = deploy([mark]);
  assert.deepEqual(survivors.skipped, []);
  assert.equal(survivors.start[0].building, undefined);
  assert.deepEqual(survivors.start[0].pos, snapPoint(mark.pts[0], grid));
});

const flat = {
  ground: () => 0, cover: () => 0,
  lineOfSight: () => ({ physicalVisible: true, visible: true, shootableWhenSpotted: true, requiredOptics: 0 }),
};
function duel(id, distance, { same = false, two = false, terrain = flat } = {}) {
  const b = { idx: 42, x: 50, y: 50, eye: 9, standH: 21, cap: 40, canEnterNow: true,
    footprints: [{ wx: 50, wz: 50, hx: 8, hz: 6, c: 1, s: 0, shape: "box" }] };
  const blue = { id: "blue", pos: [50, 50], team: "A", building: b, card: cards.get(57), heading: Math.PI / 2 };
  const red = { id: "red", pos: [50 + distance, 50], team: "B", card: cards.get(id),
    building: same ? b : undefined, heading: -Math.PI / 2 };
  return createSession(terrain, two ? [blue, red, { ...blue, id: "ally" }] : [blue, red]);
}

test("驻楼看射击点至车心的严格 10° 俯角，仰射、零向量和恰在界线上不触发", async () => {
  const { steepEnough } = await import("./infantry.ts");
  const limit = 40 * Math.tan(Math.PI / 18);
  assert.equal(steepEnough(limit, 40), false);
  assert.equal(steepEnough(limit + 1e-6, 40), true);
  assert.equal(steepEnough(0, 0), false);
  assert.equal(steepEnough(-8, 1), false);
  for (const [d, slope, face] of [[40, 0, 3], [50, 0, 0], [40, 2, 0], [50, -2, 3]]) {
    const s = duel(22, d, { terrain: { ...flat, ground: x => x > 50 ? slope : 0 } });
    s.advance(3);
    const hit = s.sim.events.find(e => e.to === "red" && e.ammo === "84mm HEAT" && e.kind === "hit");
    assert.equal(hit?.face, face);
    const armor = cards.get(22).armor[face][1];
    assert.ok(Math.abs(hit.damage - 8.5 * 450 ** 2 / (450 ** 2 + armor ** 2)) < 1e-6);
  }
});

test("顶甲标志随弹飞行，命中前改变高差也不会重算射击判定", () => {
  const s = duel(22, 40);
  s.advance(2.05);
  // Advance exactly to the frame in which the first AT4 is in flight.
  for (let i = 0; i < 10 && !s.sim.shots.some(a => a.gun.ammoId === 86); i++) s.advance(.05);
  const missile = s.sim.shots.find(a => a.gun.ammoId === 86);
  assert.equal(missile?.forcedTop, true);
  s.sim.infantry.building = () => undefined;
  s.advance(.3);
  assert.ok(s.sim.events.some(e => e.kind === "hit" && e.ammo === missile.gun.ammo && e.face === 3));
});

test("一楼两班共用一发预算，人数、恐慌和无视掩护分别计算", () => {
  const s = duel(122, 100, { two: true });
  const [v, u, ally] = s.sim.units, rules = s.sim.infantry;
  const [rifle, rocket] = u.card.guns;
  assert.ok(Math.abs(rules.cover(v, rifle) - .42 * .48) < 1e-8);
  assert.equal(rules.cover(v, rocket), 1);
  assert.ok(Math.abs(rules.cover(v, { ...rifle, ignoreCover: .5 }) - .71 * .74) < 1e-8);
  v.pressure = v.card.maxStress;
  assert.ok(Math.abs(rules.cover(v, rifle) - .42 * .70) < 1e-8);
  v.pressure = 0;
  rules.hitBuilding({ from: u.id, gun: { ...rifle, damage: 10 } }, v, v.pos);
  const expected = 10 * .42 * .48 * rifle.far ** 2 / (rifle.far ** 2 + v.card.uniform ** 2);
  assert.ok(Math.abs(v.hp + ally.hp - 60 + expected) < 1e-8);
  assert.ok(v.hp === 30 || ally.hp === 30);
  const solo = duel(122, 100).sim;
  assert.ok(Math.abs(solo.infantry.cover(solo.units[0], rifle) - .144) < 1e-8);
});

test("同楼仅近战，不用 MRO-Z 或 AT4，退敌后恢复普通开火", () => {
  const s = duel(122, 0, { same: true });
  const [blue, red] = s.sim.units;
  s.advance(.25);
  assert.equal(blue.hp, 30);
  s.advance(.05);
  assert.ok(blue.hp < 30 && red.hp < 20);
  assert.ok(Math.abs(30 - blue.hp - .48 * .3 * 1.2 * 15 ** 2 / (15 ** 2 + blue.card.uniform ** 2)) < 1e-6);
  s.advance(1.5);
  assert.ok(!s.sim.events.some(e => e.kind === "fire"));
  assert.equal(red.ammo[1], 8);
  assert.equal(blue.ammo[3], 5);
  assert.ok(red.ammo[0] < 240);
  command(red, { kind: "move", path: [[90, 50], [120, 50]] });
  const hp = red.hp;
  s.advance(2);
  assert.ok(s.sim.infantry.contested(blue));
  assert.ok(red.hp < hp);
  s.advance(1);
  assert.equal(s.sim.infantry.contested(blue), false);
  s.advance(3);
  assert.ok(s.sim.events.some(e => e.kind === "fire"));
});

test("MRO-Z 在楼外会真实开火，落点持续十秒，复位清空", () => {
  const s = duel(122, 100);
  const [blue, red] = s.sim.units;
  const g = red.card.guns.find(g => g.ammoId === 522);
  assert.equal(g.quantity, 8);
  assert.deepEqual(g.fire, { duration: 10, hp: 25, stress: 25 });
  s.advance(2.4);
  assert.ok(s.sim.events.some(e => e.kind === "fire" && e.ammo === g.ammo));
  assert.equal(s.sim.infantry.fires.length, 1);
  assert.ok(!s.sim.events.some(e => e.kind === "hit" && e.ammo === g.ammo));
  red.weaponsOff = blue.weaponsOff = true;
  assert.equal(g.noFalloff, true);
  const expected = 10 * 225 / (225 + blue.card.uniform ** 2);
  s.advance(10);
  assert.equal(s.sim.infantry.fires.length, 0);
  const hits = s.sim.events.filter(e => e.kind === "hit" && e.ammo === g.ammo);
  assert.equal(new Set(hits.map(e => e.time)).size, 20);
  assert.ok(Math.abs(hits.reduce((n, e) => n + e.damage, 0) - expected) < 1e-6);
  s.reset();
  s.advance(3);
  assert.ok(s.sim.infantry.fires.length);
  s.reset();
  assert.equal(s.sim.infantry.fires.length, 0);
});

test("火区按位置刷新，同楼不重复结算，进出半径立即影响下一跳", () => {
  const s = duel(122, 100, { two: true });
  const [v, u, ally] = s.sim.units;
  for (const unit of s.sim.units) unit.weaponsOff = true;
  const g = u.card.guns[1];
  s.sim.infantry.ignite({ from: u.id, gun: g }, [...v.pos]);
  s.advance(.5);
  const loss = .5 * 15 ** 2 / (15 ** 2 + v.card.uniform ** 2);
  assert.ok(Math.abs(60 - v.hp - ally.hp - loss) < 1e-6);
  assert.equal(u.hp, 20);
  u.pos = [60, 50];
  s.advance(.5);
  assert.ok(u.hp < 20);
  const before = u.hp;
  u.pos = [80, 50];
  s.advance(.5);
  assert.equal(u.hp, before);
});

test("右键按目标识别双击，长按且拖过 20 才设置到达朝向", () => {
  const prior = { button: 2, target: "ground", time: 100 };
  assert.deepEqual(modes, { KeyQ: "attack", KeyF: "fast", KeyR: "reverse", KeyG: "fire" });
  assert.equal(doubleClick(prior, { ...prior, time: 399 }), true);
  assert.equal(doubleClick(prior, { ...prior, time: 400 }), false);
  assert.equal(doubleClick(prior, { ...prior, target: "red" }), false);
  assert.equal(doubleClick(prior, { ...prior, button: 0 }), false);
  assert.equal(dragFacing([0, 0], [30, 0], 150), undefined);
  assert.equal(dragFacing([0, 0], [20, 0], 160), undefined);
  assert.equal(dragFacing([0, 0], [21, 0], 160), Math.PI / 2);
});

test("点敌班时只让近距离、有近战能力的步兵进楼，阈值含三维距离端点", () => {
  const s = duel(122, 70);
  const [v, u] = s.sim.units, b = s.houses.current(v);
  assert.equal(assault(u, v, b, flat), true);
  assert.equal(assault(u, v, undefined, flat), false);
  assert.equal(assault(u, v, b, { ...flat, ground: x => x > 50 ? 1 : 0 }), false);
  assert.equal(assault(duel(22, 30).sim.units[1], v, b, flat), false);
  u.card.guns.forEach(g => g.cqc = false);
  assert.equal(assault(u, v, b, flat), false);
});

test("F 只切换寻路，Z 保留路线、移速翻倍、移动中禁射，10 秒结束再冷却 30 秒", () => {
  const start = [{ id: "blue", pos: [20, 10], team: "A", card: cards.get(57), heading: Math.PI / 2 }];
  const s = createSession(flat, start);
  const u = s.sim.units[0];
  const path = [[20, 10], [500, 10]];
  command(u, { kind: "fast", path });
  s.advance(1);
  assert.equal(u.pos[0], 25);
  assert.ok(ability(u, "KeyZ", s.sim.time, s.houses));
  assert.equal(u.order.path, path);
  s.advance(10);
  assert.equal(u.pos[0], 125);
  assert.equal(u.sprintEnd, 0);
  assert.equal(ability(u, "KeyZ", s.sim.time, s.houses), false);
  s.advance(30);
  assert.equal(u.pos[0], 275);
  assert.equal(ability(u, "KeyZ", s.sim.time, s.houses), true);
  const d = duel(122, 100), r = d.sim.units[1];
  command(r, { kind: "fast", path: [[150, 50], [230, 50]] });
  ability(r, "KeyZ", 0, d.houses);
  d.advance(3);
  assert.equal(r.shots, 0);
  d.reset();
  command(d.sim.units[1], { kind: "fast", path: [[150, 50], [230, 50]] });
  d.advance(3);
  assert.ok(d.sim.units[1].shots > 0);
});

test("X 在原地放烟，实际阻断火线，持续 30 秒，不修改沙盘原有视野", () => {
  const { hf, mark, red, deploy } = block();
  const s = createSession(hf, deploy([mark, red]).start);
  const [v, u] = s.sim.units;
  const los = () => s.houses.terrain.lineOfSight(u.pos, v.pos, 2, 2);
  assert.equal(los().shootableWhenSpotted, true);
  assert.ok(ability(u, "KeyX", 0, s.houses));
  assert.equal(u.smokeLeft, 0);
  assert.equal(ability(u, "KeyX", 0, s.houses), false);
  assert.equal(los().shootableWhenSpotted, false);
  assert.equal(hf.smokeAt(...u.pos), false);
  assert.equal(s.houses.smoke[0].r, 30);
  s.advance(5);
  assert.equal(s.sim.events.some(e => e.kind === "fire"), false);
  u.pos = [185, 50];
  assert.equal(s.houses.smoke[0].x, 150);
  s.advance(25);
  assert.equal(los().shootableWhenSpotted, true);
  s.reset();
  assert.equal(s.sim.units[1].smokeLeft, 1);
  assert.deepEqual(s.houses.smoke, []);
  assert.equal(duel(37, 100).sim.units[1].smokeLeft, 1);
  const tank = duel(53, 100);
  const t = tank.sim.units[1];
  assert.equal(t.smokeLeft, 2);
  assert.equal(ability(t, "KeyZ", 0, tank.houses), false);
  assert.ok(ability(t, "KeyX", 0, tank.houses));
  assert.equal(tank.houses.smoke[0].r, 35);
  assert.equal(ability(t, "KeyX", 4, tank.houses), false);
  assert.ok(ability(t, "KeyX", 5, tank.houses));
});

test("G 可对空地打一轮，消耗弹药、遵守最小射程，Shift 续接路线，E 取消", async () => {
  const s = createSession(flat, [{ id: "u", team: "A", pos: [10, 50], card: cards.get(122), heading: 0 }]);
  const u = s.sim.units[0];
  const planner = new Planner(async (_, a, b) => ({ path: [a, b] }));
  const site = () => ({ point: [110, 50], height: 1 });
  assert.deepEqual(groundGuns(u, [20, 50]), [0]);
  assert.deepEqual(groundGuns(u, [110, 50]), [0, 1]);
  assert.ok(fireGate(flat, u, { point: [500, 50], height: 1 }));
  await planner.issue(u, site().point, "move", false, { force: site() });
  command(u);
  s.advance(3);
  assert.equal(u.shots, 0);
  await planner.issue(u, site().point, "move", false, { force: site() });
  await planner.issue(u, [10, 0], "move", true, { facing: Math.PI });
  s.advance(4);
  assert.equal(u.shots, 2);
  assert.deepEqual(u.ammo, [239, 7]);
  assert.equal(s.sim.infantry.fires.length, 1);
  assert.ok(u.pos[1] < 50);
  s.advance(10);
  assert.ok(Math.abs(u.heading - Math.PI) < 1e-8);
  assert.equal(u.shots, 2);
});

test("G 对未点亮建筑走分摊，射界被遮挡时不触发", () => {
  for (const wall of [true, false]) {
    const { hf, mark, red, deploy, b } = block(wall);
    const s = createSession(hf, deploy([mark, red]).start);
    const [v, u] = s.sim.units;
    u.card.optics = 0;
    v.weaponsOff = true;
    const site = { point: [b.x, b.y], building: b, height: b.eye };
    assert.equal(Boolean(fireGate(s.houses.terrain, u, site)), wall);
    command(u, { kind: "move", path: [u.pos, u.pos], force: site });
    s.advance(5);
    assert.equal(v.seen, false);
    assert.equal(v.hp < v.card.hp, !wall);
    assert.equal(u.shots > 0, !wall);
  }
});

test("指定攻击在射程内停下，重算追击不吃 Shift 队列，E 取消尚未返回的寻路", async () => {
  const s = duel(122, 100);
  const [target, u] = s.sim.units;
  let finish;
  const planner = new Planner((_, from, to) => new Promise(resolve => {
    finish = () => resolve({ path: [from, to] });
  }));
  await planner.issue(u, target.pos, "attack", false, { focus: target.id, stationary: true });
  const queued = { kind: "move", path: [[150, 50], [190, 50]] };
  command(u, queued, true);
  s.advance(.4);
  assert.equal(u.lock.id, target.id);
  assert.deepEqual(u.pos, [150, 50]);
  const next = planner.redirect(u, [500, 50], false);
  finish();
  await next;
  assert.equal(u.order.focus, target.id);
  assert.deepEqual(u.order.path.at(-1), [500, 50]);
  assert.deepEqual(u.queue, [queued]);
  const late = planner.redirect(u, [490, 60], true);
  planner.cancel(u);
  command(u);
  finish();
  await late;
  assert.equal(u.order, undefined);
  assert.equal(u.queue, undefined);
  assert.equal(u.priority, undefined);
});

test("普通移动判自动倒车会考虑高差，Shift 与快速移动不自动倒车", async () => {
  for (const [height, append, move, expected] of [[0, false, "move", "reverse"], [30, false, "move", "move"],
    [0, true, "move", "move"], [0, false, "fast", "fast"]]) {
    const s = duel(22, 100), u = s.sim.units[1];
    const planner = new Planner(async (_, a, b) => ({ path: [a, b] }), { ...flat, ground: x => x > 150 ? height : 0 });
    await planner.issue(u, [190, 50], move, append);
    assert.equal(u.order.kind, expected);
  }
});
