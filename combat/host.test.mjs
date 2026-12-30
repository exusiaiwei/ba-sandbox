import { strict as assert } from "node:assert";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import sharp from "sharp";
import { verifyMapPack } from "../server/map-pack.mjs";
import { SITE_PROFILE } from "../src/environment.ts";
import { HeightField } from "../src/heightfield.ts";
import { decodeMapGrids } from "../src/maps.ts";
import { makeGrid } from "../src/navigation.ts";
import { createUnitCatalog } from "../src/units.ts";
import { cards } from "./fixtures.mjs";
import { openingFor } from "./host.ts";
import { normalizeOrder, roster } from "./hosted/contract.ts";
import { createHostModel, prepareHost } from "./hosted/model.ts";

const unit = (color, x, unitId = 51) => ({
  type: "unit", map: "town", color, unitId, pts: [[x, 6]], id: "original-" + x, label: "private",
});
const blue = unit("own", 100), red = unit("enemy", 1150, 235);
const deployed = marks => roster(marks, "town", 3600, 18);
const command = (kind, id, x) => ({ kind, ids: [id], point: [x, 6] });

function match(marks, deck = cards, route = async (_, a, b) => ({ path: [a, b] }), spawns = []) {
  const size = { w: 3600, h: 18, px: 1 }, n = size.w * size.h;
  const hf = new HeightField({
    info: { slug: "town", spawns, size: [size.w, size.h], height: size, landcover: size },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n),
  });
  const grid = makeGrid(size, hf.data.landcover, hf.data.building, []);
  return createHostModel({ hf, grid, cards: deck, marks: deployed(marks), houses: new Map(), route });
}

test("托管只采用当前图的双方棋子，缺人、超限或无效落点不静默开局", () => {
  assert.throws(() => deployed([blue, { ...red, map: "elsewhere" }, { ...red, type: "supply" }]), /各放置/);
  assert.throws(() => deployed([red, ...Array(96).fill(blue)]), /96/);
  assert.throws(() => deployed([red, unit("own", NaN)]), /部署数据/);
  assert.throws(() => match([red, blue, unit("own", 12, 999999)]), /无法部署/);
  const roster = deployed([blue, { ...red, color: "neutral" }, red]);
  assert.deepEqual(roster.map(m => m.id), ["u1", "u2"]);
  assert.doesNotMatch(JSON.stringify(roster), /original|private/);
});

test("托管命令只保留玩家可提交的字段，限制点位、数量、编号和重复选择", () => {
  const valid = command("move", "u2", 140);
  const parse = cmd => normalizeOrder(cmd, 3600, 18);
  assert.deepEqual(parse({ ...valid, team: "A", hp: 100, from: [0, 0] }), { ...valid, append: false });
  for (const point of [[NaN, 0], [1, Infinity], [1], [1, 0, 0], [-1, 1], [3601, 18], [1, 20], ["1", 1]])
    assert.equal(parse({ ...valid, point }), undefined);
  for (const ids of [[], ["u1", "u1"], ["original-id"], ["u0"], ["u97"], Array(1), Array.from({ length: 65 }, (_, i) => "u" + (i + 1))])
    assert.equal(parse({ ...valid, ids }), undefined);
  assert.equal(parse({ ...valid, append: 1 }), undefined);
  assert.equal(parse({ ...valid, kind: "pause" }), undefined);
  assert.equal(parse({ ...valid, kind: "attack" }), undefined);
});

test("第零帧按双方各自视野裁决，越权、混选及盲打隐藏目标均无效", async () => {
  const m = match([blue, red]);
  const a = m.frame("A"), b = m.frame("B");
  assert.deepEqual(a.units.map(u => u.id), ["u1", "u2"]);
  assert.deepEqual(b.units.map(u => u.id), ["u2"]);
  assert.deepEqual(Object.keys(a.units[1]).sort(), ["heading", "hp", "id", "maxHp", "pos", "team", "unitId"]);
  assert.equal(b.units[0].crit, 0);
  assert.equal(b.units[0].stressPct, 0);
  assert.equal(await m.order("B", command("move", "u1", 110)), false);
  assert.equal(await m.order("B", { kind: "stop", ids: ["u1", "u2"] }), false);
  assert.equal(await m.order("B", { kind: "attack", ids: ["u2"], target: "u1" }), false);
  assert.equal(await m.order("A", { kind: "attack", ids: ["u1"], target: "u2" }), true);
  assert.equal(await m.order("B", command("move", "u2", 930)), true);
  assert.deepEqual(m.frame("A").units[0].order, { kind: "attack", target: "u2" });
  assert.equal(m.frame("A").units[1].order, undefined);
  assert.deepEqual(m.frame("B").units[0].order, { kind: "move", point: [930, 6] });
  b.units[0].pos[0] = 0;
  m.step();
  assert.equal(m.frame("B").units[0].pos[0], 1150);
  assert.equal(m.frame("A").tick, 0);
  m.close();
});

test("双方可在开局和中途暂停时下令，移动、攻击前进、停止和退出可衔接", async () => {
  const m = match([blue, unit("enemy", 3100)]);
  assert.equal(await m.order("A", command("move", "u1", 420)), true);
  assert.equal(await m.order("B", command("attackMove", "u2", 2700)), true);
  assert.equal(await m.order("A", { ...command("move", "u1", 540), append: true }), true);
  m.pause(false);
  for (let i = 0; i < 80; i++) m.step();
  m.pause(true);
  const a = m.frame("A"), b = m.frame("B");
  assert.equal(a.tick, 80);
  assert.deepEqual(a.units[0].order, { kind: "move", point: [420, 6], queued: 1 });
  assert.deepEqual(b.units[0].order, { kind: "attackMove", point: [2700, 6] });
  assert.ok(a.units[0].pos[0] > 100 && b.units[0].pos[0] < 3100);
  assert.equal(await m.order("B", { kind: "stop", ids: ["u2"] }), true);
  assert.equal(await m.order("A", { kind: "stop", ids: ["u1"] }), true);
  m.step();
  delete b.units[0].order;
  assert.deepEqual(m.frame("B"), b);
  m.pause(false);
  for (let i = 0; i < 160; i++) m.step();
  assert.ok(m.frame("A").units[0].pos[0] < 300);
  assert.ok(m.frame("B").units[0].pos[0] > 2950);
  m.close();
  assert.equal(await m.order("B", command("move", "u2", 2400)), false);
});

test("自动交火只向受击一方展示可见事件，未发现的射手和射线起点不泄露", () => {
  const deck = new Map(cards);
  deck.set(51, { ...deck.get(51), optics: 0 });
  const m = match([unit("own", 100, 57), unit("enemy", 150)], deck);
  m.pause(false);
  for (let i = 0; i < 680; i++) m.step();
  const a = m.frame("A"), b = m.frame("B");
  assert.ok(a.events.some(e => e.kind === "fire" && e.from[0] === 100));
  assert.ok(a.events.length <= 64 && b.events.length <= 64);
  assert.ok(b.events.some(e => e.kind === "kill"));
  assert.ok(b.events.every(e => e.team === "B" && e.point[0] === 150 && !e.from));
  assert.deepEqual(b.units, []);
  assert.deepEqual(m.frame("B").events, []);
  for (let i = 0; i < 20; i++) m.step();
  assert.equal(m.frame("B").tick, 700);
  assert.equal(m.paused, false);
  m.close();
});

test("指定目标脱离视野后只回显攻击状态，不透出编号、追击路线和落点", async () => {
  const deck = new Map(cards);
  deck.set(51, { ...deck.get(51), optics: 1100, speed: [5, 5], guns: [] });
  deck.set(235, { ...deck.get(235), speed: [100, 100], guns: [] });
  const m = match([blue, red], deck);
  assert.equal(await m.order("A", { kind: "attack", ids: ["u1"], target: "u2" }), true);
  assert.equal(await m.order("B", command("move", "u2", 2900)), true);
  m.pause(false);
  for (let i = 0; i < 200; i++) {
    m.step();
    if (i % 2) await Promise.resolve();
  }
  const a = m.frame("A");
  assert.deepEqual(a.units.map(u => u.id), ["u1"]);
  assert.deepEqual(a.units[0].order, { kind: "attack" });
  assert.ok(!JSON.stringify(a).includes("u2"));
  m.close();
});

test("自动追击不可达目标时限制寻路重试，手动改令立即生效", async () => {
  const deck = new Map(cards);
  deck.set(51, { ...deck.get(51), optics: 2900, speed: [5, 5], guns: [] });
  deck.set(235, { ...deck.get(235), speed: [100, 100], guns: [] });
  let calls = 0;
  const m = match([blue, red], deck, async (u, a, b) => {
    if (u.id === "u1" && ++calls > 1 && b[0] > 1150) return null;
    return { path: [a, b] };
  });
  assert.equal(await m.order("A", { kind: "attack", ids: ["u1"], target: "u2" }), true);
  assert.equal(await m.order("B", command("move", "u2", 2900)), true);
  m.pause(false);
  for (let i = 0; i < 400; i++) {
    m.step();
    if (i % 2) await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(calls > 1 && calls <= 41, "20 秒内最多一次初始寻路加 40 次重试");
  assert.equal(await m.order("A", command("move", "u1", 250)), true);
  assert.deepEqual(m.frame("A").units[0].order, { kind: "move", point: [250, 6] });
  m.close();
});

test("满编双侧命令和交火不超过帧上限，战损和压力只向己方提供", async () => {
  const m = match(Array.from({ length: 96 }, (_, i) => unit(i < 48 ? "own" : "enemy", 250 + i * 4)));
  for (const team of ["A", "B"]) {
    const ids = Array.from({ length: 48 }, (_, i) => "u" + (i + 1 + (team === "A" ? 0 : 48)));
    assert.equal(await m.order(team, { kind: "attackMove", ids, point: [380, 6] }), true);
    const frame = m.frame(team);
    assert.equal(frame.units.length, 96);
    assert.ok(frame.units.filter(u => u.team === team).every(u => u.order?.kind === "attackMove"));
  }
  m.pause(false);
  let underFire = false;
  for (let i = 0; i < 60; i++) {
    m.step();
    if (i % 2 === 0) continue;
    for (const team of ["A", "B"]) {
      const frame = m.frame(team);
      assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 128 * 1024);
      assert.ok(frame.events.length <= 64);
      for (const u of frame.units) {
        if (u.team === team) {
          if (u.stressPct > 0) underFire = true;
        } else {
          assert.ok(!("order" in u || "stressPct" in u || "crit" in u));
        }
      }
    }
  }
  assert.ok(underFire);
  m.close();
});

const ground = [{ team: 0, unit: "ground", p: [25, 6] }, { team: 1, unit: "ground", p: [3570, 6] }];
const reserve = (request, ...purchases) => ({ kind: "reinforce", request, purchases, point: [290, 6] });
const carrier = { unitId: 22, mods: { 4: 10 }, passengers: [{ unitId: 57, mods: { 814: 3346 } }] };

test("增援命令只保留单位和改装编号，拒绝无效落点、请求、数量、选项和载荷", () => {
  const valid = reserve("red-123", carrier);
  const parse = cmd => normalizeOrder(cmd, 3600, 18);
  const clean = parse({ ...valid, side: "B", purchases: [{ ...carrier, entry: "B-2", cost: -1,
    passengers: [{ ...carrier.passengers[0], hp: 100 }] }] });
  assert.deepEqual(clean, valid);
  clean.purchases[0].passengers[0].mods[814] = 33;
  assert.equal(carrier.passengers[0].mods[814], 3346);
  for (const request of [undefined, "", "#ab", "a".repeat(41)]) assert.equal(parse({ ...valid, request }), undefined);
  for (const purchases of [[], [{}], Array(1), Array(49).fill(carrier), [{ unitId: 22, passengers: [null] }],
    [{ unitId: 22, freight: -10 }], [{ unitId: 22, freight: Infinity }], [{ unitId: 22, mods: { 7: "3" } }],
    [{ unitId: 22, mods: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [i, 1])) }]])
    assert.equal(parse({ ...valid, purchases }), undefined);
  for (const id of ["arrival-0", "arrival-1/-1", "arrival-1/x", "arrival-123/01", "arrival-3/0/1"])
    assert.equal(parse(command("move", id, 100)), undefined);
  assert.equal(parse({ ...valid, point: [3601, 6] }), undefined);
  assert.equal(parse({ kind: "unload", ids: ["arrival-10"], point: [0, -1] }), undefined);
  assert.equal(parse({ kind: "refit", ids: ["u1", "u2"], request: "r", mods: {} }), undefined);
});

test("开局改装按归属裁决，恢复默认配置和失败回执不改原部署，首次播放后锁定", async () => {
  const marks = [blue, red], m = match(marks);
  const refit = (request, id, mods) => ({ kind: "refit", request, ids: [id], mods });
  assert.equal(m.frame("B").started, false);
  assert.equal(await m.order("B", refit("b1", "u1", { 38: 93 })), false);
  assert.equal(await m.order("B", refit("b2", "u2", { 211: 99999 })), false);
  assert.equal(await m.order("B", refit("b3", "u2", { 211: 552 })), true);
  assert.deepEqual(m.frame("B").units.find(u => u.id === "u2").mods, { 211: 552 });
  assert.equal(await m.order("B", refit("b4", "u2", {})), true);
  assert.equal(m.frame("B").units.find(u => u.id === "u2").mods, undefined);
  assert.deepEqual(m.frame("B").receipts.map(r => r.ok), [false, false, true, true]);
  assert.deepEqual(m.frame("A").receipts, []);
  assert.equal(await m.order("A", refit("b1", "u1", { 38: 93 })), true);
  assert.deepEqual(m.frame("A").units.find(u => u.id === "u1").mods, { 38: 93 });
  m.pause(false);
  m.pause(true);
  assert.equal(m.frame("A").started, true);
  assert.equal(m.frame("A").tick, 0);
  assert.equal(await m.order("A", refit("a2", "u1", {})), false);
  assert.match(m.frame("A").receipts.at(-1).reason, /开始后/);
  assert.deepEqual(marks, [unit("own", 100), unit("enemy", 1150, 235)]);
});

test("联机增援带改装和乘员，从己方入口定时到场，路径和载员仅己方可见，卸车后可下令", async () => {
  const m = match([blue, unit("enemy", 3400)], cards, undefined, ground);
  const cmd = reserve("new", carrier);
  assert.deepEqual(await Promise.all([m.order("A", cmd), m.order("A", cmd)]), [true, true]);
  assert.equal(m.frame("A").incoming, 1);
  assert.deepEqual(m.frame("A").receipts, [{ request: "new", ok: true }]);
  assert.deepEqual(m.frame("B").receipts, []);
  assert.equal(m.frame("B").incoming, 0);
  m.pause(false);
  for (let i = 0; i < 49; i++) m.step();
  assert.equal(m.frame("A").incoming, 1);
  m.step();
  assert.equal(m.frame("A").incoming, 0);
  const v = m.frame("A").units.find(u => u.id === "arrival-1");
  assert.deepEqual(v.pos, ground[0].p);
  assert.deepEqual(v.mods, carrier.mods);
  assert.equal(v.cargo, 1);
  assert.deepEqual(v.order, { kind: "move", point: cmd.point });
  const unload = { kind: "unload", ids: [v.id] };
  assert.equal(await m.order("B", unload), false);
  assert.equal(await m.order("A", { ...unload, point: [200, 6] }), true);
  assert.deepEqual(m.frame("A").units.find(u => u.id === v.id).order, { kind: "move", point: [200, 6] });
  assert.equal(await m.order("A", unload), true);
  const squad = m.frame("A").units.find(u => u.id === "arrival-1/0");
  assert.deepEqual(squad.mods, carrier.passengers[0].mods);
  assert.equal(await m.order("A", command("move", squad.id, 130)), true);
  assert.equal(await m.order("A", command("move", v.id, 150)), true);
  assert.equal(await m.order("B", command("move", squad.id, 130)), false);
  assert.equal(await m.order("B", { ...reserve("new", { unitId: 166, freight: 1400 }), point: [3300, 6] }), true);
  for (let i = 0; i < 50; i++) m.step();
  const truck = m.frame("B").units.find(u => u.id === "arrival-2");
  assert.deepEqual(truck.pos, ground[1].p);
  assert.equal(truck.freight, 1400);
  assert.equal(m.frame("A").units.some(u => u.id === truck.id), false);
});

test("增援整批校验，超载、改装无效和路径失败均不留下订单，回执只保留最近八条", async () => {
  const m = match([blue, red], cards, async () => null, ground);
  for (const [i, spec] of [{ unitId: 99999 }, { unitId: 57, mods: { 814: 0 } },
    { ...carrier, passengers: [{ unitId: 57, mods: { 4: 10 } }] },
    { ...carrier, passengers: [{ unitId: 22 }] }, { ...carrier, freight: 10 },
    { ...carrier, passengers: Array(2).fill({ unitId: 57 }) }, { unitId: 51 }, { unitId: 22 },
    { unitId: 166, freight: 3001 }].entries()) {
    assert.equal(await m.order("A", reserve("r" + i, carrier, spec)), false);
    assert.equal(m.frame("A").incoming, 0);
    assert.ok(m.frame("A").receipts.at(-1).reason);
  }
  assert.equal(m.frame("A").receipts.length, 8);
  assert.equal(m.frame("A").receipts[0].request, "r1");
  assert.deepEqual(m.frame("B").receipts, []);
});

test("异步寻路中保留乘员名额，整批失败释放，双方同时下单也不超过 96", async () => {
  let finish;
  const m = match([...Array(93).fill(blue), red], cards, (_, a, b) =>
    new Promise(resolve => { finish = ok => resolve(ok ? { path: [a, b] } : null); }), ground);
  const blueOrder = m.order("A", reserve("a1", carrier));
  assert.equal(await m.order("B", reserve("b1", { unitId: 22 })), false);
  assert.match(m.frame("B").receipts[0].reason, /96/);
  finish(false);
  assert.equal(await blueOrder, false);
  const redOrder = m.order("B", reserve("b2", carrier));
  finish(true);
  assert.equal(await redOrder, true);
  assert.equal(m.frame("B").incoming, 1);
  assert.equal(await m.order("A", reserve("a2", { unitId: 57 })), false);
  m.pause(false);
  for (let i = 0; i < 50; i++) m.step();
  assert.equal(m.frame("B").incoming, 0);
  assert.equal(await m.order("A", reserve("a3", { unitId: 57 })), false);
});

const read = file => readFileSync(new URL(file, import.meta.url));

function site(hf) {
  const source = JSON.parse(read("./data/cards-source.json"));
  return { ...SITE_PROFILE, source: "site", unitsRevision: source.unitsSha256.slice(0, 16),
    rulesRevision: source.rulesRevision, rules: hf.rules, catalog: createUnitCatalog(JSON.parse(read("../public/units.json"))) };
}

test("托管沿用原图路网按本方目的地择优选入口，加载真实单位表核验改装与乘员", async () => {
  const file = f => read("../public/maps/cold-harbor/" + f);
  const info = JSON.parse(file("map.json"));
  const rgba = f => sharp(file(f)).ensureAlpha().raw().toBuffer();
  const grids = decodeMapGrids(info, await rgba("height.png"), await rgba("landcover.png"));
  const hf = new HeightField({ info, ...grids, roadPatches: new Uint32Array(Uint8Array.from(file("roads.bin")).buffer),
    navigation: new Blob([file("navigation.bin")]) });
  const marks = ["own", "enemy"].map((color, i) => ({ ...unit(color, 0), map: info.slug,
    pts: [info.spawns.find(p => p.unit === "ground" && p.team === i).p] }));
  const opening = openingFor({ hf, environment: site(hf), marks, garrisonAt: () => null });
  const m = await prepareHost(opening, Uint8Array.from(read("./data/cards.json")).buffer);
  const starts = info.spawns.filter(p => p.unit === "ground" && p.team === 1);
  // 远端 Bravo 走第一处入口，Echo 走第二处；不能把出生点按直线距离选死。
  for (const [i, request] of ["Bravo", "Echo"].entries()) {
    const point = info.caps.find(cap => cap.label === request).c;
    assert.equal(await m.order("B", { kind: "reinforce", request, point, purchases: [
      { unitId: 235, mods: { 211: 552 }, passengers: [{ unitId: 60 }] },
    ] }), true);
    m.pause(false);
    for (let t = 0; t < 50; t++) m.step();
    const u = m.frame("B").units.find(v => v.id === "arrival-" + (i + 1));
    assert.deepEqual(u.pos, starts[i].p);
    assert.deepEqual(u.order.point, point);
    assert.deepEqual(u.mods, { 211: 552 });
    assert.equal(u.cargo, 1);
  }
  m.close();
});

test("独立线程读取签名图导航和战斗卡，暂停心跳不推进，B 可在首步前下令", { timeout: 15000 }, async t => {
  const pack = await verifyMapPack(read("../tests/fixtures/flat.synthetic.bamap"));
  const info = JSON.parse(new TextDecoder().decode(pack.files.get("map.json")));
  const rgba = file => sharp(pack.files.get(file)).ensureAlpha().raw().toBuffer();
  const grids = decodeMapGrids(info, await rgba("height.png"), await rgba("landcover.png"));
  const hf = new HeightField({ info, ...grids, roadPatches: new Uint32Array(),
    navigation: new Blob([pack.files.get("navigation.bin")]), pack, tactical: { ignored() {} } });
  const environment = site(hf);
  const marks = [unit("own", 50, 57), unit("enemy", 250)].map(m => ({ ...m, map: info.slug, pts: [[m.pts[0][0], 150]] }));
  const house = { idx: 42, x: 50, y: 150, standH: 21, canEnterNow: true, eye: 9, cap: 12,
    footprints: [{ wx: 50, wz: 150, hx: 8, hz: 6, c: 1, s: 0, shape: "box" }] };
  const opening = openingFor({ hf, environment, marks, garrisonAt: () => house });
  assert.equal(opening.data.pack, undefined);
  assert.equal(opening.data.tactical, null);
  const url = new URL("./hosted/worker.ts", import.meta.url);
  const script = `
    import { parentPort } from "node:worker_threads";
    globalThis.self = { postMessage: message => parentPort.postMessage(message) };
    await import(${JSON.stringify(url.href)});
    parentPort.on("message", data => self.onmessage({ data }));`;
  const worker = new Worker(new URL("data:text/javascript," + encodeURIComponent(script)));
  t.after(() => worker.terminate());
  const frame = async () => {
    const [msg] = await once(worker, "message");
    assert.equal(msg.op, "frame", msg.message);
    return msg;
  };
  worker.postMessage({ op: "init", opening, cards: Uint8Array.from(read("./data/cards.json")).buffer });
  const first = await frame();
  assert.equal(first.a.units[0].roof, 21);
  assert.ok(first.a.paused && first.b.paused);
  assert.equal(first.a.tick, 0);
  worker.postMessage({ op: "order", side: "B", order: { kind: "move", ids: ["u2"], point: [180, 150] } });
  const queued = await frame();
  assert.equal(queued.a.tick, 0);
  assert.equal(queued.b.tick, 0);
  assert.deepEqual(queued.b.units.find(u => u.id === "u2").order, { kind: "move", point: [180, 150] });
  assert.deepEqual(queued.a, first.a);
  assert.deepEqual(await frame(), queued);
  worker.postMessage({ op: "order", side: "B", order:
    { kind: "refit", request: "invalid", ids: ["u2"], mods: { 38: 99999 } } });
  const bad = await frame();
  assert.equal(bad.b.receipts[0].ok, false);
  assert.deepEqual(bad.a, first.a);
  worker.postMessage({ op: "pause", paused: false });
  let active = await frame(), sent = 0;
  while (active.a.tick < 20) {
    active = await frame();
    sent++;
  }
  assert.ok(sent <= 10, "20 个模拟步最多发 10 帧，给暂停和重连留出余量");
  assert.equal(active.a.tick, active.b.tick);
  assert.ok(active.b.units.find(u => u.id === "u2").pos[0] < 250);
  worker.postMessage({ op: "pause", paused: true });
  let paused = await frame();
  while (!paused.a.paused) paused = await frame();
  assert.equal(paused.a.tick, paused.b.tick);
  assert.deepEqual(marks[1].pts, [[250, 150]]);
});
