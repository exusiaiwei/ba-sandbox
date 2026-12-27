// node tests/appearance.browser.mjs [Playwright index.mjs]。运行真实绘制，验证换肤前后的资源和交互。
import assert from "node:assert/strict";
import { createServer } from "vite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = await import(process.argv[2] || "playwright");
const cacheDir = mkdtempSync(join(tmpdir(), "sandbox-appearance-"));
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
  await page.goto(vite.resolvedUrls.local[0] + "design#black-coast/3d", { waitUntil: "domcontentloaded" });
  await page.click("[data-camera]");
  await page.waitForFunction(() => sb.view.mode === "3d");
  await page.evaluate(() => {
    window.testFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const { editor, view } = sb;
    const mark = editor.add({ type: "unit", color: "own", map: "black-coast", unitId: 235, pts: [[4500, 3000]] });
    window.testId = mark.id;
    window.testWorld = { doc: sb.store.doc, undo: sb.store.undo, hf: view.hf, cam: view.getCam(),
      tree: sb.scenery.group.children.find(m => m.userData.kind), marks: JSON.stringify(editor.planning.observe().marks) };
    return testFrame();
  });
  const unit = page.locator("#labels .unit");
  const center = async () => {
    const box = await unit.locator(".ms").boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  await page.locator("#mapSel").focus();
  await page.mouse.move(...await center());
  await page.mouse.down();
  await page.mouse.move(670, 440, { steps: 3 });
  await page.locator("#mapSel").blur();
  await page.evaluate(() => { window.swap = sbAppearance.use(["board"]); });
  await page.waitForLoadState("networkidle");
  assert.equal(await unit.locator(".mini-hud").count(), 1);
  await page.mouse.up();
  assert.ok(await page.evaluate(() => window.swap));
  assert.equal(await unit.locator(".mini-hud").count(), 0);
  assert.equal(await unit.locator(".nm").getAttribute("class"), "nm");
  await page.keyboard.press("Escape");
  await unit.locator(".nm").click();
  assert.ok(await page.evaluate(() => sb.overlay.selectedIds.includes(testId)));
  await page.evaluate(() => { testWorld.marks = JSON.stringify(sb.editor.planning.observe().marks); });
  console.log("拖拽结束后切换棋子并点击侧注通过");

  await page.route("**/appearance/shell.json", r => r.fulfill({ json: { schema: 99, shell: { surface: "bad" } } }));
  assert.ok(await page.evaluate(async () => {
    const before = sbAppearance.current();
    try { await sbAppearance.use(["vegetation", "shell"]); } catch { return before === sbAppearance.current(); }
    return false;
  }));
  await page.unroute("**/appearance/shell.json");
  const memory = await page.evaluate(async () => {
    const samples = [];
    for (let i = 0; i < 20; i++) {
      const parts = i % 2 ? [] : ["vegetation", "shell", "board"];
      await sbAppearance.use(parts);
      await testFrame();
      const { geometries, textures } = sb.view.renderer.info.memory;
      samples.push({ geometries, textures, styles: document.querySelectorAll("style").length });
      if (sb.view.hf !== testWorld.hf || sb.store.doc !== testWorld.doc || sb.store.undo !== testWorld.undo ||
          !sb.scenery.group.children.includes(testWorld.tree) || !sb.overlay.selectedIds.includes(testId) ||
          JSON.stringify(sb.editor.planning.observe().marks) !== testWorld.marks ||
          JSON.stringify(sb.view.getCam()) !== JSON.stringify(testWorld.cam)) throw new Error("换肤修改了场景或选区");
    }
    return samples;
  });
  assert.deepEqual(memory.at(-1), memory[3]);
  assert.deepEqual(memory.at(-2), memory[2]);
  console.log("20 次组合切换后树木实例、场景、选区和资源计数稳定", memory.at(-1));

  await page.click("[data-reset]");
  await page.click("[data-part=vegetation]");
  await page.waitForFunction(() => sbAppearance.current().vegetation.crown === "round");
  await page.evaluate(() => document.getElementById("lyForest").click());
  assert.ok(await page.evaluate(() => !testWorld.tree.visible && document.getElementById("lyTrees").disabled));
  await page.click("[data-reset]");
  await page.waitForFunction(() => sbAppearance.current().vegetation.crown === "classic");
  assert.ok(await page.evaluate(() => !testWorld.tree.visible && document.getElementById("lyForest").checked));
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await vite.close();
  rmSync(cacheDir, { recursive: true, force: true });
}
