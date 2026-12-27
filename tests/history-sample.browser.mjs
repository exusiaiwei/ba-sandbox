// node --experimental-strip-types tests/history-sample.browser.mjs [Playwright index.mjs]
// 临时浏览器上下文，没有房间、上传或第三方资源。私看使用仓库自带的合成录像。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { clip, fixture } from "./history-fixture.mjs";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  const site = JSON.parse(vite.config.define.__SITE_ENVIRONMENT__);
  const { bytes, plan, manifest } = fixture(site.mapRevisions["black-coast"]);
  const json = (name, buffer) => ({ name, buffer, mimeType: "application/json" });
  const units = json("units.json", bytes);
  const original = json("plan.json", Buffer.from(JSON.stringify(plan)));
  const other = json("other.json", readFileSync(new URL("../public/units.json", import.meta.url)));
  console.log(manifest.commit ? "本地 Git " + manifest.commit : "无历史对象，合成表");
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 0.5 });
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { console.error(d.message()); errors.push(d.message()); await d.dismiss(); });
  page.on("request", r => { if (r.method() === "POST") errors.push(r.url()); });
  await page.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { shadows: false, trees: false, buildings: false },
  })));
  await page.goto(vite.resolvedUrls.local[0] + "?catalogLab=1#black-coast", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.hf && document.getElementById("loading").hidden);
  const snapshot = () => page.evaluate(() => JSON.parse(sb.store.exportJSON()));
  const camera = () => page.evaluate(() => sb.view.getCam());
  await page.evaluate(() => {
    sb.editor.add({ map: "black-coast", type: "unit", color: "own", unitId: 57, mods: { 814: 3346 }, pts: [[3870, 3400]] });
    // 在文件读取时取消或换表，手动控制第一份结果的返回次序。
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name !== "slow.json") return read.call(this);
      return new Promise(resolve => {
        window.completeRead = async () => {
          resolve(await read.call(this));
          await new Promise(done => setTimeout(done, 0));
        };
      });
    };
  });
  const before = await snapshot();
  const view = await camera();
  await page.setInputFiles("#replayFile", [
    { name: "synthetic.replay.zip", mimeType: "application/zip", buffer: readFileSync(clip) }, units,
  ]);
  await page.waitForFunction(() => sb.replay.isPrivate && !sb.replay.pending);
  await page.evaluate(() => {
    const r = sb.replay;
    if (r.playing) r.togglePlay();
    r.seek(155000, true, false, true);
    r.selectUnit(11);
    window.raw = r.binding.raw;
  });
  await page.click("#rpEnvironment summary");
  const checkCard = async (cost, hp) => {
    assert.equal(await page.textContent("#replayCard .uc-cost-pill"), cost + " 点");
    assert.equal(await page.textContent("#replayCard .uc-stats .uc-stat:last-child b"), String(hp));
    assert.match(await page.textContent("#replayCard .uc-wpn-tbl"), /AT4CS-RS/);
    assert.ok(await page.evaluate(() => sb.replay.binding.raw === raw && sb.replay.tMs === 155000));
  };
  await checkCard(60, 35);
  assert.match(await page.textContent("#rpTableName"), /版本未知/);
  assert.match(await page.textContent("#rpTableNote"), new RegExp(manifest.count + " 个单位.*缺少炮击烟幕"));
  await page.click("#rpUseSite");
  await checkCard(50, 30);
  await page.setInputFiles("#rpUnitFile", json("slow.json", bytes));
  await page.click("#rpCancelTable");
  await page.evaluate(() => completeRead());
  await checkCard(50, 30);
  await page.click("#rpUseLocal");
  await checkCard(60, 35);
  await page.setInputFiles("#rpUnitFile", original);
  await page.waitForFunction(() => document.getElementById("rpTableError").textContent);
  await checkCard(60, 35);
  await page.click("#rpExitBtn");
  assert.deepEqual(await snapshot(), before);
  assert.deepEqual(await camera(), view);
  assert.ok(await page.evaluate(() => sb.editor.undo.undo() && !sb.store.marks.size && sb.editor.undo.redo()));
  assert.deepEqual(await snapshot(), before);
  console.log("双文件私看、单位卡、站点与本机往返、取消和坏表、镜头及规划撤销通过");

  const picker = '#planMigration input[type="file"]';
  const save = page.locator("#planMigration .pm-save");
  await page.setInputFiles("#importFile", original);
  await save.waitFor();
  assert.ok(await save.isDisabled());
  assert.ok(await page.locator(".pm-site").isHidden());
  await page.setInputFiles(picker, json("slow.json", bytes));
  await page.click(".pm-cancel");
  await page.evaluate(() => completeRead());
  assert.deepEqual(await snapshot(), before);
  assert.equal(await page.evaluate(async () => (await sb.store.plans.all()).length), 1);

  await page.setInputFiles("#importFile", original);
  await page.setInputFiles(picker, units);
  await page.waitForSelector(".pm-changed");
  assert.match(await page.textContent(".pm-source span"), /已载入旧版数据/);
  await page.setInputFiles(picker, other);
  await page.waitForFunction(() => document.querySelector(".pm-error").textContent.includes("不匹配"));
  assert.ok(await save.isDisabled());
  assert.equal(await page.locator(".pm-changed").count(), 0);
  assert.deepEqual(await snapshot(), before);
  await page.setInputFiles(picker, units);
  await page.waitForSelector(".pm-changed");
  for (const mode of ["defaults", "preserve"]) {
    await page.check('[name="mode"][value="' + mode + '"]');
    assert.match(await page.textContent(".pm-changed"), /60 → 50 点.*35 → 30.*保留 .*AT4CS-RS/);
  }
  await save.click();
  await page.waitForFunction(id => sb.store.localPlan.documentId !== id, before.documentId);
  const copy = await snapshot();
  assert.deepEqual(copy.marks, plan.marks);
  assert.equal(copy.source.unitsRevision, manifest.unitsRevision);
  assert.equal(copy.source.envId, null);
  assert.deepEqual(copy.source.mapRevisions, plan.mapRevisions);
  assert.deepEqual(await page.evaluate(id => sb.store.plans.read(id), before.documentId), before);
  assert.deepEqual(errors, []);
  console.log("缺表、错表与取消均保留原方案，两种迁移预览、另存和原件重读通过");
} finally {
  await browser?.close();
  await vite.close();
}
