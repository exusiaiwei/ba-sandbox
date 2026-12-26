// node tests/plate-anchor.browser.mjs [Playwright index.mjs]
import assert from "node:assert/strict";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  await page.route("**/anchor.html", route => route.fulfill({ contentType: "text/html",
    body: '<link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/plate-hud.css">' }));
  await page.goto(vite.resolvedUrls.local[0] + "anchor.html");
  const results = await page.evaluate(async () => {
    const { applyPlateStatus, buildPlateInnerHtml } = await import("/src/plate-hud.ts");
    const { packCrit } = await import("/src/unit-status.ts");
    const results = [];
    for (const mode of ["rlbl", "rlbl compact", "rlbl sel", "lbl unit"]) {
      const el = document.createElement("div");
      el.className = mode;
      el.style.transform = "translate(300px, 300px)";
      el.innerHTML = buildPlateInnerHtml('<span class="gl" style="width:44px;height:22px"></span>', "BTR-MDM");
      document.body.append(el);
      const cache = { critsEl: el.querySelector(".mc-crits") };
      const top = () => el.querySelector(".ms").getBoundingClientRect().top;
      applyPlateStatus(el, 100, 0, 0, cache);
      const settle = () => Promise.all(el.getAnimations({ subtree: true })
        .filter(a => a instanceof CSSTransition).map(a => a.finished));
      await settle();
      const initial = top();
      applyPlateStatus(el, 50, 90, packCrit(1, 2, 1, 2), cache);
      await settle();
      const hp = el.querySelector(".mh-hp").getBoundingClientRect();
      const icons = Array.from(el.querySelectorAll(".mc-crit"), i => i.getBoundingClientRect());
      const damaged = top();
      applyPlateStatus(el, 100, 0, 0, cache);
      await settle();
      results.push({ mode, initial, damaged, repaired: top(), clear: hp.height > 0 && icons.length === 4 &&
        icons.every(r => r.height > 0 && r.bottom <= hp.top) });
      el.remove();
    }
    return results;
  });
  for (const row of results) {
    assert.equal(row.damaged, row.initial, row.mode + " 受损时剪影移动");
    assert.equal(row.repaired, row.initial, row.mode + " 修复时剪影移动");
    assert.ok(row.clear, row.mode + " 四个战损图标应在血条上方");
  }
  console.log("Plate anchors OK", results);
} finally {
  await browser?.close();
  await vite.close();
}
