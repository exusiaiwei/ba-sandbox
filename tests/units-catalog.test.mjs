import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createServer } from "vite";
import { createUnitCatalog, loadUnitCatalog } from "../src/units.ts";

const db = JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url), "utf8"));
const current = db.units.find(u => u.id === 57);
// 9d46727 的 57 号班没有改装槽。只保留本例用到的旧表字段。
const earlier = {
  specs: [{ id: 4, nameZh: "装甲旅" }],
  units: [{ id: 57, name: "Mech. Riflemen", cost: 60, arm: [35, 0, 0], weapons: [{ n: "AT4CS-RS" }] }],
};
const loadout = unit => [unit.cost, unit.arm[0], unit.weapons.at(-1).n];

test("同号单位在旧表、新表和改装之间交错查询，默认值与烟幕互相独立", () => {
  const a = createUnitCatalog(earlier);
  const b = createUnitCatalog(db);
  assert.deepEqual(loadout(a.resolve(57)), [60, 35, "AT4CS-RS"]);
  assert.deepEqual(loadout(b.resolve(57)), [50, 30, "AT4CS-RS"]);
  assert.deepEqual(loadout(b.resolve(57, { 814: 3346 })), [60, 35, "M3 MAAWS"]);
  assert.deepEqual(loadout(a.resolve(57, { 814: 3346 })), [60, 35, "AT4CS-RS"]);
  assert.deepEqual(loadout(b.unitDef(57)), [50, 30, "AT4CS-RS"]);
  assert.equal(a.resolve(707), undefined);
  assert.equal(a.gameVersion, "");
  assert.equal(b.gameVersion, db.gameVersion);
  assert.equal(b.replaySmokeAmmo("1.3.0")[73].durMs, 60000);
  assert.deepEqual(a.replaySmokeAmmo("1.3.0"), {});
  assert.equal(b.replaySmokeAmmo()[73].durMs, 40000);
});

test("输入表可继续编辑，各目录的专精、隐蔽、嵌套武器和烟幕为独立快照", () => {
  const data = structuredClone({ ...earlier, artillerySmoke: { 73: { r: 30, durMs: 20000, speed: 280 } } });
  data.units[0].stealth = 0.8;
  const a = createUnitCatalog(data);
  data.units[0].stealth = 0.5;
  data.units[0].weapons[0].n = "B";
  data.specs[0].nameZh = "B";
  data.artillerySmoke[73].r = 40;
  const b = createUnitCatalog(data);
  assert.deepEqual([a.specs[0].nameZh, a.unitDef(57).stealth, a.replaySmokeAmmo()[73].r], ["装甲旅", 0.8, 30]);
  assert.deepEqual([b.specs[0].nameZh, b.unitDef(57).stealth, b.replaySmokeAmmo()[73].r], ["B", 0.5, 40]);
  assert.equal(a.units[0].weapons[0].n, "AT4CS-RS");
  assert.throws(() => { a.resolve(57).weapons[0].n = "C"; }, TypeError);
  assert.throws(() => { b.replaySmokeAmmo()[73].r = 50; }, TypeError);
  assert.throws(() => createUnitCatalog({ units: [current, current], specs: [] }), /重复/);
});

test("取消请求时连迟到的响应体也不会产生目录", async t => {
  const ctrl = new AbortController();
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => {
    assert.equal(signal, ctrl.signal);
    return { ok: true, async json() { ctrl.abort(); return earlier; } };
  });
  await assert.rejects(loadUnitCatalog("old.json", ctrl.signal), { name: "AbortError" });
  await assert.rejects(loadUnitCatalog("old.json", ctrl.signal), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 1);
});

test("默认加载可重试且共享请求，独立目录的失败和迟到不替换编辑器的单位表", async t => {
  const vite = await createServer({
    configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
  });
  t.after(() => vite.close());
  const api = await vite.ssrLoadModule("/src/units.ts");
  let reply, count = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (url === "old.json") return new Promise(resolve => { reply = resolve; });
    if (url === "missing.json" || ++count === 1) return new Response(null, { status: 404 });
    return Response.json(db);
  });
  const slow = api.loadUnitCatalog("old.json");
  await assert.rejects(api.loadUnits(), /404/);
  const [a, b] = await Promise.all([api.loadUnits(), api.loadUnits()]);
  assert.equal(count, 2);
  assert.equal(a, b);
  assert.equal(api.unitDef(57), a.find(unit => unit.id === 57));
  await assert.rejects(api.loadUnitCatalog("missing.json"), /404/);
  reply(Response.json(earlier));
  assert.equal((await slow).resolve(57).cost, 60);
  assert.equal(api.unitDef(57).cost, 50);
  assert.equal(api.unitGameVersion, db.gameVersion);
  assert.equal(api.SPECS.length, db.specs.length);
  assert.equal(api.replaySmokeAmmo()[73].durMs, 40000);
});
