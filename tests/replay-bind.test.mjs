import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { decodeReplayRaw, peekReplayZip } from "../src/replay-raw.ts";
import { bindReplay, computeSorties, parseReplayStream, sampleReplayFrame, trackBaseDef, trackUnitDef } from "../src/replay.ts";
import { createUnitCatalog } from "../src/units.ts";

// 仅用一字节长度的短包。两个同型单位，其中一个的费用和血量由录像给定，另一个靠目录补齐。
function f32(n) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(n);
  return [...b];
}

function field(id, data) {
  return [id * 8 + 2, data.length, ...data];
}

function record(t, packet) {
  const time = [];
  while (t >= 128) { time.push((t & 127) | 128); t >>>= 7; }
  return field(1, [16, ...time, t, ...field(3, packet)]);
}

function spawn(kind, netId, client, x, z, data = []) {
  return [
    0xd2, 0, 0, 0, 1, 0, kind.length, ...Buffer.from(kind), netId * 2, client * 2,
    data.length, ...data, ...f32(x), ...f32(8), ...f32(z),
  ];
}

function fixture() {
  const model = {
    ClientAlphaIds: [1], ClientBravoIds: [2],
    Summary: { Participants: [{ Id: 1, Specs: btoa("\x04\x04") }] },
    Details: {
      Units: { 11: { ClientId: 1, InfoIndex: 0 }, 21: { ClientId: 2, InfoIndex: 1 } },
      UnitInfos: [{ UnitId: 7, Cost: 80 }, { UnitId: 7, Cost: 0, Options: [42] }],
      UnitDeaths: [{ KillerNetId: 11, VictimNetId: 21, Time: 1005 }],
    },
  };
  const emit = (ext, data) => [2, ext, 0, 0, 22, 0, data.length, ...data];
  const ground = [13, ...f32(300), 29, ...f32(420)];
  const fire = target => emit(0x64, [8, 101, ...field(3, field(1, [13, ...f32(358.75), 21, ...f32(47.5), 24, 73, ...target]))]);
  const zone = [8, 3, ...field(2, [...field(1, [8, 2, 16, 1]), 16, 1, 24, 1])];
  const stream = Uint8Array.from([
    ...record(10, spawn("Unit", 11, 1, 100, 200, [53, ...f32(8)])),
    ...record(20, spawn("Unit", 21, 2, 150, 300)),
    ...record(30, spawn("Supply", 12, 1, 100, 210, [13, ...f32(500)])),
    ...record(1000, emit(0xaa, field(1, [8, 1, 24, 2]))),
    ...record(1010, emit(0xaa, field(1, [8, 1, 24, 3]))), // 补充烟幕不重复触发
    ...record(1020, fire([48, 21])),
    ...record(1100, fire(field(5, ground))),
    ...record(1130, emit(10, [8, 22, ...field(2, [3, 0, 0, 0, 0])])),
    ...record(1150, spawn("Missile", 13, 1, 110, 220, [8, 101, ...field(3, field(1, [24, 35, 48, 21])), 32, 11])),
    ...record(1170, [0xd1, 0, 10, 0, 1, 22, 1, 10, 5, 8, 22, 18, 1, 2]),
    ...record(1200, [0, 0x51, 0, 0, ...zone]),
    ...record(1250, [0, 0x54, 0, 0, 8, 99, 24, 11]),
    ...record(1300, [0xd4, 0, 0, 0, 8, 13, ...field(2, [...f32(201), ...f32(101), ...f32(301), ...Array(25).fill(0)]), 24, 1]),
    ...record(7200, [0xd6, 0, 0, 1, 1, 1, 42, 4, ...f32(350)]),
    ...record(35000, [0xd4, 0, 0, 0, 8, 21, 24, 2]), // 清理时刻比阵亡晚 30 秒
  ]);
  let reads = 0;
  return {
    has: name => name === "replay_model.json",
    readJSON: async () => model,
    async readBytes(path) {
      assert.equal(path, "stream/session.bin");
      assert.equal(++reads, 1);
      return stream;
    },
  };
}

const infantry = {
  id: 7, type: "Infantry", cat: "Infantry", name: "步兵", cost: 50, arm: [20, 0, 0],
  vision: [300, 200, 100], speed: [10, 10], weapons: [],
  mods: [{ id: 9, def: 41, opts: [{ id: 41, c: 0 }, { id: 42, c: 10, rn: "加强班", arm: [30, 0, 0] }] }],
};
const first = {
  specs: [{ id: 4, shortZh: "装甲" }], units: [infantry],
  artillerySmoke: { 73: { r: 50, durMs: 20000, speed: 250 } },
};
const second = {
  specs: [{ id: 4, shortZh: "试验" }],
  units: [{ id: 7, type: "Plane", cat: "Air", name: "飞机", cost: 200, arm: [15, 0, 0] }],
};
const caps = [{ poly: [], c: [100, 800] }, { poly: [], c: [100, 1800] }];

test("Node 直接解码一次，换地图、目录和改装后，投影、坠机、烟幕、占点和战报各自独立", async () => {
  const header = Object.freeze({ durationMs: 1000, clientVersion: "1.5.0.1" });
  const raw = await decodeReplayRaw(fixture(), header);
  const original = structuredClone(raw);
  assert.equal(raw.header.durationMs, 35000);
  assert.deepEqual(raw.units[0].radarOrders, [{ t: 1130, on: true }, { t: 1170, on: false }]);
  const missile = raw.missiles[0];
  assert.deepEqual([missile.ammoId, missile.shooterNetId, missile.targetNetId], [35, 11, 21]);
  assert.deepEqual([...raw.units[1].z], [300, 300, 350]);
  assert.equal(raw.units[1].cost, 0);
  assert.equal(raw.units[1].maxHp, 0);
  assert.equal(raw.units[1].mods, undefined);
  const catalog = createUnitCatalog(first);
  const a = bindReplay(raw, catalog, 1000, caps);
  const b = bindReplay(raw, createUnitCatalog(second), 2000, caps);
  const u = a.unitByNetId.get(21), v = b.unitByNetId.get(21);
  assert.notEqual(u, v);
  assert.equal(u.t, v.t);
  assert.equal(u.x, raw.units[1].x);
  assert.deepEqual([a.units[0].cost, b.units[0].cost, a.units[0].maxHp, b.units[0].maxHp], [80, 80, 8, 8]);
  assert.equal(trackBaseDef(u), catalog.unitDef(7));
  assert.deepEqual(u.mods, { 9: 42 });
  assert.equal(v.mods, undefined);
  assert.deepEqual([trackUnitDef(u).name, u.cost, u.maxHp, u.despawnMs], ["加强班", 60, 30, 5000]);
  assert.deepEqual([trackUnitDef(v).name, v.cost, v.maxHp, v.despawnMs], ["飞机", 200, 15, 7450]);
  assert.equal(trackUnitDef(u), trackUnitDef(u));
  assert.deepEqual([a.players.get(1).specs, b.players.get(1).specs], [["装甲"], ["试验"]]);
  assert.deepEqual([a.players.get(1).killPts, b.players.get(1).killPts], [60, 200]);
  assert.deepEqual([a.players.get(2).lossPts, b.players.get(2).lossPts], [60, 200]);
  assert.deepEqual([a.kills[0].y, b.kills[0].y], [700, 1650]);
  assert.equal(a.kills[0].airborneLoss, undefined);
  assert.ok(b.kills[0].airborneLoss.y > 1650); // 击落时尚未飞到坠地点
  assert.deepEqual([a.smokes.map(s => s.r), b.smokes.map(s => s.r)], [[30, 50], [35]]);
  assert.deepEqual([a.smokes[1].y, a.smokes[1].endT - a.smokes[1].t], [580, 20000]);
  assert.deepEqual([a.stats.artySmokes, b.stats.artySmokes], [1, 0]);
  assert.deepEqual([a.buildingDestroys[0].y, b.buildingDestroys[0].y], [580, 1580]);
  assert.deepEqual([a.capEvents[0].capIdx, b.capEvents.length], [0, 0]); // 空中单位不参与映射
  for (const [r, h] of [[a, 1000], [b, 2000]]) {
    const frame = sampleReplayFrame(r, 1200);
    assert.deepEqual(r.missiles[0].terminal, { x: 201, y: h - 301, elev: 101, reason: 1 });
    assert.deepEqual([frame.units[0].y, frame.supplies[0].supply.y, frame.missiles[0].y], [h - 200, h - 210, h - 220]);
    assert.deepEqual([frame.shots[0].shot.pitchDeg, frame.shots[0].shot.yawDeg], [358.75, 47.5]);
    assert.deepEqual([frame.shots[0].shot.gy, frame.shots[0].by, frame.shots[1].by], [0, h - 300, h - 420]);
  }
  assert.equal(bindReplay(raw, catalog, 2000, caps).capEvents[0].capIdx, 1);
  assert.deepEqual(raw, original);
  assert.deepEqual(bindReplay(original, catalog, 1000, caps), a);
});

test("同号目录已加载时显式缺项仍缺失，一步与两阶段解析等价", async () => {
  const catalog = createUnitCatalog(first);
  const header = { durationMs: 1000, clientVersion: "1.3.0.5" };
  const raw = await decodeReplayRaw(fixture(), header);
  const missing = bindReplay(raw, createUnitCatalog({ units: [], specs: [] }), 1000, caps);
  assert.equal(trackBaseDef(missing.units[1]), undefined);
  assert.equal(trackUnitDef(missing.units[1]), undefined);
  assert.equal(missing.units[1].cost, 0);
  assert.equal(missing.units[1].maxHp, 0);
  assert.equal(missing.stats.artySmokes, 0);
  assert.deepEqual(missing.players.get(1).specs, []);
  assert.deepEqual(computeSorties(missing, 35000).rows, []);
  const direct = await parseReplayStream(fixture(), header, catalog, 1000, caps);
  assert.equal(header.durationMs, 35000);
  assert.equal(direct.smokes[1].endT - direct.smokes[1].t, 60000);
  assert.deepEqual(direct, bindReplay(raw, createUnitCatalog(first), 1000, caps));
  assert.equal(trackUnitDef(missing.units[1]), undefined);
});

test("坏时长在预读时拒绝，直接解码也不会生成无效时间轴", async () => {
  const zip = readFileSync(new URL("./fixtures/black-coast.synthetic.replay.zip", import.meta.url));
  const offset = zip.indexOf('600, "fightId"');
  assert.ok(offset > 0);
  for (const bad of ['"x"', '-10']) {
    const broken = Uint8Array.from(zip);
    broken.set(Buffer.from(bad), offset);
    await assert.rejects(peekReplayZip(broken.buffer), /时长/);
  }
  for (const durationMs of [NaN, -100, Infinity]) {
    await assert.rejects(decodeReplayRaw(fixture(), { durationMs }), /时长/);
  }
});
