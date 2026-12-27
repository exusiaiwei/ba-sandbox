// node tests/piece.browser.mjs [Playwright index.mjs]
import assert from "node:assert/strict";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.route("**/piece.html", route => route.fulfill({ contentType: "text/html",
    body: '<!doctype html><link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/plate-hud.css">' }));
  await page.goto(vite.resolvedUrls.local[0] + "piece.html");
  const results = await page.evaluate(async () => {
    const { createPiece } = await import("/src/board/renderer.ts");
    const { packCrit } = await import("/src/unit-status.ts");
    const { miniature } = await import("/src/appearance.ts");
    const { unitIcon } = await import("/src/icons.ts");
    const el = document.createElement("div");
    el.style.transform = "translate(300px,300px)";
    document.body.append(el);
    const rect = selector => el.querySelector(selector).getBoundingClientRect();
    const results = [];
    for (const renderer of ["classic", "side"]) {
      for (const mode of ["plan", "replay"]) {
        for (const compact of mode === "plan" ? [false] : [false, true]) {
          for (const game of [true, false]) {
            const plan = mode === "plan";
            const icon = game
              ? '<span class="gl" style="width:' + (plan ? 53 : 43) + 'px;height:' + (plan ? 28 : 23) + 'px"></span>'
              : unitIcon({ type: "Vehicle", role: "Main Battle Tank" }, "enemy", plan ? 22 : 18);
            el.className = plan ? "lbl unit" : "rlbl";
            const style = renderer === "classic" ? miniature.board : { renderer, maxWidth: 154, gap: 6, accent: "#48eeff" };
            const piece = createPiece(el, { mode, name: "山地步兵 <img/>", icon }, style);
            piece.update({ compact, dimmed: true, firing: true, ghost: true, inBox: true, selected: true });
            const combination = ["dim", "fire", "unspotted", "in-box", "sel"].every(s => el.classList.contains(s));
            piece.update({ dimmed: false, ghost: false, inBox: false, selected: false });
            const settle = () => Promise.all(el.getAnimations({ subtree: true })
              .filter(a => a instanceof CSSTransition).map(a => a.finished));
            await settle();
            const geometry = piece.measure();
            const before = rect(".ms");
            const core = rect(renderer === "classic" ? ".mini-hud" : ".side-frame");
            const target = geometry.selectionPoint;
            const aligned = Math.abs(core.left + core.width / 2 - 300 - target.x) < 0.1 &&
              Math.abs(core.top + core.height / 2 - 300 - target.y) < 0.1;
            const metal = getComputedStyle(el.querySelector(".mh-clasp g:nth-child(2)")).stroke;
            const correctPaint = renderer === "classic" ? metal.includes("#ba-brass") : metal === "rgb(72, 238, 255)";
            piece.update({ crit: packCrit(0, 0, 0, 1) });
            const mobilityTop = rect(".mc-mob").top;
            piece.update({ hpPct: 60, stressPct: 86, crit: packCrit(1, 2, 1, 2) });
            piece.update({ flank: { inForest: true, ifvSupplyTier: 1, flareTier: 2, ammoTier: 2 } });
            await settle();
            const damaged = rect(".ms");
            const sameSlot = rect(".mc-mob").top === mobilityTop;
            const icons = Array.from(el.querySelectorAll(".mc-crit"), i => i.getBoundingClientRect());
            const label = rect(".nm");
            const hp = rect(".mh-hp");
            const clear = renderer === "classic"
              ? icons.every(r => r.height > 0 && r.bottom <= hp.top)
              : !el.querySelector(".mini-hud") && (compact ? !label.width : label.left >= damaged.right) &&
                icons.every((r, i) => r.height > 0 && r.right <= damaged.left && (!i || icons[i - 1].bottom < r.top));
            piece.update({ hpPct: 100, stressPct: 0, crit: 0 });
            await settle();
            const repaired = rect(".ms");
            const samePosition = [damaged, repaired].every(r => before.left === r.left && before.top === r.top);
            results.push({ mode, renderer, compact, game, clear, aligned, combination, samePosition, sameSlot, correctPaint,
              noHtml: !el.querySelector("img"), four: icons.length === 4 && hp.height > 0 });
            piece.dispose();
            piece.update({ selected: true });
            if (el.childElementCount || el.classList.contains("sel") || el.classList.contains("piece-side") ||
                el.style.getPropertyValue("--piece-metal") || !el.style.transform) throw Error("未正确归还棋子宿主");
          }
        }
      }
    }
    return results;
  });
  for (const result of results) {
    for (const key of ["clear", "aligned", "combination", "samePosition", "sameSlot", "correctPaint", "noHtml", "four"]) {
      assert.ok(result[key], JSON.stringify(result));
    }
  }
  console.log(`Pieces OK (${results.length} variants)`);
} finally {
  await browser?.close();
  await vite.close();
}
