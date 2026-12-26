import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { createServer } from "vite";

// 端到端样本是本机真实的 Freedom Arrow / ArrowReplay 录制包，含玩家信息，不提交进仓库。
// 设置 FA_REPLAY_DIR 指向样本目录；可选 FA_REPLAY_LONG 指向含 AI 代发实体与隐藏单位的大型录制。
// 未提供样本的环境跳过这两个集成用例；原版测试、FA 数据与模式隔离用例照常执行。
const replayDir = process.env.FA_REPLAY_DIR || "";
const sample = replayDir ? join(replayDir, "AA_2026-12-11_01-04_PVE__1-5_any___________pla______10122033.replay.zip") : "";
const hasSample = Boolean(sample) && existsSync(sample);
const longSample = process.env.FA_REPLAY_LONG || "";
const hasLongSample = Boolean(longSample) && existsSync(longSample);

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const replay = await vite.ssrLoadModule("/src/replay.ts");
const registry = await vite.ssrLoadModule("/src/units.ts");
const maps = JSON.parse(readFileSync(new URL("../public/maps/index.json", import.meta.url), "utf8"));
const vanilla = JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url), "utf8"));
const faDb = JSON.parse(readFileSync(new URL("../public/fa/units.json", import.meta.url), "utf8"));
const iconManifest = JSON.parse(readFileSync(new URL("../public/fa/icons/index.json", import.meta.url), "utf8"));
const defs = new Map(faDb.units.map(u => [u.id, u]));

function storedZip(files) {
  const locals = [];
  const central = [];
  let localOffset = 0;
  for (const [name, contents] of Object.entries(files)) {
    const filename = Buffer.from(name);
    const bytes = Buffer.from(contents);
    const local = Buffer.alloc(30 + filename.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    filename.copy(local, 30);
    locals.push(local, bytes);

    const entry = Buffer.alloc(46 + filename.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0, 8);
    entry.writeUInt16LE(0, 10);
    entry.writeUInt32LE(bytes.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE(localOffset, 42);
    filename.copy(entry, 46);
    central.push(entry);
    localOffset += local.length + bytes.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("FA 上传识别优先使用明确元数据，并以 ArrowReplay 的 FA 单位签名兜底", () => {
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "ArrowReplay", aaVersion: "0.7.4-fa.1" }, {}), true);
  assert.equal(replay.isFreedomArrowReplay({ modName: "Freedom Arrow" }, {}), true);
  assert.equal(replay.isFreedomArrowReplay({ scenarioName: "Freedom Arrow mission" }, {}), false);
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "ArrowReplay", scenarioName: "自由之箭" }, {}), true);
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "ArrowReplay" }, {
    Summary: { Participants: [{ Country: 4, Specs: "EhE=" }] }, Details: { UnitInfos: [] },
  }), true);
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "ArrowReplay", aaVersion: "0.7.4-fast" }, {}), false);
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "ArrowReplay", aaVersion: "0.7.4" }, {
    Details: { UnitInfos: [{ UnitId: 913 }, { UnitId: 977 }] },
  }), true);
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "ArrowReplay", aaVersion: "0.7.4" }, {
    Details: { UnitInfos: [{ UnitId: 300 }, { UnitId: 421 }] },
  }), false);
  assert.equal(replay.isFreedomArrowReplay({ aaRecorder: "OtherRecorder" }, {
    Details: { UnitInfos: [{ UnitId: 913 }, { UnitId: 977 }] },
  }), false);
});

test("损坏或异局 FA 结算文件会降级到普通来源识别", async () => {
  const metadata = JSON.stringify({ fightId: 9, aaRecorder: "ArrowReplay", aaVersion: "0.7.4", scenarioName: "Custom Mission" });
  const model = JSON.stringify({ Id: 9, ScenarioName: "Custom Mission" });
  const peek = async match => replay.peekReplayZip(storedZip({ "metadata.json": metadata,
    "replay_model.json": model, "freedom-arrow/match.json": match }));
  assert.equal((await peek("{bad json")).header.isFreedomArrow, false);
  assert.equal((await peek(JSON.stringify({ fight: 10, alpha: 304, bravo: 0 }))).header.isFreedomArrow, false);
  const valid = await peek(JSON.stringify({ fight: 9, alpha: 304, bravo: 0 }));
  assert.equal(valid.header.isFreedomArrow, true);
  assert.deepEqual([valid.header.faMatch.alpha, valid.header.faMatch.bravo], [304, 0]);
});

/** 模拟回放视图进入 FA 模式所做的事：预取 FA 注册表并临时启用，结束后恢复原版。 */
async function activateFaForReplay(t) {
  const fetchMock = t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input);
    if (url.endsWith("fa/units.json")) return Response.json(faDb);
    if (url.endsWith("units.json")) return Response.json(vanilla);
    throw new Error(`unexpected fetch ${url}`);
  });
  await registry.loadUnits();
  await registry.prepareFreedomArrowUnits();
  registry.setFreedomArrowUnits(true);
  return fetchMock;
}

test("FA 新专精只在 FA 数据与 FA 回放中生效，原版专精表保持 12 个", () => {
  assert.equal(Object.keys(replay.SPEC_ZH).length, 12);
  assert.equal(replay.SPEC_ZH[17], undefined);
  assert.equal(registry.SPEC_SHORT[70], undefined);
  assert.equal(faDb.specs.find(s => s.id === 17).shortZh, "空军");
  assert.equal(faDb.specs.find(s => s.id === 19).shortZh, "火箭预备");
  assert.equal(faDb.specs.find(s => s.id === 21).shortZh, "中合成");
  assert.equal(faDb.specs.find(s => s.id === 70).shortZh, "轻合成");
  assert.equal(faDb.specs.find(s => s.id === 80).shortZh, "英国");
});

test("FA 0.9.15 机制包保留胜利条件、雷达参数、能力余量与旧挂载", () => {
  const { mechanics } = faDb;
  assert.deepEqual([mechanics.conquest.scoring, mechanics.conquest.contested, mechanics.conquest.ending,
    mechanics.conquest.openingDelaySeconds, mechanics.conquest.tickSeconds, mechanics.conquest.scoreLimit],
  ["advantage", "exclude", "score_or_time", 300, 30, 300]);
  assert.equal(mechanics.detection.version, faDb.modVersion);
  assert.equal(mechanics.detection.buildingCover, 3.5);
  assert.equal(mechanics.detection.groundOpticsCaps[1375], 1075);
  assert.deepEqual(mechanics.radar[58], { optics: [1.5, 2, 1.25], range: [1.5, 1, 1.25] });
  assert.equal(mechanics.units[902].smoke, 2000194);
  assert.equal(mechanics.units[902].smokeCount, 1);
  const z10 = defs.get(913);
  const oldLoadout = z10.mods[0].opts.find(o => o.id === 24493);
  assert.ok(oldLoadout);
  assert.deepEqual(oldLoadout.w.map(w => w.ammoId), [2017053, 2017060]);
});

test("FA/ArrowReplay 录制包可识别来源、国家队与隐藏班组", { skip: !hasSample }, async (t) => {
  await activateFaForReplay(t);
  try {
    const raw = readFileSync(sample);
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const { zip, header } = await replay.peekReplayZip(buf);
    assert.equal(header.isFreedomArrow, true);
    assert.equal(header.recorder, "ArrowReplay");
    assert.equal(header.recorderVersion, "0.7.4-fa.1");
    assert.equal(header.recordingGameVersion, "1.3.0.1");
    assert.match(header.scenarioName, /自由之箭/);
    assert.equal(replay.replaySourceLabel(header), "Freedom Arrow 0.7.4-fa.1");
    assert.equal(replay.replaySourceLabel({ recorder: "ArrowReplay" }), "");
    assert.equal(replay.matchReplayMap(header, maps).slug, "jelgavas-pils");

    const parsed = await replay.parseReplayStream(zip, header, 200, []);
    assert.equal(parsed.players.size, 4);
    const doyo = parsed.players.get(115744);
    assert.deepEqual([doyo.name, doyo.team, doyo.country, doyo.specs, doyo.unitsSpawned], ["DOYO", 0, "中国", ["轻合成", "空军"], 3]);
    assert.deepEqual(parsed.players.get(115423).specs, ["火箭预备", "中合成"]);
    const bot = parsed.players.get(-8);
    assert.deepEqual([bot.name, bot.team, bot.country, bot.specs], ["Bot 0", 1, "俄罗斯", ["近坦"]]);

    // 飞行员乘员不上屏、不计入出动；可见单位全部能在 FA 数据中按 ID 查到。
    assert.equal(parsed.units.length, 3);
    assert.ok(!parsed.units.some(u => [325, 326, 327].includes(u.unitId)));
    assert.deepEqual([...new Set(parsed.units.map(u => u.unitId))].sort((a, b) => a - b), [913, 1241]);
    assert.deepEqual(parsed.units.map(u => defs.get(u.unitId).name), ["J-11BHG", "Z-10K", "J-11BHG"]);
    assert.ok(parsed.shots.length > 0 && parsed.missiles.length > 0);
    // FA 回放轨迹用 FA 注册表解析：Z-10K 属性取自 FA 数据，图标键来自 FA 清单。
    const z10 = registry.unitDef(913);
    assert.equal(z10.name, "Z-10K");
    assert.ok(iconManifest.icons[z10.icon]?.file.endsWith(".svg"));
  } finally {
    registry.setFreedomArrowUnits(false);
    assert.equal(registry.unitGameVersion, "1.5.0.1");
  }
});

test("大型 FA 回放按真实归属区分玩家与 AI，场景单位可反查到名称和 SVG 图标", { skip: !hasLongSample }, async (t) => {
  await activateFaForReplay(t);
  try {
    const raw = readFileSync(longSample);
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const { zip, header } = await replay.peekReplayZip(buf);
    assert.equal(header.clientVersion, "1.5.0.1");
    assert.equal(header.isFreedomArrow, true);
    assert.equal(replay.matchReplayMap(header, maps).slug, "kaliningrad");

    const parsed = await replay.parseReplayStream(zip, header, 200, []);
    // Bot 的实体常由房主的连接代发；cdata.fn4 才是归属。统计到每个真实归属的实体数。
    const count = id => parsed.units.filter(u => u.clientId === id).length;
    assert.deepEqual([count(115744), count(115850), count(115423), count(-8), count(-9)], [222, 149, 130, 405, 519]);
    assert.deepEqual([...parsed.players.values()].map(p => [p.id, p.team, p.unitsSpawned]), [
      [115744, 0, 222], [115850, 0, 149], [115423, 0, 130], [-8, 1, 405], [-9, 1, 519],
    ]);
    assert.equal(parsed.units.length, 1858);
    assert.equal(parsed.units.filter(u => u.team === 1).length, 924);
    assert.equal(parsed.kills.length, 959);
    assert.equal(parsed.kills.filter(k => !k.unscored).length, 902);
    const { Summary } = await zip.readJSON("replay_model.json");
    const kd = replay.computeLiveKD(parsed, header.durationMs);
    for (const { Id, Destructions, Losses } of Summary.Participants) {
      const row = kd.byPlayer.get(Id);
      assert.deepEqual([row.kills, row.losses], [Destructions, Losses]);
      assert.equal(row.spawned, parsed.players.get(Id).unitsSpawned);
    }
    assert.deepEqual(kd.byTeam.map(row => [row.kills, row.losses]), [[787, 115], [115, 787]]);
    assert.equal(parsed.shots.length, 8597 + 3556 + 1032);
    assert.equal(parsed.shots.filter(s => parsed.unitByNetId.get(s.shooterNetId)?.clientId === 115850).length, 3787);
    assert.equal(parsed.missiles.filter(m => m.team === 1).length, 491);
    assert.equal(parsed.supplies.filter(s => s.team === 1).length, 17);
    assert.equal(parsed.smokes.length, 55);
    assert.equal(parsed.smokes.filter(s => s.r === 35 && s.endT - s.t === 15000).length, 51);
    assert.equal(parsed.units.filter(u => u.fa.refundMs !== undefined).length, 684);
    assert.deepEqual(parsed.unitByNetId.get(448869).fa.radar.slice(0, 2), [
      { t: 7673, active: true }, { t: 330546, active: false },
    ]);
    assert.deepEqual(parsed.unitByNetId.get(450046).fa.shots[0], { t: 364940, flash: 1.4 });
    assert.equal(parsed.units.filter(u => u.fa.locks.length).length, 647);
    assert.equal(parsed.kills[0].t, 352745);
    for (const [time, kills] of [[352744, 0], [352745, 1], [352744, 0]]) {
      assert.equal(replay.computeLiveKD(parsed, time).byTeam[1].kills, kills);
    }

    // 全量 ID 可查；飞行员/机组已剔除；隐藏场景单位具有实际名称、类别与已部署的原生 SVG。
    const ids = [...new Set(parsed.units.map(u => u.unitId))];
    assert.deepEqual(ids.filter(id => !defs.has(id)), []);
    assert.ok(!ids.some(id => [322, 323, 324, 325, 326, 327, 487].includes(id)));
    for (const [id, name, key] of [[497, "Civilians", "zmb-civilians-label"], [330, "LHA-6", "us-lha-ship-label"], [321, "Arleigh Burke", "us-alreight-burk-label"], [433, "G-Wagen", "us-ifav-m2-label"], [140, "LCAC", "us-lcac-label"], [496, "Police", "zmb-police-label"]]) {
      const u = defs.get(id);
      assert.equal(u.name, name);
      assert.equal(u.hidden, true);
      assert.equal(u.icon, key);
      assert.equal(iconManifest.icons[key].file, `${key}.svg`);
    }
  } finally {
    registry.setFreedomArrowUnits(false);
    assert.equal(registry.unitGameVersion, "1.5.0.1");
  }
});
