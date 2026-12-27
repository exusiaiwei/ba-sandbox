// 独立于本机资源，用合成母版检查实际浏览器染色及降级。
import assert from "node:assert/strict";
import sharp from "sharp";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  const errors = [], images = [];
  page.on("pageerror", e => errors.push(e.message));
  const png = await sharp({ create: { width: 208, height: 108, channels: 3, background: "#ff00ff" } }).png().toBuffer();
  const pack = { format: "enamel-3ch", revision: "0123456789abcdef",
    labels: ["one-label", "two-label", "bad-label", "../escape-label"] };
  let mounted = true;
  await page.route("**/game/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/game/enamel/index.json") return route.fulfill({ json: mounted ? pack : {} });
    if (path === "/game/labels/index.json") return route.fulfill({ json: ["classic-label"] });
    if (path.includes("/enamel/")) images.push(path);
    return route.fulfill({ contentType: "image/png", body: path.includes("bad-label") ? "oops" : png });
  });
  await page.route("**/icons.html", route => route.fulfill({ contentType: "text/html",
    body: '<!doctype html><link rel="stylesheet" href="/src/style.css"><div id="visible"></div><div id="list" hidden></div>' }));
  await page.goto(vite.resolvedUrls.local[0] + "icons.html");
  await page.evaluate(async () => {
    const api = window.api = await import("/src/icons.ts");
    await api.initIcons();
    const draw = window.draw = label => api.unitIcon({ label, type: "Infantry" }, "own");
    document.querySelector("#visible").innerHTML = draw("ONE") + draw("one") + draw("missing") + draw("classic");
    document.querySelector("#list").innerHTML = draw("two");
  });
  const painted = n => page.waitForFunction(count =>
    [...document.querySelectorAll("ba-enamel")].filter(e => e.style.backgroundImage.includes("data:image/png")).length === count, n);
  await painted(2);
  assert.deepEqual(images, ["/game/enamel/" + pack.revision + "/one-label.png"]);
  assert.equal(await page.locator("#visible svg").count(), 1);
  assert.equal(await page.locator("#visible .gl:not(.enamel)").count(), 1);
  await page.evaluate(() => {
    api.setIconPalette("original");
    document.querySelector("#list").hidden = false;
    document.querySelector("#visible").insertAdjacentHTML("beforeend", draw("one") + draw("bad"));
  });
  await painted(4);
  await page.waitForFunction(() => document.querySelector('#visible ba-enamel:last-child').style.backgroundImage.includes("data:image/svg"));
  const paints = await page.locator("#visible ba-enamel").evaluateAll(els => els.map(el => el.style.backgroundImage));
  assert.equal(paints[0], paints[1]);
  assert.notEqual(paints[0], paints[2]);
  assert.equal(images.length, 3);
  const finishCount = await page.evaluate(async () => {
    const { ENAMEL_FINISHES } = await import("/src/board/enamel.ts");
    const unit = { label: "one", type: "Infantry" };
    document.querySelector("#visible").innerHTML =
      ENAMEL_FINISHES.map(f => api.unitIcon(unit, "own", 18, undefined, f)).join("");
    return ENAMEL_FINISHES.length;
  });
  await painted(finishCount + 1); // 同屏工艺和下方列表原有的一张
  const finishes = await page.locator("#visible ba-enamel").evaluateAll(els => els.map(el => el.dataset.paint));
  assert.equal(new Set(finishes).size, finishCount);
  assert.equal(images.length, 3, "改变工艺不应重复读取母版");
  await page.evaluate(async () => {
    const { setupEnamelPreview } = await import("/src/design/enamel-preview.ts");
    const root = document.body.appendChild(document.createElement("details"));
    const canvas = document.body.appendChild(document.createElement("canvas"));
    let local = true, refresh;
    const host = { view: { canvas, onBeforeRender: cb => refresh = cb }, available: () => local };
    const catalog = { unitDef: () => ({ label: "one", type: "Infantry" }) };
    setupEnamelPreview(host, catalog, root);
    window.enterRoom = () => { local = false; refresh(); };
    root.open = true;
  });
  const grid = page.locator(".dg-enamel-map");
  await grid.locator("ba-enamel").first().waitFor({ state: "attached" });
  const ids = () => grid.locator("ba-enamel").evaluateAll(els => els.map(el => el.dataset.paint));
  assert.equal((await ids()).length, 12);
  await page.selectOption("[data-compare]", "all");
  assert.equal((await ids()).length, 2 * finishCount);
  await page.selectOption("[data-compare]", "mix");
  const mixed = await ids();
  for (let i = 0; i < 12; i += 3) assert.equal(new Set(mixed.slice(i, i + 3)).size, 3);
  await page.click("[data-reveal]");
  assert.deepEqual(await ids(), mixed);
  await page.evaluate(() => enterRoom());
  assert.deepEqual(await ids(), []);
  await page.evaluate(async () => {
    const { setupReplayEnamel } = await import("/src/design/replay-enamel.ts");
    const unit = { label: "one", type: "Infantry" };
    document.body.insertAdjacentHTML("beforeend", `<select id="iconSel"></select><input id="chat">
      <div id="replayDrawer"><div id="rpColors"></div>${draw("one")}</div>
      <div id="replayCard">${draw("one")}</div>
      <div id="replayLabels">${draw("one")}${api.unitIcon(unit, "enemy", 18, "#6a0400")}</div>
      <input id="unitSearch"><div id="labels">${api.unitIcon(unit, "own", 18, undefined, "ivory-wire")}</div>
      <div id="unitList"></div><div id="unitCard"></div>`);
    window.player = { active: true };
    const overlay = { manualPieces: true, manualFinish: "ivory-wire", get unitFinish() { return this.manualFinish; } };
    setupReplayEnamel(player, { overlay, editor: { onTargetChange() {} } });
    window.plates = [...document.querySelectorAll("#replayLabels ba-enamel, #replayCard ba-enamel, #replayDrawer ba-enamel")];
    window.orig = plates.map(el => el.dataset.paint);
  });
  await page.waitForFunction(() => plates.every(el => el.style.backgroundImage));
  const checkFinish = f => page.evaluate(finish => plates.every((el, i) => el.isConnected &&
    el.style.backgroundImage && el.dataset.paint === orig[i].replace(/:glaze-medium$/, ":" + finish)), f);
  assert.equal(await page.inputValue("#rpEnamel"), "glaze-medium");
  await page.keyboard.press("Backslash");
  assert.ok(await checkFinish("cloisonne"));
  await page.keyboard.press("Backslash");
  assert.ok(await checkFinish("glaze-medium"));
  for (const f of ["glaze-thin", "glaze-medium", "glaze-rich", "ivory-wire", "porcelain-rim", "porcelain-wash"]) {
    await page.selectOption("#rpEnamel", f);
    assert.ok(await checkFinish(f));
  }
  await page.keyboard.press("Period");
  assert.ok(await checkFinish("engraved"));
  await page.keyboard.press("Backslash");
  assert.ok(await checkFinish("porcelain-wash"));
  await page.selectOption("#rpEnamel", "ivory-token");
  await page.keyboard.press("Period");
  assert.ok(await checkFinish("painted"));
  await page.keyboard.press("Comma");
  await page.locator("#chat").press("Period");
  assert.ok(await checkFinish("ivory-token"));
  const manual = page.locator("#labels ba-enamel");
  await page.evaluate(() => document.activeElement.blur());
  assert.match(await manual.getAttribute("data-paint"), /:ivory-wire$/);
  await page.keyboard.press("Shift+Period");
  assert.match(await manual.getAttribute("data-paint"), /:porcelain-rim$/);
  assert.equal(await page.inputValue("#unitEnamel"), "porcelain-rim");
  await page.selectOption("#unitEnamel", "porcelain-wash");
  assert.equal(await page.inputValue("#rpManualEnamel"), "porcelain-wash");
  assert.match(await manual.getAttribute("data-paint"), /:porcelain-wash$/);
  assert.ok(await checkFinish("ivory-token"));
  await page.evaluate(() => { player.active = false; document.activeElement.blur(); });
  await page.keyboard.press("Period");
  assert.ok(await checkFinish("ivory-token"));
  assert.deepEqual(await page.locator("#visible ba-enamel").evaluateAll(els => els.map(el => el.dataset.paint)), finishes);
  mounted = false;
  assert.equal(await page.evaluate(async () => { await api.initIcons(); return api.iconMode; }), "game");
  assert.deepEqual(errors, []);
  console.log("珐琅图标懒加载、换色、缓存、同屏混排、回放热切换与回退通过");
} finally {
  await browser?.close();
  await vite.close();
}
