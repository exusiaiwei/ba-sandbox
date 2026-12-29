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
import { createHostModel } from "./hosted/model.ts";

const unit = (color, x, unitId = 51) => ({
  type: "unit", map: "town", color, unitId, pts: [[x, 6]], id: "original-" + x, label: "private",
});
const blue = unit("own", 100), red = unit("enemy", 1150, 235);
const deployed = marks => roster(marks, "town", 3600, 18);
const command = (kind, id, x) => ({ kind, ids: [id], point: [x, 6] });

function match(marks, deck = cards, route = async (_, a, b) => ({ path: [a, b] })) {
  const size = { w: 3600, h: 18, px: 1 }, n = size.w * size.h;
  const hf = new HeightField({
    info: { slug: "town", size: [size.w, size.h], height: size, landcover: size },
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

const read = file => readFileSync(new URL(file, import.meta.url));

test("独立线程读取签名图导航和战斗卡，暂停心跳不推进，B 可在首步前下令", { timeout: 15000 }, async t => {
  const pack = await verifyMapPack(read("../tests/fixtures/flat.synthetic.bamap"));
  const info = JSON.parse(new TextDecoder().decode(pack.files.get("map.json")));
  const rgba = file => sharp(pack.files.get(file)).ensureAlpha().raw().toBuffer();
  const grids = decodeMapGrids(info, await rgba("height.png"), await rgba("landcover.png"));
  const hf = new HeightField({ info, ...grids, roadPatches: new Uint32Array(),
    navigation: new Blob([pack.files.get("navigation.bin")]), pack, tactical: { ignored() {} } });
  const source = JSON.parse(read("./data/cards-source.json"));
  const environment = { ...SITE_PROFILE, source: "site", unitsRevision: source.unitsSha256.slice(0, 16),
    rulesRevision: source.rulesRevision, rules: hf.rules, catalog: createUnitCatalog(JSON.parse(read("../public/units.json"))) };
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
