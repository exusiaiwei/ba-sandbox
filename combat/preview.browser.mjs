// node combat/preview.browser.mjs [Playwright index.mjs]
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { MOUSE } from "three";

const { chromium } = await import(process.argv[2] || "playwright");
const root = new URL("../", import.meta.url);
const vite = await createServer({ root: fileURLToPath(root),
  logLevel: "silent", server: { host: "127.0.0.1", port: 5242, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: process.env.TEST_WEBGL ? 0.4 : 0.6, hasTouch: true });
  const errors = [];
  const navigation = [];
  page.setDefaultTimeout(process.env.TEST_WEBGL ? 120000 : 45000);
  page.on("pageerror", e => { console.error(e); errors.push(e.message); });
  page.on("dialog", async d => { errors.push(d.message()); await d.dismiss(); });
  page.on("request", r => {
    if (r.method() === "POST") errors.push(r.url());
    if (r.url().includes("navigation.bin")) navigation.push(r.url());
  });
  await page.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { shadows: false, trees: true, buildings: true },
  })));
  await page.goto(vite.resolvedUrls.local[0] + "#black-coast/3d", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.renderer);
  if (!process.env.TEST_WEBGL) await page.evaluate(() => { sb.view.renderer.render = () => {}; });
  await page.waitForSelector("#combatEntry");
  await reinforcementDrill(page);
  const plan = () => page.evaluate(() => ({ marks: sb.editor.planning.observe().marks, selected: sb.overlay.selectedIds,
    undo: sb.store.undo.undoStack.length, camera: sb.view.getCam(), map: sb.view.hf.data.info.slug }));
  const id = await page.evaluate(() => {
    const squad = sb.editor.add({ type: "unit", map: "black-coast", color: "own",
      pts: [[3870, 3400]], unitId: 57, mods: { 814: 3346 } });
    sb.editor.add({ type: "unit", map: "black-coast", color: "enemy", pts: [[4030, 3450]], unitId: 235 });
    sb.view.flyTo({ ...sb.view.getCam(), t: [3940, 3424], o: [0, 450, 410] }, true);
    sb.unitUI.select(squad.id);
    return squad.id;
  });
  const before = await plan();
  assert.deepEqual(before.selected, [id]);
  const failCards = route => route.fulfill({ contentType: "application/json", body: "{}" });
  await page.route("**/combat/data/cards.json*", failCards);
  await page.click("#combatEntry");
  await page.waitForFunction(() => document.getElementById("battle-message")?.textContent.includes("战斗卡"));
  assert.ok(await page.evaluate(() => !sb.combat.current && sb.editor.writable && !document.querySelector(".battle-layer")));
  assert.deepEqual(await plan(), before);
  await page.unroute("**/combat/data/cards.json*", failCards);
  console.log("战斗卡错配时保留规划、镜头和历史");
  for (let turn = 0; turn < 2; turn++) {
    await page.click("#combatEntry");
    await page.waitForFunction(() => sb.combat.current && document.querySelectorAll(".battle-unit").length >= 2);
    assert.ok(await page.evaluate(id => {
      const w = sb.combat.current, squad = w.session.field.find(u => u.id === id);
      return w.environment.capabilities.combat && squad.card.mods[814] === 3346 &&
        squad.card.hp === w.environment.catalog.resolve(57, { 814: 3346 }).arm[0] &&
        !sb.editor.planning.execute({ type: "clear" });
    }, id));
    if (turn === 0) {
      if (process.env.COMBAT_SCREEN) await page.screenshot({ path: process.env.COMBAT_SCREEN });
      await page.keyboard.press("n");
      await page.click('#unitList [data-id="235"]');
      for (const [width, height] of [[680, 720], [844, 390], [1400, 900]]) {
        await page.setViewportSize({ width, height });
        assert.ok(await page.evaluate(() => {
          const box = id => document.getElementById(id).getBoundingClientRect();
          const queue = box("reserve-queue");
          return queue.height && queue.top >= box("battle-hud").bottom && queue.bottom <= box("battle-play").top;
        }), width + " 增援队列不应遮挡退出和推演控件");
      }
      await page.mouse.click(709, 446);
      await page.waitForFunction(() => sb.combat.current.session.reinforcements.pending.size === 1);
      await page.evaluate(() => sb.combat.step(3));
      await page.waitForFunction(() => document.querySelectorAll(".battle-unit").length === 3);
      assert.equal(navigation.length, 1, "增援应复用已校验的地图导航图");
    } else {
      await page.click("#layersBtn");
      assert.ok(await page.evaluate(() => {
        const icons = document.getElementById("iconSel"), old = document.querySelector(".battle-unit .ms");
        icons.value = "nato";
        icons.dispatchEvent(new Event("change"));
        return !old.isConnected && document.querySelectorAll(".battle-unit .ms > svg").length === 2;
      }), "暂停时战斗棋子也应实时换图标");
      await page.keyboard.press("Escape");
      assert.ok(await page.locator("#layersPanel").isHidden());
      assert.ok(await page.locator("#baUnitDock").isVisible(), "关闭图层不应清掉原选中项");
      for (const [mode, middle] of [["2d", MOUSE.PAN], ["3d", MOUSE.ROTATE]]) {
        await page.click('#viewSeg [data-v="' + mode + '"]');
        assert.equal(await page.evaluate(() => sb.view.controls.mouseButtons.MIDDLE), middle);
      }
      await page.click("#layersBtn");
      await page.mouse.click(975, 540);
      assert.ok(await page.locator("#layersPanel").isHidden());
      await page.click('#battle-play [data-key="Space"]');
      await page.waitForFunction(() => sb.combat.current.session.running);
      await page.keyboard.press("Space");
      await page.waitForFunction(() => !sb.combat.current.session.running);
    }
    await page.evaluate(() => sb.combat.step(0.1));
    await page.click('#battle-hud [data-key="exit"]');
    await page.waitForFunction(() => !sb.combat.current && sb.editor.writable);
    assert.equal(await page.locator(".battle-layer").count(), 0);
    assert.equal(await page.locator("#labels .lbl.unit").count(), 2);
    assert.deepEqual(await plan(), before);
  }
  console.log("两次 3D 预览沿用改装，退出无残影，规划与撤销栈保留");
  await page.setInputFiles("#replayFile", fileURLToPath(new URL("tests/fixtures/black-coast.synthetic.replay.zip", root)));
  await page.waitForFunction(() => sb.replay.isPrivate);
  assert.ok(!await page.locator("#combatEntry").isVisible());
  await page.click("#rpExitBtn");
  await page.waitForSelector("#combatEntry");
  assert.deepEqual(errors, []);
  console.log("OK");
} finally {
  await browser?.close();
  await vite.close();
}

// An empty deployment opens the reserve picker. Issue every order through the
// UI and advance just the clock, so a clicked plate must actually be selectable.
async function reinforcementDrill(page) {
  await page.evaluate(() => sb.view.flyTo({ ...sb.view.getCam(), t: [5400, 465], o: [0, 550, 450] }, true));
  await page.click("#combatEntry");
  const step = seconds => page.evaluate(dt => sb.combat.step(dt), seconds);
  const unit = card => page.evaluate(id => {
    const u = sb.combat.current.session.sim.units.find(u => u.card.id === id);
    return { id: u.id, name: u.card.name, pos: u.pos, carrier: u.carrierId };
  }, card);
  async function select({ id, name }) {
    const icon = page.locator('.battle-unit[data-unit="' + id + '"] .ms');
    await icon.waitFor();
    const r = await icon.boundingBox();
    await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    assert.equal(await page.locator("#baUnitDock .ud-name").innerText(), name);
  }
  async function dispatch(kind, x, y) {
    await page.mouse.click(x, y);
    await page.waitForFunction(() => sb.combat.current.session.reinforcements.pending.size === 1);
    const { start, spawn, rally, clicked } = await page.evaluate(([kind, x, y]) => {
      const [ticket] = sb.combat.current.session.reinforcements.pending.values();
      const spawn = sb.view.hf.data.info.spawns.find(s => s.unit === kind && s.team === 0);
      return { start: ticket.path[0], spawn: spawn.p, rally: ticket.rally, clicked: sb.view.pick(x, y) };
    }, [kind, x, y]);
    assert.deepEqual(start, spawn);
    assert.deepEqual(rally, clicked);
    return rally;
  }

  await page.click('#unitList [data-id="235"]');
  const goal = await dispatch("ground", 708, 444);
  await step(90);
  assert.deepEqual((await unit(235)).pos, goal, "地面增援应驶至集结点");

  await page.keyboard.press("n");
  await page.click('#unitList [data-id="81"]');
  await page.click('#reserve-queue [data-add="57"]');
  const landing = await dispatch("helicopter", 840, 470);
  await step(60);
  const heli = await unit(81);
  assert.deepEqual(heli.pos, landing);
  assert.equal((await unit(57)).carrier, heli.id);
  await select(heli);
  await page.keyboard.press("u");
  await page.mouse.click(700, 570);
  await step(20);
  const squad = await unit(57), drop = (await unit(81)).pos;
  assert.equal(squad.carrier, undefined);
  assert.deepEqual(drop, await page.evaluate(() => sb.view.pick(700, 570)));

  // The squad's silhouette now overlaps the Blackhawk's label.
  await select(squad);
  await page.mouse.click(570, 440, { button: "right" });
  await step(35);
  const target = await page.evaluate(() => sb.view.pick(570, 440));
  assert.deepEqual((await unit(57)).pos, target);
  assert.deepEqual((await unit(81)).pos, drop);
  await select(heli);
  await page.mouse.click(840, 470, { button: "right" });
  await step(15);
  assert.deepEqual((await unit(81)).pos, landing);
  assert.deepEqual((await unit(57)).pos, target);
  await page.click('#battle-hud [data-key="exit"]');
  await page.waitForFunction(() => !sb.combat.current && sb.editor.writable);
  console.log("地面与空中增援从原生入口抵达，重叠时点选下机步兵，步兵与直升机各自右键移动通过");
}
