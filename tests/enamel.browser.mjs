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
  mounted = false;
  assert.equal(await page.evaluate(async () => { await api.initIcons(); return api.iconMode; }), "game");
  assert.deepEqual(errors, []);
  console.log("珐琅图标懒加载、换色、缓存与回退通过");
} finally {
  await browser?.close();
  await vite.close();
}
