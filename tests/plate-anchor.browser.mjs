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
    body: '<link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/plate-hud.css"><link rel="stylesheet" href="/src/design/gallery.css">' }));
  await page.goto(vite.resolvedUrls.local[0] + "anchor.html");
  const results = await page.evaluate(async () => {
    const { applyPlateStatus, buildPlateInnerHtml } = await import("/src/plate-hud.ts");
    const { packCrit } = await import("/src/unit-status.ts");
    const results = [];
    const modes = ["rlbl", "rlbl compact", "rlbl sel", "rlbl in-box", "rlbl roof-member roof-named", "rlbl roof-solo sel", "lbl unit"];
    for (const position of ["above", "below", "name"]) for (const mode of modes) {
      document.documentElement.dataset.critPosition = position;
      const el = document.createElement("div");
      el.className = mode;
      el.style.transform = "translate(300px, 300px)";
      const icon = mode === "rlbl" ? '<span class="gl" style="width:44px;height:22px"></span>'
        : '<span class="gl enamel" style="width:43px;height:23px"></span>';
      el.innerHTML = buildPlateInnerHtml(icon, "BTR-MDM");
      document.body.append(el);
      const cache = { critsEl: el.querySelector(".mc-crits") };
      const bounds = selector => {
        const { x, y, width, height } = el.querySelector(selector).getBoundingClientRect();
        return [x, y, width, height];
      };
      const anchors = () => [".ms", ".nm", ".mh-clasp"].map(bounds);
      applyPlateStatus(el, 100, 0, 0, cache);
      const settle = () => Promise.all(el.getAnimations({ subtree: true })
        .filter(a => a instanceof CSSTransition).map(a => a.finished));
      await settle();
      const initial = anchors();
      applyPlateStatus(el, 81, 18, packCrit(0, 0, 1, 0), cache);
      await settle();
      const partial = anchors();
      const partialHp = bounds(".mh-hp");
      const one = bounds(".mc-opt svg");
      applyPlateStatus(el, 50, 90, packCrit(1, 2, 1, 2), cache);
      await settle();
      const hp = el.querySelector(".mh-hp").getBoundingClientRect();
      const piece = el.querySelector(".ms").getBoundingClientRect();
      const name = el.querySelector(".nm").getBoundingClientRect();
      const icons = Array.from(el.querySelectorAll(".mc-crit"), i => i.getBoundingClientRect());
      const damaged = anchors();
      const damagedHp = bounds(".mh-hp");
      const all = bounds(".mc-opt svg");
      const gap = name.top - piece.bottom;
      const clear = icons.every(r => {
        if (!r.height) return false;
        if (position === "above" || mode === "lbl unit") return r.bottom <= hp.top;
        if (r.top < piece.bottom) return false;
        if (name.height === 0) return true;
        return position === "below" ? r.bottom <= name.top : r.top >= name.bottom;
      });
      applyPlateStatus(el, 100, 0, 0, cache);
      await settle();
      results.push({ mode: mode + " / " + position, initial, partial, damaged, repaired: anchors(),
        one, all, partialHp, damagedHp, gap, below: mode.startsWith("rlbl") && position === "below",
        visibleName: !!name.height, empty: !el.querySelector(".mc-crit"),
        clear: hp.height > 0 && icons.length === 4 && clear, bounds: [piece.bottom, name.top, name.bottom,
          Math.min(...icons.map(i => i.top)), Math.max(...icons.map(i => i.bottom))] });
      el.remove();
    }
    return results;
  });
  for (const row of results) {
    for (const state of ["partial", "damaged", "repaired"]) {
      assert.deepEqual(row[state], row.initial, row.mode + " " + state + " 剪影、名字或选框移动");
    }
    assert.deepEqual(row.partialHp, row.damagedHp, row.mode + " 血条移动");
    assert.ok(row.empty, row.mode + " 修复后仍有图标");
    assert.deepEqual(row.one, row.all, row.mode + " 已有部件图标移位");
    if (row.below) {
      assert.deepEqual(row.all.slice(2), [10.5, 10.5]);
      if (row.visibleName) assert.ok(row.gap >= 14 && row.gap <= 15.5, row.mode + " 预留间距 " + row.gap);
    }
    assert.ok(row.clear, row.mode + " 战损图标不应遮挡名字或剪影 " + row.bounds);
  }
  await page.evaluate(async () => {
    const { applyPlateStatus, buildPlateInnerHtml } = await import("/src/plate-hud.ts");
    const { packCrit } = await import("/src/unit-status.ts");
    document.documentElement.dataset.critPosition = "below";
    const el = document.createElement("div");
    el.className = "rlbl compact";
    el.style.transform = "translate(300px, 300px)";
    el.innerHTML = buildPlateInnerHtml('<span class="gl enamel" style="width:43px;height:23px"></span>', "M1A2 Abrams");
    document.body.append(el);
    applyPlateStatus(el, 50, 0, packCrit(1, 2, 1, 2), { critsEl: el.querySelector(".mc-crits") });
  });
  const silhouette = page.locator(".ms");
  const before = await silhouette.boundingBox();
  const crit = await page.locator(".mc-opt").boundingBox();
  await silhouette.hover();
  await page.locator(".nm").waitFor({ state: "visible" });
  assert.deepEqual(await silhouette.boundingBox(), before, "缩略牌悬停时剪影移动");
  assert.deepEqual(await page.locator(".mc-opt").boundingBox(), crit, "缩略牌悬停时战损图标移动");
  assert.ok((await page.locator(".nm").boundingBox()).y >= crit.y + crit.height, "缩略牌悬停名称与战损重叠");
  console.log("Plate anchors OK", results.length, "and compact hover");
} finally {
  await browser?.close();
  await vite.close();
}
