// node tests/effects.browser.mjs [Playwright index.mjs]。在真实渲染层检查试放和回放时钟交接。
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = await import(process.argv[2] || "playwright");
const cacheDir = mkdtempSync(join(tmpdir(), "sandbox-effects-"));
const vite = await createServer({ logLevel: "silent", cacheDir,
  plugins: process.env.TEST_WEBGL === "lite" ? [{
    name: "test-small-surface",
    transform(code, id) {
      if (id.endsWith("/src/view.ts")) return code.replace("const MAX_SEGMENTS = 1024", "const MAX_SEGMENTS = 128");
    },
  }] : [],
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1240, height: 800 }, deviceScaleFactor: .5 });
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  page.setDefaultTimeout(120000);
  await page.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({ layers: { shadows: false } })));
  await page.goto(vite.resolvedUrls.local[0] + "design?fx=burst#black-coast/3d", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.scene.getObjectByName("destruction:burst"));
  assert.equal(await page.textContent("[data-fx-time]"), "0.24 s");
  await page.waitForSelector("#stage > .kill-skull:visible");
  const marker = page.locator("#stage > .kill-skull:visible");
  const early = await marker.boundingBox();
  assert.ok(early.width < 26);
  const baseline = await page.evaluate(() => [sb.view.getCam(), sb.editor.planning.observe().marks]);
  const toggle = async variant => {
    // 回放战报占用展示间的位置，热切换仍走同一个外观控制器。
    if (await page.evaluate(() => sb.replay.active)) {
      await page.evaluate(v => sbAppearance.use(v === "classic" ? ["effects"] : []), variant);
    } else await page.click("[data-part=effects]");
    await page.waitForFunction(v => !!sb.view.scene.getObjectByName("destruction:" + v), variant);
  };
  await toggle("classic");
  await toggle("burst");
  assert.equal(await page.textContent("[data-fx-time]"), "0.24 s");
  await page.click("[data-fx-rate]");
  assert.equal(await page.textContent("[data-fx-rate]"), "0.5×");
  await page.click("[data-fx-restart]");
  await page.waitForFunction(() => document.querySelector("[data-fx-seek]").valueAsNumber > 0);
  await page.click("[data-fx-play]");
  assert.equal(await page.textContent("[data-fx-play]"), "继续");
  await page.locator("[data-fx-seek]").evaluate(slider => {
    slider.value = "1500";
    slider.dispatchEvent(new Event("input"));
  });
  assert.equal(await page.textContent("[data-fx-time]"), "1.50 s");
  await page.waitForFunction(y => document.querySelector("#stage > .kill-skull").getBoundingClientRect().y < y, early.y);
  const later = await marker.boundingBox();
  assert.ok(Math.abs(later.width - early.width) < .1); // 上浮过程不旋转或放大
  assert.deepEqual(await page.evaluate(() => [sb.view.getCam(), sb.editor.planning.observe().marks]), baseline);
  console.log("击毁试放、同帧换肤、半速、暂停、拖动通过，镜头与规划一致");

  for (const [kind, age] of [["fire", 160], ["missile", 920], ["flare", 920], ["dust", 640]]) {
    await page.selectOption("[data-fx-kind]", kind);
    await page.locator("[data-fx-seek]").evaluate((slider, t) => {
      slider.value = String(t);
      slider.dispatchEvent(new Event("input"));
    }, age);
    await page.waitForFunction(() => sb.view.scene.getObjectByName("replay-fire")?.children.some(m => m.count > 0));
    assert.equal(await page.evaluate(() => !!sb.view.scene.getObjectByName("destruction:burst")), false);
  }
  for (const kind of ["vehicle", "wake", "rotor", "smoke"]) {
    await page.selectOption("[data-fx-kind]", kind);
    await page.locator("[data-fx-seek]").evaluate(slider => {
      slider.value = "2280";
      slider.dispatchEvent(new Event("input"));
    });
    await page.waitForFunction(k => sb.view.scene.getObjectByName(k === "smoke" ? "replay-smoke" : "replay-motion")
      ?.children[k === "wake" ? 1 : 0].count > 0, kind);
  }
  assert.equal(await page.locator("#stage > .kill-skull").count(), 0);
  await page.selectOption("[data-fx-kind]", "nuclear");
  await page.locator("[data-fx-seek]").evaluate(slider => {
    slider.value = "7240";
    slider.dispatchEvent(new Event("input"));
  });
  assert.equal(await page.textContent("[data-fx-time]"), "7.24 s");
  await page.waitForFunction(() => sb.view.scene.getObjectByName("replay-nuclear")?.children.some(m => m.count > 0));
  await page.setInputFiles("#replayFile", fileURLToPath(new URL("./fixtures/black-coast.synthetic.replay.zip", import.meta.url)));
  await page.waitForFunction(() => sb.replay.isPrivate && !sb.replay.pending && document.querySelector("[data-fx-play]").disabled);
  assert.equal(await page.evaluate(() => !!sb.view.scene.getObjectByName("replay-nuclear")), false);
  assert.equal(await page.evaluate(() => !!sb.view.scene.getObjectByName("destruction:burst")), false);
  assert.equal(await page.locator("#rpPickTable, #rpUnitFile, #rpRevisions, #rpEnvironment").count(), 0);
  assert.equal(await page.evaluate(() => sb.replay.binding.raw), null);
  // 合成录像本身没有战损，补一条已知坐标的击毁，不触碰真实存档。
  await page.evaluate(async () => {
    const r = sb.replay;
    if (r.playing) r.togglePlay();
    r.replay.kills.push({ t: 150000, x: 4600, y: 3010, killerNetId: 11, victimNetId: 22,
      killerClientId: null, victimClientId: 2, killerTeam: 0, victimTeam: 1, victimCost: 60 });
    r.present = (await import("/src/replay-impacts.ts")).impactTrack(r.replay, sb.view.hf);
    r.seek(150240, true);
  });
  const counts = () => page.evaluate(() => sb.replay.meshes.group.getObjectByName("destruction:burst").children.map(m => m.count));
  const start = await counts();
  assert.ok(start[0] > 4);
  await toggle("classic");
  await toggle("burst");
  assert.deepEqual(await counts(), start);
  assert.deepEqual(await page.evaluate(() => [sb.replay.playing, sb.replay.tMs]), [false, 150240]);
  const skull = page.locator("#replayLabels .kill-skull:visible");
  const tint = () => skull.evaluate(el => ({
    player: getComputedStyle(el).color,
    head: getComputedStyle(el.querySelector("path[stroke-linejoin]")).fill,
    halo: getComputedStyle(el).filter,
  }));
  await page.evaluate(() => {
    sb.view.flyTo({ mode: "3d", t: [4600, 3010], o: [0, 124, 177] }, true);
    document.querySelector('#rpPovBar [data-pov="0"]').click();
  });
  await skull.waitFor();
  assert.deepEqual(await counts(), [0, 0]); // 视野外只有公开的击毁标记
  const enamel = await page.inputValue("#iconSel") === "enamel";
  assert.equal((await tint()).player, "rgb(244, 78, 64)"); // 开发版的初始亮釉
  await page.evaluate(() => sbAppearance.setFieldPalette("classic"));
  const enemy = await tint();
  assert.equal(enemy.player, enamel ? "rgb(223, 79, 66)" : "rgb(229, 44, 35)");
  if (enamel) {
    const palette = page.locator("#iconPalette");
    const choose = value => palette.evaluate((select, key) => {
      select.value = key;
      select.dispatchEvent(new Event("change"));
    }, value);
    await choose("original");
    assert.equal((await tint()).player, "rgb(229, 44, 35)");
    await choose("tabletop");
    assert.deepEqual(await tint(), enemy);
  }
  // 切换迷雾视角不改玩家配色，切换「我方」才重染同一枚标记。
  await page.evaluate(() => document.querySelector('#rpPovBar [data-pov="1"]').click());
  assert.deepEqual(await counts(), start);
  assert.equal(await skull.count(), 1);
  assert.deepEqual(await tint(), enemy);
  await page.evaluate(() => document.querySelector('#rpColors [data-own="1"]').click());
  const own = await tint();
  assert.equal(own.player, enamel ? "rgb(78, 136, 224)" : "rgb(0, 35, 218)");
  assert.notEqual(own.head, enemy.head);
  assert.notEqual(own.halo, enemy.halo);
  await page.evaluate(() => sb.replay.seek(153000, true));
  await skull.waitFor({ state: "hidden" });
  await page.evaluate(() => sb.replay.seek(149000, true));
  assert.deepEqual(await counts(), [0, 0]);
  await page.evaluate(() => sb.replay.seek(150240, true));
  assert.deepEqual(await counts(), start);
  await skull.waitFor();
  assert.deepEqual(await tint(), own);
  await page.evaluate(() => sb.replay.exit());
  assert.equal(await page.locator(".kill-skull").count(), 0);
  await page.waitForFunction(() => !document.querySelector("[data-fx-play]").disabled);
  assert.ok(await page.evaluate(() => !sb.view.scene.getObjectByName("destruction:burst")));
  assert.equal(await page.evaluate(() => !!sb.view.scene.getObjectByName("replay-fire")), false);
  assert.deepEqual(errors, []);
  console.log("合成录像切入、暂停换肤、跳转、退出清理通过");
} finally {
  await browser?.close();
  await vite.close();
  rmSync(cacheDir, { recursive: true, force: true });
}
