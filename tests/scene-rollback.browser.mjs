// node --experimental-strip-types tests/scene-rollback.browser.mjs [Playwright index.mjs]
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ configLoader: "native", logLevel: "silent",
  cacheDir: process.env.VITE_TEST_CACHE,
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
  const errors = [], dialogs = [];
  const page = await browser.newPage({ viewport: { width: 1370, height: 900 }, deviceScaleFactor: 0.5 });
  page.setDefaultTimeout(60000);
  page.on("pageerror", e => errors.push(e.message));
  page.on("dialog", async d => { dialogs.push(d.message()); await d.dismiss(); });
  await page.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { trees: false, shadows: false, buildings: false },
  })));
  await page.goto(vite.resolvedUrls.local[0] + "#black-coast", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.sb?.view.hf && document.getElementById("loading").hidden);
  await page.evaluate(() => {
    const { editor, scenery, unitUI, overlay, view } = sb;
    const map = "black-coast", rows = new Float32Array(editor.site.buildingData);
    for (let i = 0; i < rows.length; i += 8) {
      const b = scenery.garrisonAt(rows[i], rows[i + 1]);
      if (!b?.canEnterNow || !b.gameDestructible || !b.ruinEnterable || !view.hf.inside(b.x, b.y)) continue;
      if (scenery.findBuilding(b.x, b.y, 18, { includeNonEnterable: true, includeDestroyed: true })?.idx !== b.idx) continue;
      window.point = [b.x, b.y];
      const unit = editor.add({ map, type: "unit", unitId: 57, color: "own", pts: [point], roof: b.standH });
      editor.planning.execute({ type: "toggleRubble", point, id: "ruin", at: Date.now() });
      editor.add({ map, type: "smoke", color: "own", pts: [[111, 222]], r: 45 });
      unitUI.select(unit.id);
      break;
    }
    view.flyTo({ ...view.getCam(), h: 3300 }, true);
    window.session = editor.planning;
    // 真实资源全部加载、地形与标记均被替换后才抛错，不依赖坏数据能否通过预检。
    const setMap = window.setMap = overlay.setMap.bind(overlay);
    overlay.setMap = (hf, info) => {
      setMap(hf, info);
      if (info.slug === "vyborg") throw new Error("test install");
    };
  });
  const snapshot = () => page.evaluate(() => {
    const { view, overlay, store, editor, scenery, replay } = sb;
    return {
      map: view.hf.data.info.slug, selector: document.getElementById("mapSel").value,
      hash: location.hash, camera: view.getCam(), marks: overlay.lastMarks.map(m => m.id).sort(),
      selected: overlay.selectedId, stored: store.marks.size, undo: editor.undo.canUndo(),
      smoke: view.hf.smokePuffs, rubble: view.hf.rubbleSignature, destroyed: scenery.garrisonAt(...point)?.destroyed,
      replay: replay.active ? [replay.tMs, replay.selectedNetId, overlay.capOwnerSig] : null,
    };
  });
  const before = await snapshot();
  await page.waitForFunction(() => window.sbAppearance?.current().board.fieldPalette === "bright");
  await page.keyboard.press("=");
  await page.waitForFunction(() => document.getElementById("fieldPalette").value === "classic");
  assert.deepEqual(await snapshot(), before);
  await page.keyboard.press("-");
  await page.waitForFunction(() => document.getElementById("fieldPalette").value === "bright");
  assert.ok(before.selected && before.rubble && before.destroyed && before.undo);
  assert.equal(before.marks.length, 3);
  assert.equal(before.smoke.length, 1);
  const pattern = "**/maps/vyborg/map.json*";
  await page.route(pattern, r => r.fulfill({ status: 503 }));
  for (const reason of [/503/, /test install/]) {
    await page.selectOption("#mapSel", "vyborg");
    await page.waitForFunction(() => document.getElementById("loading").hidden);
    assert.match(dialogs.shift(), reason);
    assert.deepEqual(await snapshot(), before);
    assert.ok(await page.evaluate(() => sb.editor.planning === session && session.observe().marks.length === 3));
    await page.unroute(pattern);
  }
  console.log("准备和安装失败均保留原规划会话、标记、选择、烟幕、废墟和镜头");

  // 在真实合成录像中加入定时烟幕和摧毁事件，验证失败后的时间轴仍驱动前台。
  await page.setInputFiles("#replayFile", fileURLToPath(new URL("./fixtures/black-coast.synthetic.replay.zip", import.meta.url)));
  await page.waitForFunction(() => sb.replay.isPrivate && !sb.replay.pending);
  // 同一帧中，回放与进度条的新位置应先于 3D 绘制生效，无需再等下一次 RAF。
  await page.evaluate(async () => {
    const { view, replay } = sb;
    if (replay.playing) replay.togglePlay();
    replay.seek(143000, true);
    const meta = document.getElementById("rpKdMeta");
    const last = meta.textContent;
    replay.setDrawerOpen(false);
    let rendered = -1;
    const capture = () => { rendered = replay.frame.tMs; };
    const next = () => new Promise(resolve => requestAnimationFrame(resolve));
    view.onBeforeRender(capture);
    replay.scheduleScrub(144000);
    await next();
    if (rendered !== 144000) throw Error("进度条预览晚一帧");
    replay.commitScrub();
    if (meta.textContent !== last) throw Error("已收起的战报仍在更新");
    replay.setDrawerOpen(true);
    if (!meta.textContent.includes("02:24")) throw Error("重新展开时战报未同步");
    replay.togglePlay();
    await next();
    await next();
    if (rendered <= 144000 || rendered !== replay.tMs) throw Error("回放绘制仍使用上一帧");
    replay.togglePlay();
    view.beforeHooks.splice(view.beforeHooks.indexOf(capture), 1);
  });
  await page.evaluate(() => {
    const { replay, editor } = sb;
    if (replay.playing) replay.togglePlay();
    replay.replay.smokes.push({ t: 150000, endT: 160000, x: 200, y: 200, r: 45, team: 0, unitNetId: 11 });
    replay.replay.buildingDestroys.push({ t: 150000, x: point[0], y: point[1] });
    replay.applyBinding(replay.binding);
    replay.seek(155000, true);
    replay.selectUnit(11);
    editor.add({ map: "black-coast", type: "smoke", color: "own", pts: [[888, 888]], r: 50 });
  });
  const playing = await snapshot();
  await page.evaluate(() => { window.pausedFrame = sb.replay.frame; });
  await page.locator('#rpFieldPalette [data-field="classic"]').click();
  assert.deepEqual(await snapshot(), playing);
  assert.equal(await page.locator("#labels .cap.medallion").count(), 0);
  await page.locator('#rpColors [data-own="1"]').click();
  await page.locator('#rpFieldPalette [data-field="bright"]').click();
  assert.ok(await page.evaluate(() => {
    const root = document.documentElement.style, player = sb.replay;
    return player.frame === pausedFrame && player.colors.own === 1 &&
      root.getPropertyValue("--team-1") === player.colors.team(1) &&
      root.getPropertyValue("--team-0") === player.colors.team(0) &&
      document.querySelectorAll("#labels .cap.medallion").length > 0;
  }));
  await page.locator('#rpColors [data-own="0"]').click();
  await page.locator('#rpFieldPalette [data-field="enamel"]').click();
  assert.deepEqual(await snapshot(), playing);
  assert.ok(playing.destroyed && playing.rubble && playing.replay[1] === 11);
  assert.equal(playing.smoke[0].x, 200);
  assert.equal(await page.evaluate(async () => {
    const { host, binding } = sb.replay;
    const stage = await host.prepareMap("vyborg", binding.environment, new AbortController().signal);
    try { stage.activate(true); } catch (e) { return e.message; } finally { stage.release(); }
  }), "test install");
  assert.deepEqual(await snapshot(), playing);
  await page.evaluate(() => sb.replay.seek(145000, true));
  const earlier = await snapshot();
  assert.deepEqual([earlier.smoke, earlier.rubble, earlier.destroyed], [[], "", false]);
  await page.evaluate(() => sb.replay.seek(155000, true));
  assert.deepEqual(await snapshot(), playing);
  // 用同一个单位库试摆。手摆卡片、实录卡片互斥，拖动和撤销不能修改时间轴或原规划。
  await page.keyboard.press("u");
  assert.ok(await page.locator("#unitPanel").isVisible());
  assert.ok(await page.locator("#replayDrawer").isHidden());
  await page.locator('#unitList [data-id="235"]').click();
  await page.mouse.click(665, 420);
  const sight = page.locator('#unitCard input[data-opt="viewshed"]');
  const hasSight = () => page.evaluate(() => sb.overlay.groups.selection.children
    .some(c => c.isMesh && c.geometry.attributes.color?.itemSize === 4));
  assert.ok(await sight.isChecked() && await hasSight());
  const piece = page.locator("#labels .unit.manual");
  await piece.waitFor();
  const id = await piece.getAttribute("data-id");
  const note = () => page.evaluate(id => sb.editor.get(id), id);
  const placed = await note();
  assert.equal(placed.unitId, 235);
  await page.evaluate(() => sbAppearance.setFieldPalette("atlas"));
  assert.equal((await snapshot()).selected, id);
  assert.equal(await page.inputValue("#rpManualEnamel"), "ivory-wire");
  assert.equal(await page.inputValue("#rpEnamel"), "glaze-medium");
  assert.deepEqual(await note(), placed);
  await page.evaluate(() => sbAppearance.setFieldPalette("enamel"));
  assert.equal((await snapshot()).replay[1], null);
  assert.ok(await page.locator("#replayDrawer").isVisible());
  assert.ok(await page.locator("#unitCard").isVisible());
  assert.ok(await page.locator("#replayCard").isHidden());
  await page.evaluate(() => sb.replay.selectUnit(11));
  assert.ok(await page.locator("#unitCard").isHidden());
  await page.waitForFunction(() => !!document.querySelector("#labels .unit.manual")?.style.transform);
  const rect = await piece.locator(".mini-hud").boundingBox();
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  assert.equal((await snapshot()).selected, id);
  await page.mouse.move(770, 502, { steps: 3 });
  await page.waitForFunction(id => sb.overlay.motion.lift(id) === 1, id);
  assert.equal(await page.locator("#labels .manual.piece-moving").count(), 1);
  assert.equal(await page.locator("#replayLabels .piece-moving").count(), 0);
  await page.mouse.up();
  const moved = await note();
  assert.notDeepEqual(moved.pts, placed.pts);
  await page.evaluate(() => sb.replay.seek(145000, true));
  await page.waitForFunction(() => !sb.overlay.motion.active);
  assert.equal(await page.locator(".piece-moving").count(), 0);
  assert.deepEqual(await note(), moved);
  await page.keyboard.press("Control+z");
  assert.deepEqual(await note(), placed);
  await page.keyboard.press("Control+z");
  assert.equal(await note(), undefined);
  await page.keyboard.press("Control+y");
  assert.deepEqual(await note(), placed);
  await page.keyboard.press("u");
  await page.locator('#unitList [data-id="447"]').click();
  await page.mouse.click(815, 380);
  assert.ok(await sight.isEnabled() && await sight.isChecked() && await hasSight());
  const card = page.locator("#unitCard");
  assert.match(await card.innerText(), /120\.0/);
  await card.locator('[data-alt="low"]').click();
  assert.match(await card.innerText(), /80\.0/);
  assert.ok(await hasSight());
  await sight.uncheck();
  assert.equal(await hasSight(), false);
  await sight.check();
  assert.ok(await hasSight());
  assert.equal((await snapshot()).stored, before.stored);
  await page.evaluate(() => sb.replay.exit());
  assert.deepEqual(await snapshot(), before);
  console.log("录像切图失败后保留批注、单位和镜头，进退时间轴及返回规划通过");

  // 使用临时连接与成员桩，让请求在真实资源抵达前失效。
  for (const action of ["stop", "leave", "disconnect", "gone", "back", "changed"]) {
    await page.evaluate(action => {
      const { room, store, view } = sb;
      const p = { id: 1, view: { ...view.getCam(), map: "vyborg" } };
      Object.defineProperty(store, "roomProvider", { configurable: true, writable: true, value: { wsconnected: true } });
      store.status = "connected";
      room.peer = () => p;
      room.following = p.id;
      room.onFollow(p);
      if (document.getElementById("loading").hidden) throw new Error("未启动跟随切图");
      if (action === "stop") room.stopFollow();
      if (action === "leave") store.roomProvider = null;
      if (action === "disconnect") store.roomProvider.wsconnected = false;
      if (action === "gone") room.peer = () => undefined;
      if (action === "back" || action === "changed") p.view.map = "black-coast";
      if (action === "back") room.onFollow(p);
    }, action);
    await page.waitForFunction(() => document.getElementById("loading").hidden);
    assert.deepEqual(await snapshot(), before, action);
    assert.deepEqual(dialogs, []);
  }
  console.log("停跟、退房、断线、成员消失和快速切回均不激活过期地图");
  await page.evaluate(async () => {
    const { room, view, overlay } = sb;
    overlay.setMap = window.setMap;
    const p = room.peer(1);
    p.view = { ...view.getCam(), map: "vyborg", h: 2700 };
    const first = room.onFollow(p);
    p.view = { ...p.view, h: 2200 };
    await Promise.all([first, room.onFollow(p)]);
  });
  const followed = await page.evaluate(() => [sb.view.hf.data.info.slug, Math.round(sb.view.getCam().h)]);
  assert.deepEqual(followed, ["vyborg", 2200]);
  assert.deepEqual(errors, []);
  assert.deepEqual(dialogs, []);
  console.log("同图连续镜头更新以最后一帧为准");

  // 反向切换也必须能回滚。故障发生时回放批注仍不能参与物理烟幕计算。
  await page.evaluate(() => {
    sb.room.following = null;
    delete sb.store.roomProvider;
    sb.store.status = "local";
  });
  await page.setInputFiles("#replayFile", fileURLToPath(new URL("./fixtures/black-coast.synthetic.replay.zip", import.meta.url)));
  await page.waitForFunction(() => sb.replay.isPrivate && !sb.replay.pending);
  await page.evaluate(() => {
    const { editor, overlay, replay } = sb;
    if (replay.playing) replay.togglePlay();
    editor.add({ map: "black-coast", type: "smoke", color: "own", pts: [[111, 222]], r: 45 });
    overlay.setMap = (hf, info) => {
      window.setMap(hf, info);
      if (info.slug === "vyborg") throw new Error("test exit");
    };
  });
  const retained = await snapshot();
  await page.evaluate(() => document.getElementById("rpExitBtn").click());
  assert.match(dialogs.shift(), /恢复规划地图失败.*test exit/);
  assert.deepEqual(await snapshot(), retained);
  assert.ok(await page.evaluate(() => sb.editor.privateReplay && sb.replay.active &&
    !sb.store.sceneStorage.writable && !document.getElementById("replayDock").hidden));
  await page.evaluate(() => {
    sb.overlay.setMap = window.setMap;
    document.getElementById("rpExitBtn").click();
  });
  assert.ok(await page.evaluate(() => !sb.replay.active && !sb.editor.privateReplay &&
    sb.view.hf.data.info.slug === "vyborg" && sb.store.sceneStorage.writable));
  assert.deepEqual(errors, []);
  assert.deepEqual(dialogs, []);
  console.log("恢复原规划图失败时保留复盘、批注和退出按钮，再次退出成功");
} finally {
  await browser?.close();
  await vite.close();
}
