// node tests/board.browser.mjs [Playwright index.mjs]
import assert from "node:assert/strict";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/board.html", route => route.fulfill({ contentType: "text/html",
    body: `<!doctype html><link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/plate-hud.css">
      <canvas width="1100" height="800"></canvas><div id="labels"></div><div id="unitBox" hidden></div>` }));
  await page.goto(vite.resolvedUrls.local[0] + "board.html");
  await page.evaluate(async () => {
    const { BoardLayer } = await import("/src/board/layer.ts");
    const { createPiece } = await import("/src/board/renderer.ts");
    const { bindUnitSelection } = await import("/src/unit-selection.ts");
    const root = document.getElementById("labels");
    const members = ["马润", "海军陆战队突击步兵班", "山地步兵", "侦察", "甲", "乙"].map((name, i) => {
      const el = document.createElement("div");
      el.className = "lbl unit";
      el.dataset.id = String(i);
      root.append(el);
      const piece = createPiece(el, { mode: "plan", icon: '<span style="width:54px;height:28px"></span>', name },
        { renderer: "side", maxWidth: 160, gap: 6, accent: "#fcfcaa" });
      return { id: String(i), el, piece, selected: false, men: 7, color: i < 4 ? "#239fc9" : "#f94936" };
    });
    function repaint() {
      board.beginFrame();
      board.placeRoof("a", 9, 550, 540, members.slice(0, 4));
      board.placeRoof("b", 9, 550, 540, members.slice(4));
      board.endFrame();
    }
    const board = new BoardLayer(root, repaint);
    const overlay = { board, selectedIds: [] };
    bindUnitSelection({
      overlay, view: { canvas: document.querySelector("canvas"), onFrameStart() {} }, tools: {}, idle: () => true,
      editor: { unitToolsEnabled: true, onChange() {}, get: id => ({ id, type: "unit", color: "own", unitId: id === "1" ? 1 : 0 }) },
      catalog: { unitDef: () => ({}) }, select: ids => { overlay.selectedIds = ids; },
    });
    window.selection = () => overlay.selectedIds;
    window.neighbors = () => {
      board.clear();
      for (const member of members) member.el.style.display = "none";
      board.place(members[0], 550, 300);
      board.place(members[1], 550, 325);
    };
    window.damage = () => {
      members[3].alert = true;
      members[3].piece.update({ hpPct: 20, stressPct: 87, crit: 85 });
      repaint();
    };
    repaint();
  });
  const pos = id => page.locator(`[data-id="${id}"]`).boundingBox();
  const selected = () => page.evaluate(() => window.selection().sort());
  assert.equal(await page.locator(".mini-hud").count(), 0);
  assert.equal(await page.locator(".roof-stacked").count(), 3);
  const first = await pos(0);
  await page.evaluate(() => window.damage());
  assert.deepEqual(await pos(0), first);
  assert.equal(await page.locator(".roof-pill.has-alert").count(), 1);
  await page.keyboard.down("Shift");
  await page.mouse.move(450, 450);
  await page.mouse.down();
  await page.mouse.move(640, 535);
  assert.equal(await page.locator(".in-box").count(), 4);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  assert.deepEqual(await selected(), ["0", "1", "2", "3"]);
  await page.locator("button.roof-pill").click();
  assert.equal(await page.locator(".roof-stacked").count(), 0);
  const boxes = await Promise.all([0, 1, 2, 3, 4, 5].map(pos));
  for (const [upper, lower] of [[4, 2], [5, 3], [2, 1], [3, 0]]) {
    assert.ok(boxes[upper].y + boxes[upper].height < boxes[lower].y, "组内与敌我双方必须同时避让");
  }
  await page.locator('[data-id="1"] .nm').click();
  assert.deepEqual(await selected(), ["1"]);
  await page.locator('[data-id="0"] .ms').dblclick();
  assert.deepEqual(await selected(), ["0", "2", "3", "4", "5"]);
  await page.evaluate(() => window.neighbors());
  // 两个彼此相距 25px 的剪影。后一枚的透明上沿不能抢走前一枚的点击。
  await page.mouse.click(550, 269);
  assert.deepEqual(await selected(), ["0"]);
  await page.mouse.click(550, 294);
  assert.deepEqual(await selected(), ["1"]);
  assert.ok(await page.evaluate(() => {
    document.getElementById("labels").classList.add("passthrough");
    return !document.elementFromPoint(550, 294).closest(".unit");
  }));
  // 同一组先用 Kord 作基准，再换长名。解除驻楼后，名称不再受并排格子限制。
  const pairs = await page.evaluate(async () => {
    const { BoardLayer } = await import("/src/board/layer.ts");
    const { createPiece } = await import("/src/board/renderer.ts");
    const root = document.getElementById("labels");
    const board = new BoardLayer(root, () => {});
    const results = [];
    for (const mode of ["plan", "replay"]) for (const name of ["Kord", "Gornostrelki", "Marines", "海军陆战队突击步兵班"]) {
      const pair = [0, 1].map(id => {
        const el = document.createElement("div");
        el.className = mode === "plan" ? "lbl unit" : "rlbl";
        root.appendChild(el);
        const icon = mode === "plan" ? '<span style="width:53px;height:28px"></span>' : '<span style="width:43px;height:23px"></span>';
        const piece = createPiece(el, { mode, name, icon });
        return { id, el, piece, selected: false, men: 7, color: "#239fc9" };
      });
      board.beginFrame();
      board.placeRoof("pair", 1, 540, 300, pair);
      const [a, b] = pair.map(m => m.el.querySelector(".ms").getBoundingClientRect());
      const [na, nb] = pair.map(m => m.el.querySelector(".nm").getBoundingClientRect());
      board.place(pair[0], 540, 300);
      results.push({ mode, pitch: b.left - a.left, gap: nb.left - na.right,
        clean: !pair[0].el.style.getPropertyValue("--roof-name-width") && !pair[0].el.classList.contains("roof-tight") });
      board.clear();
      for (const m of pair) { m.piece.dispose(); m.el.remove(); }
    }
    return results;
  });
  for (const pair of pairs) {
    assert.equal(pair.pitch, pair.mode === "plan" ? 64 : 60);
    assert.ok(pair.gap >= 6 && pair.clean);
  }
// 两组使用相同剪影。实测整个过渡过程，含徽标移开、选中、悬停转移、取消和退楼。
  for (const mode of ["plan", "replay"]) {
    await page.evaluate(async mode => {
      const { BoardLayer } = await import("/src/board/layer.ts");
      const { createPiece } = await import("/src/board/renderer.ts");
      const root = document.createElement("div");
      root.id = mode === "plan" ? "labels" : "replayLabels";
      document.body.replaceChildren(root);
      const pieces = ["Kord", "PTRK Kornet", "Gornostrelki", "Gornostrelki", "Marines"].map((name, id) => {
        const el = document.createElement("div");
        el.className = mode === "plan" ? "lbl unit" : "rlbl";
        root.appendChild(el);
        const icon = mode === "plan" ? '<span style="width:53px;height:28px"></span>' : '<span style="width:43px;height:23px"></span>';
        const piece = createPiece(el, { mode, name, icon });
        return { id, el, piece, selected: false, men: 7, color: "#239fc9" };
      });
      const board = new BoardLayer(root, draw);
      function draw() {
        board.beginFrame();
        board.placeRoof("a", 9, 300, 400, pieces.slice(0, 2));
        board.placeRoof("b", 10, 570, 400, pieces.slice(2, 4));
        board.place(pieces[4], 790, 400, { solo: true });
        board.endFrame();
      }
      window.pick = id => {
        for (const m of pieces) {
          m.selected = m.id === id;
          m.piece.update({ selected: m.selected, hpPct: m.selected ? 50 : 100, crit: m.selected ? 85 : 0 });
        }
        draw();
      };
      draw();
      window.names = () => pieces.map(m => m.el.querySelector(".nm"))
        .filter(el => getComputedStyle(el).visibility === "visible").map(el => el.textContent);
      const sample = () => pieces.map(m => {
        const { x, y, width, height } = m.el.querySelector(".ms").getBoundingClientRect();
        return [x, y, width, height];
      });
      const coords = window.coords = new Set();
      function check() {
        if (!root.isConnected) return;
        coords.add(JSON.stringify(sample()));
        requestAnimationFrame(check);
      }
      check();
    }, mode);
    const names = () => page.evaluate(() => window.names());
    const mixed = ["Kord", "PTRK Kornet"];
    assert.deepEqual(await names(), []);
    const pill = await page.locator(".roof-pill").first().boundingBox();
    await page.mouse.move(pill.x + pill.width / 2, pill.y + 2);
    await page.waitForTimeout(450);
    assert.deepEqual(await names(), mixed, "指针停在原徽标上不能反复折叠");
    await page.locator(".ms").nth(2).hover();
    assert.deepEqual(await names(), ["Gornostrelki"]);
    const offset = await page.evaluate(() => {
      const center = el => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; };
      const a = document.querySelectorAll(".ms");
      return center(document.querySelector(".roof-shared .nm")) - (center(a[2]) + center(a[3])) / 2;
    });
    assert.ok(Math.abs(offset) < .1);
    await page.evaluate(() => pick(3));
    await page.mouse.move(100, 100);
    await page.waitForTimeout(300);
    assert.deepEqual(await names(), ["Gornostrelki"]);
    await page.evaluate(() => pick(1));
    assert.deepEqual(await names(), mixed);
    await page.evaluate(() => pick(4));
    assert.deepEqual(await names(), ["Marines"]);
    await page.waitForTimeout(180);
    await page.evaluate(() => pick(null));
    await page.waitForTimeout(180);
    assert.deepEqual(await names(), []);
    assert.equal(await page.evaluate(() => coords.size), 1, mode + " 剪影在交互中位移");
  }
  console.log("驻楼显名通过，规划与回放的每帧剪影位置不变");
  assert.deepEqual(errors, []);
  console.log("Board OK — asymmetric labels, two factions, damage, box, click and double-click");
} finally {
  await browser?.close();
  await vite.close();
}
