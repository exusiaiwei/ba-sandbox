import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true },
  define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());

const {
  packCrit,
  unpackCrit,
  squadAliveMen,
  sampleUnitStatus,
  parseReplayStream,
  sampleReplayFrame,
} = await vite.ssrLoadModule("/src/replay.ts");
const { describeCrit, renderCritIconsHtml, layoutRoofSquads } = await vite.ssrLoadModule("/src/plate-hud.ts");
const { loadUnits } = await vite.ssrLoadModule("/src/units.ts");

function encVarint(n) {
  const out = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function encZigzag(n) {
  return encVarint(((n << 1) ^ (n >> 31)) >>> 0);
}

function f32(v) {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, v, true);
  return [...new Uint8Array(buf)];
}

function protoBytes(fn, bytes) {
  return [...encVarint((fn << 3) | 2), ...encVarint(bytes.length), ...bytes];
}

function protoVarint(fn, val) {
  return [...encVarint((fn << 3) | 0), ...encVarint(val)];
}

function protoFloat(fn, val) {
  return [...encVarint((fn << 3) | 5), ...f32(val)];
}

function makeRecord(tMs, pkt) {
  const rec = [...protoVarint(2, tMs), ...protoBytes(3, pkt)];
  return protoBytes(1, rec);
}

function makeUnitSpawn(netId, clientId, unitId, maxHp, x, z) {
  const cdata = [...protoVarint(1, unitId), ...protoFloat(6, maxHp)];
  const prefab = [...new TextEncoder().encode("Unit")];
  return [
    0xd2, 0x00, 0x00, 0x00,
    0x01, 0x00, // mask: prefab name present
    ...encVarint(prefab.length), ...prefab,
    ...encZigzag(netId),
    ...encZigzag(clientId),
    ...encVarint(cdata.length), ...cdata,
    ...f32(x), ...f32(10), ...f32(z),
    ...f32(0), ...f32(0), ...f32(0), ...f32(1),
  ];
}

function makePropSync(netId, props) {
  const block = [0xa2];
  for (const [key, valBytes] of props) {
    block.push(key, valBytes.length, ...valBytes);
  }
  return [
    0xdd, 0x00, 0x00, 0x00, 0x00, 0x00,
    ...encVarint(1),
    ...encZigzag(netId),
    ...encVarint(block.length),
    ...block,
  ];
}

function makeCritPacket(netId, jsonStr) {
  const payload = [...new TextEncoder().encode(jsonStr)];
  const inner = [...encVarint(payload.length), ...payload, 0, 0, 0, 0];
  return [
    0x02, 0x18, 0x00, 0x00,
    ...encZigzag(netId),
    0x00,
    ...encVarint(inner.length),
    ...inner,
  ];
}

test("四部件位图打包、解包与描述保持 V 弧顺序一致", () => {
  const bits = packCrit(2, 1, 2, 1);
  assert.deepEqual(unpackCrit(bits), [2, 1, 2, 1]);
  assert.equal(describeCrit(bits), "火控重伤 · 装填轻伤 · 观瞄重伤 · 机动轻伤");
  assert.equal(packCrit(0, 0, 0, 0), 0);
  assert.equal(renderCritIconsHtml(0), "");
  const html = renderCritIconsHtml(packCrit(1, 0, 0, 2));
  assert.match(html, /mc-aim sev-1/);
  assert.match(html, /mc-mob sev-2/);
  assert.doesNotMatch(html, /mc-load|mc-opt/);
});

test("步兵班组在场人数按满编编制与当前血量合理折算", () => {
  const inf = { type: "Infantry", men: 7 };
  assert.deepEqual(squadAliveMen(inf, 35, 35), [7, 7]);
  assert.deepEqual(squadAliveMen(inf, 34.6, 35), [7, 7]);
  assert.deepEqual(squadAliveMen(inf, 30, 35), [6, 7]);
  assert.deepEqual(squadAliveMen(inf, 20, 35), [4, 7]);
  assert.deepEqual(squadAliveMen(inf, 0.4, 35), [1, 7]);
  assert.deepEqual(squadAliveMen(inf, 0, 35), [0, 7]);
  assert.equal(squadAliveMen({ type: "Vehicle" }, 10, 18), null);
});

test("二进制回放流解码 0xdd 血量/压力与 0x02 0x18 四部件损伤并支持修复清零", async (t) => {
  const units = [{ id: 142, name: "BTR-MDM", type: "Vehicle", cat: "Combat", cost: 90, arm: [16, 150, 200] }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ gameVersion: "1.5.0.1", units, specs: [], artillerySmoke: {} }));
  await loadUnits();

  const stream = new Uint8Array([
    ...makeRecord(1000, makeUnitSpawn(1001, 1, 142, 16, 500, 500)),
    // 含 1-byte 非 HP 干扰属性 key=1 len=1，应被忽略；仅采 key=1 len=4 与 key=5 len=4
    ...makeRecord(2000, makePropSync(1001, [[1, [0x01]], [1, f32(12)], [5, f32(540)]])),
    ...makeRecord(2500, makeCritPacket(1001, '{"Optics": 1, "Mobility": 0, "Targeting": 2, "Loading": 1}')),
    ...makeRecord(4000, makePropSync(1001, [[1, f32(6)], [5, f32(860)]])),
    ...makeRecord(6000, makePropSync(1001, [[5, f32(0)]])),
    ...makeRecord(6500, makeCritPacket(1001, "")),
  ]);

  const fakeZip = {
    has: (name) => name === "players.json",
    readJSON: async () => ({ players: [{ id: 1, name: "P1", teamSide: "Alpha", country: "RU" }] }),
    readBytes: async () => stream,
  };
  const header = {
    clientVersion: "1.5.0.1", fightId: 1, mapSceneName: "test", mapName: "test",
    mapId: 1, durationMs: 10000, savedUtc: "", lobbyType: "", winnerTeam: 0, eloLow: 0, eloHigh: 0,
  };

  const parsed = await parseReplayStream(fakeZip, header, 2000, []);
  const tr = parsed.unitByNetId.get(1001);
  assert.ok(tr);

  // 刚出动：满血无压无部件伤
  assert.deepEqual(sampleUnitStatus(tr, 1500), { hp: 16, hpPct: 100, stressPct: 0, crit: 0 });
  // 2000ms：掉血至 12/16 (75%)，压力 54%
  const s2 = sampleUnitStatus(tr, 2000);
  assert.equal(Math.round(s2.hpPct), 75);
  assert.equal(Math.round(s2.stressPct), 54);
  assert.equal(s2.crit, 0);
  // 2500ms：三部件损伤到位
  const f25 = sampleReplayFrame(parsed, 2600).units[0];
  assert.deepEqual(unpackCrit(f25.crit), [2, 1, 1, 0]);
  // 4000ms：重压 86%，血量 37.5%
  const s4 = sampleUnitStatus(tr, 4000);
  assert.equal(Math.round(s4.stressPct), 86);
  assert.equal(s4.hp, 6);
  // 6500ms：压力回落 0%，空串修复清零部件损伤
  const s65 = sampleUnitStatus(tr, 6500);
  assert.equal(s65.stressPct, 0);
  assert.equal(s65.crit, 0);
});

test("驻楼多队步兵展开排版：2 队对称，3 队主队居正中，4 队排两行", () => {
  const two = layoutRoofSquads([60, 60], 0, 6, 48);
  assert.equal(two.slots.length, 2);
  assert.equal(two.slots[0].x, -33);
  assert.equal(two.slots[1].x, 33);
  assert.equal(two.slots[0].rise, 0);

  const three = layoutRoofSquads([56, 70, 62], 1, 6, 48);
  const lead = three.slots.find((s) => s.idx === 1);
  assert.ok(lead);
  assert.equal(lead.rise, 0);
  // 主队排在首行中位，左队在负侧、右队在正侧
  const left = three.slots.find((s) => s.idx === 0);
  const right = three.slots.find((s) => s.idx === 2);
  assert.ok(left.x < lead.x && lead.x < right.x);

  const four = layoutRoofSquads([60, 60, 60, 60], 0, 6, 48);
  assert.equal(four.slots.filter((s) => s.rise === 0).length, 2);
  assert.equal(four.slots.filter((s) => s.rise === 48).length, 2);
});
