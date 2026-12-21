import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";
import { activityBins } from "../src/replay-activity.ts";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const { computeLiveKD, computeSorties, parseReplayStream, sampleUnitAt, samplePlayerEcon } = await vite.ssrLoadModule("/src/replay.ts");
const { loadUnits } = await vite.ssrLoadModule("/src/units.ts");

const zero = { kills: 0, losses: 0, killPts: 0, lossPts: 0, spawned: 0, exited: 0, alive: 0, alivePts: 0 };
const unit = (netId, team, cost, spawnMs, despawnMs, deathReason) => ({
  netId, team, cost, spawnMs, despawnMs, deathReason, clientId: team + 1, unitId: 1,
});

test("余额回拖到首条记录之前时留空", () => {
  const replay = { econ: new Map([[1, { t: [10, 20], pts: [75, 120], inc: [1, 2] }]]) };
  assert.deepEqual(samplePlayerEcon(replay, 1, 20), { pts: 120, inc: 2 });
  assert.deepEqual(samplePlayerEcon(replay, 1, 19), { pts: 75, inc: 1 });
  assert.equal(samplePlayerEcon(replay, 1, 9), null);
});

test("在场按出动实例计，含搭载步兵，离场、击落和回拖与出勤一致", async t => {
  const units = [{ id: 1, name: "测试", type: "Vehicle", cat: "Combat", cost: 5 }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ units, specs: [], artillerySmoke: {} }));
  await loadUnits();
  const kill = {
    t: 5000, killerTeam: 0, killerClientId: 1, killerNetId: 11,
    victimTeam: 1, victimClientId: 2, victimNetId: 21, victimCost: 220,
  };
  const replay = {
    players: new Map([[1, {}], [2, {}]]),
    units: [
      unit(11, 0, 100, 100, 6000, 1),
      { ...unit(12, 0, 70, 200, 20000, 0), garrison: [{ t: 200, inTransport: true }] },
      unit(21, 1, 220, 1000, 8200, 2), // 击落后还会继续坠落 3.2 秒
    ],
    kills: [kill, { ...kill }],
  };
  assert.deepEqual(computeLiveKD(replay, 99).byTeam, [zero, zero]);
  assert.equal(computeLiveKD(replay, 100).byPlayer.get(1).alive, 1);
  const before = computeLiveKD(replay, 4999);
  assert.deepEqual(before.byTeam[0], { ...zero, spawned: 2, alive: 2, alivePts: 170 });
  assert.equal(before.byTeam[1].alive, 1);
  const down = computeLiveKD(replay, 5000);
  assert.deepEqual(down.byTeam[1], { ...zero, spawned: 1, losses: 1, lossPts: 220 });
  assert.equal(down.byTeam[0].kills, 1);
  assert.equal(down.byTeam[0].alive, 2);
  assert.deepEqual(computeLiveKD(replay, 6000).byPlayer.get(1),
    { ...zero, spawned: 2, alive: 1, alivePts: 70, exited: 1, kills: 1, killPts: 220 });
  for (const ms of [4999, 5000, 6000, 9000, 4999]) {
    for (const team of [0, 1]) {
      const row = computeLiveKD(replay, ms).byTeam[team];
      const { rows } = computeSorties(replay, ms, { team });
      assert.equal(rows[0].count, row.spawned);
      for (const key of ["kills", "killPts", "alive", "losses", "lossPts"]) assert.equal(rows[0][key], row[key]);
    }
  }
  assert.deepEqual(computeLiveKD(replay, 4999), before);
});

// 最小会话流，仅需生成单位。结算时没有收到任何清理包。
async function fixture(details) {
  function spawn(id, client) {
    const packet = [0xd2, 0, 0, 0, 1, 0, 4, 85, 110, 105, 116, id * 2, client * 2, 0];
    const record = [16, 10, 26, packet.length, ...packet];
    return [10, record.length, ...record];
  }
  const model = {
    ClientAlphaIds: [1], ClientBravoIds: [2],
    Details: {
      Units: { 11: { ClientId: 1, InfoIndex: 0 }, 21: { ClientId: 2, InfoIndex: 0 } },
      UnitInfos: [{ UnitId: 1, Cost: 75 }],
      ...details,
    },
  };
  return parseReplayStream({
    has: key => key === "replay_model.json",
    readJSON: async () => model,
    readBytes: async () => Uint8Array.from([...spawn(11, 1), ...spawn(21, 2)]),
  }, { durationMs: 20017 }, 1000);
}

test("仅结算记录退还时，终场才移除，回拖一毫秒仍在场", async () => {
  const replay = await fixture({ FightStatistic: { Data: { 1: { UnitData: { 11: { WasRefunded: true } } } } } });
  const a = replay.unitByNetId.get(11);
  assert.deepEqual(computeLiveKD(replay, 20017).byTeam, [
    { ...zero, spawned: 1, exited: 1 }, { ...zero, spawned: 1, alive: 1, alivePts: 75 },
  ]);
  assert.equal(sampleUnitAt(a, 20017), null);
  assert.ok(sampleUnitAt(a, 20016));
  assert.equal(computeLiveKD(replay, 20016).byTeam[0].alive, 1);
});

test("误伤与无来源战损不为对方增加击毁，时间轴和结算一致", async () => {
  for (const killer of [0, 21, 99, 11]) {
    const replay = await fixture({ UnitDeaths: [{ KillerNetId: killer, VictimNetId: 21, Time: 1 }] });
    const direct = killer === 11 ? 1 : 0;
    const final = computeLiveKD(replay, 20017);
    assert.deepEqual(final.byPlayer.get(2), { ...zero, spawned: 1, losses: 1, lossPts: 75 });
    assert.equal(final.byTeam[0].kills, direct);
    assert.equal(replay.players.get(1).kills, direct);
    assert.equal(replay.players.get(2).kills, 0);
    assert.deepEqual(activityBins(20017, replay.kills, [])[0].kills, [direct, 0]);
    assert.equal(computeSorties(replay, 20017).rows.reduce((n, r) => n + r.kills, 0), direct);
  }
});
