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
    assert.equal(parsed.kills.length, 0); // 录制器不写 Details.UnitDeaths；不伪造时间点战损。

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
