// node tests/shell.browser.mjs [Playwright index.mjs]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const vite = await createServer({ logLevel: "silent", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } });
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // 正式页面和真实控件，固定五人样本，不创建网络连接和 WebGL 上下文。
  const html = readFileSync("index.html", "utf8").replace('<script type="module" src="/src/main.ts"></script>', "");
  await page.route("**/shell.html", route => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(vite.resolvedUrls.local[0] + "shell.html");
  await page.evaluate(async () => {
    await import("/src/style.css");
    const { setupRoomMonitor } = await import("/src/room-monitor.ts");
    const { RoomChat } = await import("/src/chat.ts");
    const { setupPopovers } = await import("/src/shell-ui.ts");
    const { renderOverviewCard } = await import("/src/shell/overview.ts");
    const { bindAppearance } = await import("/src/design/controller.ts");
    const $ = id => document.getElementById(id);
    window.design = bindAppearance({
      refreshBoard() { throw new Error("换面板重绘棋子"); },
      refreshVegetation() { throw new Error("换面板重绘树林"); },
    });
    new RoomChat({ onRoomChange() {} }, () => null);
    setupPopovers({}, () => $("gridInput").focus());
    const { setupReleaseNotes } = await import("/src/shell/release-notes.ts");
    setupReleaseNotes({ unitDef: () => undefined });
    const members = new Map(Array.from({ length: 5 }, (_, i) => [i, {
      user: { name: "队友 " + i },
      health: { phase: i ? "ready" : "download", percent: 67, revision: 1, samples: [125, 139, 151] },
    }]));
    setupRoomMonitor({
      table: { ready: true, samples: [], activity: { map: "sample", replay: {}, revision: 1 } },
      onActivity() {}, onLecture(render) { render(); }, onStatus() {}, onRoomChange() {},
    }, { awareness: { getStates: () => members, getLocalState: () => null, setLocalStateField() {} }, mapName: () => "伊格纳利纳核电站" }, {}, { onFrame() {} });
    document.body.classList.add("replay-mode");
    for (const id of ["memberBtn", "chatBtn", "replayCard", "replayDock"]) $(id).hidden = false;
    $("replayCard").innerHTML = '<div style="height:920px">单位详情</div>';
    $("rpBody").innerHTML = renderOverviewCard({ scope: "live", teamA: "Alpha", teamB: "Bravo", showCaps: true });
    $("chatBtn").click();
  });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const input = page.locator("#chatInput");
  await input.fill("保留这段草稿");
  const transitions = () => page.evaluate(() => Promise.all(document.getAnimations().map(anim => anim.finished)));
  await transitions();
  const colors = () => page.evaluate(() => [".rp-kd-card", "#memberPanel", "#memberBtn", "#chatPanel"]
    .map(selector => getComputedStyle(document.querySelector(selector)).color));
  const classic = await colors();
  assert.ok(await page.evaluate(() => design.use(["shell"])));
  await transitions();
  const ivory = await colors();
  for (const i of [0, 1, 2]) assert.notEqual(ivory[i], classic[i]);
  assert.equal(ivory[3], classic[3]);
  assert.ok(await page.evaluate(() => design.use([])));
  await transitions();
  assert.deepEqual(await colors(), classic);
  assert.equal(await page.textContent("#memberSummary"), "4 / 5 已同步");
  const release = page.locator("#releaseBtn");
  const feedback = page.getByRole("link", { name: "反馈问题", exact: true });
  assert.ok(await release.evaluate(el => el.classList.contains("unread")));
  assert.ok(await page.locator("#releasePanel").isHidden());
  assert.ok(!(await page.textContent("#releaseChanges")).includes("珐琅剪影"));
  for (const [width, height] of [[1440,900], [960,700], [390,844], [854,480], [640,360], [568,320], [320,568]]) {
    await page.setViewportSize({ width, height });
    await settle();
    const boxes = await page.evaluate(() => ["bar", "memberBtn", "replayCard", "chatPanel", "gridBtn", "replayDock", "releaseBtn"]
      .map(id => document.getElementById(id).getBoundingClientRect().toJSON()));
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      assert.ok(b.left >= 0 && b.right <= width && b.height > 0 && b.bottom <= height, width + " 面板越界 " + i);
      for (const other of boxes.slice(0, i)) {
        assert.ok(b.top >= other.bottom || b.bottom <= other.top || b.right <= other.left || b.left >= other.right,
          width + " 面板重叠 " + i);
      }
    }
    assert.ok(await page.locator("#replayCard").evaluate(el => el.clientHeight >= 48), width + " 详情内容被压缩");
    for (const id of ["rpExitBtn", "chatInput"]) {
      assert.ok(await page.locator("#" + id).evaluate(el => {
        const {x,y,width,height} = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }), width + " 无法点击 " + id);
    }
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await page.locator("#memberBtn").click();
    const pop = await page.locator("#memberPanel").boundingBox();
    assert.ok(pop.x >= 0 && pop.x + pop.width <= width && pop.height >= (height < 350 ? 80 : 115) && pop.y + pop.height <= boxes[4].top);
    assert.deepEqual(await page.locator("#chatPanel").boundingBox(), {
      x: boxes[3].x, y: boxes[3].y, width: boxes[3].width, height: boxes[3].height,
    });
    await page.keyboard.press("Escape");
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await release.click();
    await transitions();
    const log = await page.locator("#releasePanel").boundingBox();
    assert.ok(log.x >= 0 && log.x + log.width <= width && log.y >= 0 && log.y + log.height <= boxes[4].top);
    assert.ok(await page.locator("#releasePanel").evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await release.evaluate(el => !el.classList.contains("unread")));
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("ba-sandbox:prefs")).seenRelease),
      JSON.parse(readFileSync("src/releases.json"))[0].version);
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#releasePanel").isHidden());
    assert.ok(await input.evaluate(el => el === document.activeElement));
    assert.equal(await input.inputValue(), "保留这段草稿");
    await page.locator("#hintBtn").click();
    await transitions();
    assert.ok(await page.locator("#hintPanel").evaluate(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    }), width + " 帮助面板越界");
    assert.ok(await feedback.isVisible());
    assert.match(await page.textContent("#feedbackScope"), /公开可见/);
    await page.keyboard.press("Escape");
  }
  // 拦截外部请求，用临时响应验证新标签页和实际发出的请求。
  const issues = "https://github.com/exusiaiwei/ba-sandbox/issues";
  await page.evaluate(() => history.replaceState(null, "", "?player=sample#room=private"));
  const requests = [];
  await page.context().route("https://**/*", route => {
    const request = route.request();
    if (request.isNavigationRequest()) requests.push(request);
    return route.fulfill({ contentType: "text/html", body: "<title>Issues</title>" });
  });
  await page.locator("#hintBtn").click();
  assert.equal(await feedback.getAttribute("href"), issues);
  const [external] = await Promise.all([page.waitForEvent("popup"), feedback.click()]);
  await external.waitForLoadState();
  assert.equal(external.url(), issues);
  assert.deepEqual(await external.evaluate(() => [window.opener === null, document.referrer]), [true, ""]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url(), issues);
  assert.equal(requests[0].method(), "GET");
  assert.equal(requests[0].postData(), null);
  assert.equal(requests[0].headers().referer, undefined);
  await external.close();
  await page.keyboard.press("Escape");
  console.log("帮助菜单中的反馈入口仅打开公开问题列表，不带来源和页面数据");
  await page.locator("#memberBtn").click();
  await page.locator("#planBtn").click();
  assert.ok(await page.locator("#memberPanel").isHidden());
  await page.locator("#planPanel .pop-close").click();
  assert.ok(await input.evaluate(el => el === document.activeElement));
  assert.deepEqual(errors, []);
  console.log("战况和成员同步换肤、七档右侧布局、弹层互斥、聊天草稿和焦点恢复通过");
} finally {
  await browser?.close();
  await vite.close();
}
