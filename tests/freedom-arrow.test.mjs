import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createServer } from "vite";

// FA 数据包随站点分发，但只有识别到 FA 回放时才按需读取；原版数据与测试保持独立。
const vanilla = JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url), "utf8"));
const db = JSON.parse(readFileSync(new URL("../public/fa/units.json", import.meta.url), "utf8"));
const iconIndex = JSON.parse(readFileSync(new URL("../public/fa/icons/index.json", import.meta.url), "utf8"));
const units = new Map(db.units.map(u => [u.id, u]));
const visible = db.units.filter(u => !u.hidden);

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const registry = await vite.ssrLoadModule("/src/units.ts");

test("FA 0.9.15 数据包独立描述断箭 1.5.0.2 上的可选单位与回放专用单位", () => {
  assert.equal(db.modName, "Freedom Arrow");
  assert.equal(db.modVersion, "0.9.15");
  assert.equal(db.gameVersion, "1.5.0.2");
  assert.equal(db.units.length, 909);
  assert.equal(visible.length, 689);
  assert.equal(db.specs.length, 22);
  const byNation = Object.fromEntries(["ru", "us", "cn", "eu"].map(n => [n, visible.filter(u => u.nation === n).length]));
  assert.deepEqual(byNation, { ru: 223, us: 250, cn: 201, eu: 15 });
  assert.deepEqual(visible.filter(u => u.nation === "cn").flatMap(u => u.specs).reduce((m, id) => m.add(id), new Set()),
    new Set([17, 18, 19, 20, 21, 70]));
  assert.equal(db.specs.find(s => s.id === 17).nameZh, "解放军空军");
  assert.equal(db.specs.find(s => s.id === 70).shortZh, "轻合成");
  assert.equal(db.specs.find(s => s.id === 23).nation, "us");
  assert.equal(db.specs.find(s => s.id === 80).nation, "eu");
  assert.equal(registry.SPECS.length, 0, "读取 FA JSON 不应切换注册表");
  assert.equal(registry.unitGameVersion, "");
  assert.equal(registry.SPEC_SHORT[17], undefined, "原版专精表不混入 FA 专精");
});

test("FA 单位数据保留上游字段并包含新增解放军与回放专用单位的真实参数", () => {
  const zbd = units.get(902);
  assert.deepEqual([zbd.name, zbd.nation, zbd.cat, zbd.role, zbd.cost, zbd.stealth], ["ZBD-04A", "cn", "Combat", "IFV", 65, 1]);
  assert.deepEqual(zbd.specs, [18]);
  assert.deepEqual(zbd.vision, [800, 800, 1000]);
  assert.deepEqual(zbd.speed, [60, 45]);
  assert.deepEqual(zbd.arm, [12, 100, 350]);
  assert.ok(zbd.weapons.some(w => /HJ-9/.test(w.n) && /HJ-9/.test(w.a) && w.g && w.pen === 600));
  assert.ok(zbd.weapons.some(w => w.n === "ZPT-99 30 mm" && w.a === "ZPT-99 30 mm AP" && w.pen === 100));

  const j16 = units.get(977);
  assert.deepEqual([j16.name, j16.nation, j16.cost], ["J-16D", "cn", 195]);
  assert.ok(j16.weapons.some(w => w.n === "PL-15"));
  assert.ok(j16.ab.includes("ECM 40%"));
  assert.equal(units.get(316).mods[0].opts.find(o => o.id === 3058).n, "4x FAB-500ShL高阻炸弹");
  assert.equal(j16.mods[0].opts.find(o => o.id === 24619).n, "Standoff strike");
  assert.ok(units.get(977).flight?.some(a => a.kind === 200));

  // 上游的班组人数、FA 的单位改装与武器替换仍共同生效。
  const engineers = units.get(146);
  assert.deepEqual([engineers.cost, engineers.arm[0], engineers.men], [45, 30, 6]);
  const close = registry.resolveUnit(engineers, registry.optionIdsToMods(engineers, [3348]));
  assert.deepEqual([close.name, close.cost, close.arm[0], close.men], ["Mech. Engineers CQC", 45, 35, 7]);
  assert.ok(close.weapons.some(w => w.n === "M72A10 LAW"));
  const jet = registry.resolveUnit(j16, registry.optionIdsToMods(j16, [24619]));
  assert.deepEqual([jet.name, jet.cost, jet.vision[2]], ["J-16D", 280, 7250]);
  assert.deepEqual(jet.weapons.map(w => w.n).sort(), ["AKF-98A", "PL-10", "PL-12"]);
  assert.ok(db.units.every(u => (u.mods ?? []).every(m => m.slot !== "Stealth coating")));
  assert.ok(Object.values(db.artillerySmoke).every(a => a.durMs === 60000));
  assert.ok(db.artillerySmoke[2021528], "FA 新增的解放军炮击烟幕应进入 FA 回放弹药表");

  for (const [id, name, key, nation] of [
    [369, "AGS-17 Plamya", "ru-ags-17-label", "ru"],
    [497, "Civilians", "zmb-civilians-label", "other"],
    [490, "Walkers", "zmb-walker-label", "other"],
    [330, "LHA-6", "us-lha-ship-label", "us"],
    [140, "LCAC", "us-lcac-label", "us"],
    [443, "CV-9035", "blt-cv9035-label", "us"],
    [118, "Reservisty", "ru-reservist-label", "ru"],
  ]) {
    const u = units.get(id);
    assert.equal(u.name, name);
    assert.equal(u.hidden, true);
    assert.equal(u.icon, key);
    assert.equal(u.nation, nation);
  }
  // 飞行员与机组仍是内部实体，不进入可显示单位库。
  for (const id of [322, 323, 324, 325, 326, 327, 487]) assert.equal(units.get(id), undefined);
});

test("FA 图标由原始来源生成并去重为自包含 SVG，清单与文件哈希一致", () => {
  assert.equal(iconIndex.schema, 4);
  assert.equal(Object.keys(iconIndex.icons).length, 595);
  assert.match(iconIndex.generator, /^Self-contained upstream original SVG masters.*Potrace.*verbatim original PNG masters/);
  const iconDir = new URL("../public/fa/icons/", import.meta.url);
  const byType = {};
  for (const [key, info] of Object.entries(iconIndex.icons)) {
    assert.equal(info.file, `${key}.svg`);
    const bytes = readFileSync(new URL(info.file, iconDir));
    const text = bytes.toString("utf8");
    assert.match(text, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, info.file);
    assert.ok(!/<image\b|href=/.test(text), info.file);
    assert.ok(info.provenance.width > 0 && info.provenance.height > 0, info.file);
    assert.equal(info.provenance.node_id, undefined);
    assert.match(info.provenance.source, /^(embedded:FreedomArrow\.Runtime\.dll\/|native:)/, info.file);
    assert.match(info.provenance.source_sha256, /^[0-9a-f]{64}$/, info.file);
    const p = info.provenance;
    byType[p.type] = (byType[p.type] ?? 0) + 1;
    if (p.type === "upstream-original-svg") {
      assert.equal(createHash("sha256").update(bytes).digest("hex"), p.upstream.sha256, info.file);
      assert.equal(p.upstream.repo, "Cole-Graham/freedom-arrow");
      assert.match(p.upstream.path, /^tools\/pla-specs\/white-unit-icons\/.+\.svg$/);
    } else {
      assert.equal(p.type, "potrace-traced-svg");
      assert.equal(createHash("sha256").update(bytes).digest("hex"), p.svg_sha256, info.file);
      assert.equal(p.trace.tool, "potrace (potracer Python)");
      assert.ok(p.trace.curves > 0 && p.trace.segments > 0, info.file);
    }
  }
  assert.deepEqual(byType, { "upstream-original-svg": 7, "potrace-traced-svg": 588 });
  // 689 个可选单位共用 524 个去重图标；含隐藏记录的 909 条记录合计 595 幅。
  assert.equal(new Set(visible.map(u => u.icon)).size, 524);
  assert.equal(new Set(db.units.map(u => u.icon)).size, 595);
  assert.ok(db.units.every(u => iconIndex.icons[u.icon]));
  assert.equal(iconIndex.aliases["fa-pla-veh-j16"], "fa-pla-veh-j11");
  assert.equal(iconIndex.icons["fa-pla-veh-j16"], undefined);
  assert.deepEqual([units.get(923).icon, units.get(1242).icon], ["fa-pla-veh-j11", "fa-pla-veh-j11"]);
  assert.ok(existsSync(new URL("../public/fa/icons/fa-pla-veh-j11.svg", import.meta.url)));
  assert.ok(!existsSync(new URL("../public/fa/icons/fa-pla-veh-j16.svg", import.meta.url)));
  assert.ok(!existsSync(new URL("../public/fa/icons/fa-pla-veh-j11.png", import.meta.url)));
  assert.equal(iconIndex.icons["us-bradley-a2-label"].provenance.type, "potrace-traced-svg");
  assert.match(iconIndex.icons["dlc3-s400-x4-label"].provenance.source, /^native:dlc_3/);
  for (const key of ["zmb-civilians-label", "us-lha-ship-label", "blt-cv9035-label", "ru-zubr-label"]) {
    assert.equal(iconIndex.icons[key].provenance.type, "potrace-traced-svg");
    assert.match(iconIndex.icons[key].provenance.source, /^native:unitlabels_assets_all\//);
  }
});

test("原版启动只读原版数据；FA 数据仅在进入 FA 回放时激活，退出后完整恢复", async (t) => {
  const requested = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const url = String(input).replace(/\?.*$/, "");
    requested.push(url);
    if (url.endsWith("fa/units.json")) return Response.json(db);
    if (url.endsWith("units.json")) return Response.json(vanilla);
    throw new Error(`unexpected fetch ${url}`);
  });

  const baseList = await registry.loadUnits();
  // 原版启动路径：版本、474 条原版记录、12 个原版专精，不请求任何 FA 资源。
  assert.equal(baseList.length, vanilla.units.length);
  assert.equal(baseList.length, 474);
  assert.equal(registry.unitGameVersion, "1.5.0.1");
  assert.equal(registry.SPECS.length, 12);
  assert.equal(registry.unitDef(902), undefined);
  assert.deepEqual([registry.unitDef(57).cost, registry.unitDef(57).men], [50, 6]);
  assert.equal(registry.unitDef(57).icon, undefined);
  assert.equal(registry.replaySmokeAmmo("1.5.0.2")[2021528], undefined);
  assert.equal(requested.filter(u => u.includes("/fa/")).length, 0);
  assert.equal(requested.length, 1);

  await registry.prepareFreedomArrowUnits();
  assert.equal(requested.filter(u => u.includes("/fa/units.json")).length, 1);
  // 预取完成但尚未进入回放：当前注册表必须仍是原版。
  assert.equal(registry.unitGameVersion, "1.5.0.1");
  assert.equal(registry.unitDef(902), undefined);

  registry.setFreedomArrowUnits(true);
  assert.equal(registry.unitGameVersion, "1.5.0.2");
  assert.equal(registry.SPECS.length, 22);
  assert.deepEqual([registry.unitDef(902).name, registry.unitDef(902).cost, registry.unitDef(902).icon], ["ZBD-04A", 65, "fa-pla-veh-zbd04"]);
  assert.deepEqual([registry.unitDef(369).name, registry.unitDef(369).hidden], ["AGS-17 Plamya", true]);
  assert.equal(registry.specShort(17), "空军");
  assert.equal(registry.unitDef(57).cost, 40);
  assert.ok(registry.replaySmokeAmmo("1.5.0.2")[2021528]);

  registry.setFreedomArrowUnits(false);
  assert.equal(registry.unitGameVersion, "1.5.0.1");
  assert.equal(registry.SPECS.length, 12);
  assert.equal(registry.unitDef(902), undefined);
  assert.deepEqual([registry.unitDef(57).cost, registry.unitDef(57).men, registry.unitDef(57).icon], [50, 6, undefined]);
  assert.equal(registry.replaySmokeAmmo("1.5.0.2")[2021528], undefined);
  // 同一会话再次加载 FA 回放只切换内存注册表，不重复请求数据包。
  registry.setFreedomArrowUnits(true);
  assert.equal(registry.unitDef(902).name, "ZBD-04A");
  registry.setFreedomArrowUnits(false);
  assert.equal(requested.filter(u => u.includes("/fa/units.json")).length, 1);
});
