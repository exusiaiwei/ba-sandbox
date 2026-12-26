import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createServer } from "vite";
import { bindLocalUnits, environmentIds, loadSiteEnvironment, SITE_PROFILE } from "../src/environment.ts";
import { validateUnitData } from "../src/catalog-validation.ts";

// 真实 Vite 清单和随仓库发布的数据。只在内存中模拟 HTTP，不启动服务或下载资源。
const vite = await createServer({
  base: "/ba-sandbox/", server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const site = await vite.ssrLoadModule("/src/environment.ts");
const manifest = JSON.parse(vite.config.define.__SITE_ENVIRONMENT__);
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).buffer;
const read = path => readFileSync(new URL("../public/" + path, import.meta.url));
const db = JSON.parse(read("units.json"));
const sample = () => ({
  specs: structuredClone(db.specs),
  units: [structuredClone(db.units.find(u => u.id === 57))],
});

function online(t) {
  return t.mock.method(globalThis, "fetch", async url => {
    assert.match(url, /^\/ba-sandbox\/(units|maps\/index)\.json\?v=[0-9a-f]{16}$/);
    return new Response(read(url.split("?")[0].slice("/ba-sandbox/".length)));
  });
}

test("Vite 子目录装配正式版，缺战斗卡仍可规划，清单与地图不可改写", async t => {
  const served = online(t);
  const a = await site.loadSiteEnvironment();
  assert.equal(served.mock.callCount(), 2);
  assert.deepEqual(a.capabilities, { planning: true, replay: true, combat: false });
  assert.equal(a.gameVersion, db.gameVersion);
  assert.equal(a.source, "site");
  assert.equal(a.rulesId, SITE_PROFILE.rulesId);
  assert.equal(a.maps.length, Object.keys(a.mapRevisions).length);
  assert.notEqual(a.mapRevisions["black-coast"], a.mapRevisions["coal-mountain"]);
  assert.ok(a.rulesRevision && a.decoderRevision && a.modelsRevision && a.iconsRevision);
  assert.throws(() => { a.maps[0].size[0] = 0; }, TypeError);
  assert.throws(() => { a.mapRevisions["black-coast"] = "bad"; }, TypeError);
  assert.throws(() => { a.rules.forestHeight = 5; }, TypeError);
  assert.equal((await site.loadSiteEnvironment()).envId, a.envId);
});

test("本机旧表不联网，忽略外部路径与规则，继承站点地形和规则并独立绑定", async t => {
  const served = online(t);
  const a = await site.loadSiteEnvironment();
  const data = sample();
  const u = data.units[0];
  u.arm[0] = 35;
  u.cost = 60;
  delete u.mods;
  data.rules = { forestHeight: 8 };
  data.mapRoot = "https://example.invalid/";
  data.decoderId = "unknown";
  const b = await bindLocalUnits(a, bytes(data));
  assert.equal(b.gameVersion, "");
  assert.equal(b.source, "local");
  assert.notEqual(b.envId, a.envId);
  assert.notEqual(b.unitsRevision, a.unitsRevision);
  assert.equal(b.envId, (await bindLocalUnits(a, bytes(data))).envId);
  assert.equal(b.maps, a.maps);
  assert.equal(b.rules, a.rules);
  assert.equal(b.decoderId, a.decoderId);
  assert.equal(b.mapRoot, undefined);
  assert.equal(b.catalog.resolve(57).arm[0], 35);
  assert.equal(a.catalog.resolve(57).arm[0], 30);
  u.arm[0] = 34;
  assert.notEqual((await bindLocalUnits(a, bytes(data))).envId, b.envId);
  assert.equal(b.catalog.resolve(57).arm[0], 35);
  assert.equal(served.mock.callCount(), 2);
});

test("无效环境与未知协议在请求前拒绝", async t => {
  const served = online(t);
  try {
    for (const [patch, expected] of [
      [{ schema: 99 }, /版本/], [{ gameVersion: "other" }, /版本/],
      [{ rulesId: "unknown" }, /未知视野规则/], [{ decoderId: "unknown" }, /未知回放协议/],
      [{ unitsRevision: "" }, /资源修订/], [{ rules: {} }, /缺少视野参数/],
    ]) {
      globalThis.__SITE_ENVIRONMENT__ = { ...manifest, ...patch };
      await assert.rejects(loadSiteEnvironment(), expected);
    }
    assert.equal(served.mock.callCount(), 0);
  } finally {
    delete globalThis.__SITE_ENVIRONMENT__;
  }
});

test("拒绝缺表、内容修订漂移与迟到的数据", async t => {
  const controller = new AbortController();
  const served = t.mock.method(globalThis, "fetch", async url =>
    url.includes("units.json") ? new Response("", { status: 404 }) : new Response(read("maps/index.json")));
  await assert.rejects(site.loadSiteEnvironment(), /units.json.*404/);
  served.mock.mockImplementation(async url => new Response(url.includes("units.json") ? "{}" : read("maps/index.json")));
  await assert.rejects(site.loadSiteEnvironment(), /内容与环境修订不匹配/);
  served.mock.mockImplementation(async () => ({ ok: true, async arrayBuffer() { controller.abort(); return bytes({}); } }));
  await assert.rejects(site.loadSiteEnvironment(controller.signal), { name: "AbortError" });
  await assert.rejects(bindLocalUnits({}, bytes({}), controller.signal), { name: "AbortError" });
  await assert.rejects(bindLocalUnits({}, new ArrayBuffer(8)), /JSON/);
});

test("本机表校验覆盖默认挂载、专精引用、装备数值和可显示字段", () => {
  const bad = "<em>1</em>";
  for (const edit of [
    u => u.mods[0].def = -1,
    u => u.mods[0].opts.push(u.mods[0].opts[0]),
    u => u.mods[0].opts[0].arm = [1, bad, 3],
    u => u.mods[0].opts[0].c = NaN,
    u => u.mods[0].opts[0].w = [{ ...u.weapons[0], pen: bad }],
    u => u.specs = [-1],
    u => u.cost = bad,
    u => u.vision[0] = Infinity,
    u => u.stealth = 0,
    u => u.weapons[0].pen = bad,
    u => u.name = {},
    u => u.flight = [{ id: 1, name: "test", kind: 20, min: 1, max: 10, velocity: bad }],
  ]) {
    const data = sample();
    edit(data.units[0]);
    assert.throws(() => validateUnitData(data), /单位表内容无效/);
  }
  assert.throws(() => validateUnitData({ ...sample(), artillerySmoke: { 3: { r: bad } } }), /炮击烟幕/);
});

test("本机换表不继承上一份目录绑定的战斗卡", async t => {
  online(t);
  const a = await site.loadSiteEnvironment();
  const armed = { ...a, capabilities: { ...a.capabilities, combat: true } };
  const b = await bindLocalUnits(armed, bytes(sample()));
  assert.deepEqual(b.capabilities, { planning: true, replay: true, combat: false });
  assert.equal(armed.capabilities.combat, true);
});

test("规划按游戏数据和参数兼容，共享复盘锁定实现，显示更新只换资源修订", async t => {
  online(t);
  const original = await site.loadSiteEnvironment();
  const load = async patch => ({ ...original, ...patch, ...await environmentIds({ ...manifest, ...patch }) });
  const changed = "1234567890abcdef";
  const { makePlan, assertPlanCompatible } = await import("../src/plan-document.ts");
  const plan = makePlan(original, []);
  assert.notEqual(original.envId, original.replayEnvId);
  for (const key of ["modelsRevision", "iconsRevision", "mapArtRevision"]) {
    const shown = await load({ [key]: changed });
    assert.notEqual(shown.displayRevision, original.displayRevision);
    assert.equal(shown.envId, original.envId);
    assert.equal(shown.replayEnvId, original.replayEnvId);
    assertPlanCompatible(plan, shown);
  }
  for (const key of ["rulesRevision", "decoderRevision"]) {
    const fixed = await load({ [key]: changed });
    assert.equal(fixed.envId, original.envId);
    assert.notEqual(fixed.replayEnvId, original.replayEnvId);
    assert.equal(fixed.displayRevision, original.displayRevision);
    assertPlanCompatible(plan, fixed);
    const local = await bindLocalUnits(fixed, bytes(sample()));
    const other = await bindLocalUnits(original, bytes(sample()));
    assert.equal(local.envId, other.envId);
    assert.notEqual(local.replayEnvId, other.replayEnvId);
  }
  const next = await load({ rules: { ...manifest.rules, forestCover: 4 } });
  assert.notEqual(next.envId, original.envId);
  assert.notEqual(next.replayEnvId, original.replayEnvId);
  assert.throws(() => assertPlanCompatible(plan, next), /迁移/);
  const mapRevisions = { ...manifest.mapRevisions, "black-coast": changed };
  const input = JSON.stringify([manifest.mapIndexRevision, Object.entries(mapRevisions).sort()]);
  const { createHash } = await import("node:crypto");
  const mapSetRevision = createHash("sha256").update(input).digest("hex").slice(0, 16);
  const moved = await load({ mapRevisions, mapSetRevision });
  assert.notEqual(moved.envId, original.envId);
  assert.notEqual(moved.replayEnvId, original.replayEnvId);
  assert.throws(() => assertPlanCompatible(plan, moved), /迁移/);
});

test("纯绘制资源不改变地图兼容性，未知文件保守处理", async () => {
  const { isMapArt } = await import("../src/map-revision.ts");
  for (const f of ["tactical.png", "trees.bin"]) assert.ok(isMapArt("maps/x/" + f));
  for (const f of ["map.json", "height.png", "landcover.png", "buildings.bin", "roads.bin", "navigation.bin", "new.bin"]) {
    assert.equal(isMapArt("maps/x/" + f), false);
  }
});
