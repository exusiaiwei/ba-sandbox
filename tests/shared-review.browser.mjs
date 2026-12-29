// 可选多端回归。node tests/shared-review.browser.mjs [Playwright 的 index.mjs 绝对路径]
// 合成录像只含黑海岸上的两个出生事件（单位 57 与 235），无实录或玩家数据。
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const clip = join(root, "tests/fixtures/black-coast.synthetic.replay.zip");
const data = mkdtempSync(join(tmpdir(), "sandbox-shared-"));
const policy = join(data, "room-policy.json");
const key = randomBytes(16).toString("hex");
const errors = [], uploads = [];
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: data, MAX_ROOM_BYTES: "32768" },
  stdio: ["ignore", "pipe", "inherit"],
});
let vite, browser;

const wait = (page, goal, arg) => page.waitForFunction(goal, arg, { polling: 100, timeout: 45000 });
const synced = p => wait(p, () => sb.store.provider?.synced && sb.store.lectureReady && sb.store.table?.ready && sb.store.table.activity?.map);
const click = (p, id) => p.evaluate(id => document.getElementById(id).click(), id);
const plan = p => p.evaluate(() => ({
  hash: location.hash, camera: sb.view.getCam(), marks: JSON.parse(sb.store.exportJSON()).marks,
  slug: sb.view.hf.data.info.slug, active: sb.replay.active,
}));
async function client() {
  const p = await browser.newPage({ viewport: { width: 960, height: 700 }, deviceScaleFactor: 0.4 });
  await p.addInitScript(() => localStorage.setItem("ba-sandbox:prefs", JSON.stringify({
    layers: { shadows: false, trees: false, buildings: false },
  })));
  p.on("pageerror", e => { console.error(e.message); errors.push(e.message); });
  p.on("dialog", async d => { console.error(d.message()); errors.push(d.message()); await d.dismiss(); });
  p.on("request", r => {
    if (r.method() !== "POST") return;
    if (r.url().includes("/replays/")) { console.log("上传合成录像"); uploads.push(r.postDataBuffer()); }
    else if (r.postDataBuffer()?.length > 2048) errors.push("协商中出现大文件");
  });
  await p.goto(vite.resolvedUrls.local[0] + "#ignalina-powerplant;room=" + key, { waitUntil: "domcontentloaded" });
  // 在软件渲染环境中可跳过 GPU 绘制。真实地形、UI、Worker、IndexedDB 与同步服务仍运行。
  await wait(p, () => !!window.sb?.view.renderer);
  if (!process.env.TEST_WEBGL) await p.evaluate(() => { sb.view.renderer.render = () => {}; });
  await wait(p, () => sb.view.hf && document.getElementById("loading").hidden);
  await synced(p);
  return p;
}

async function share(p) {
  const prev = await p.evaluate(() => sb.store.shared?.replayId);
  await p.setInputFiles("#replayFile", clip);
  await wait(p, id => sb.store.shared && sb.store.shared.replayId !== id && !sb.replay.pending, prev);
  await synced(p);
  return p.evaluate(() => sb.store.shared.replayId);
}
const joined = (p, id) => wait(p, id => sb.store.shared?.replayId === id && !sb.replay.pending, id);
// 讲解席掌控播放，其他有写权限的队员仍可摆棋。两人的历史只撤销各自的改动。
async function checkReplayPieces(speaker, guest) {
  const members = [speaker, guest];
  const sharedIds = async wanted => Promise.all(members.map(p => wait(p, ids => {
    const idsNow = sb.editor.forMap("black-coast").map(m => m.id);
    return idsNow.length === ids.length && ids.every(id => idsNow.includes(id)) &&
      document.querySelectorAll("#labels .unit.manual").length === ids.length;
  }, wanted)));
  const real = p => p.evaluate(() => {
    const r = sb.replay;
    return {
      t: r.tMs, roster: [...r.replay.unitByNetId.keys()], kills: r.replay.kills.length,
      spotted: [0, 1].map(side => [...r.timeline.spotted(r.tMs, side).spottedUnits]),
      report: document.querySelector("#rpKdMeta").textContent,
    };
  });
  const before = await Promise.all(members.map(real));
  const place = async (p, unitId, x, y) => {
    await p.click('#toolBtns [data-t="unit"]');
    assert.ok(await p.locator("#replayDrawer").isHidden());
    await p.click('#unitList [data-id="' + unitId + '"]');
    await p.mouse.click(x, y);
    await wait(p, uid => sb.editor.get(sb.overlay.selectedId)?.unitId === uid, unitId);
    assert.ok(await p.locator("#unitCard").isVisible());
    assert.equal(await p.evaluate(() => sb.overlay.unitFinish), "ivory-wire");
    return p.evaluate(() => sb.overlay.selectedId);
  };
  const a = await place(speaker, 235, 578, 360);
  await sharedIds([a]);
  assert.ok(await guest.evaluate(() => !sb.editor.undo.canUndo() && sb.store.watchingLecture));
  const b = await place(guest, 57, 693, 415);
  await sharedIds([a, b]);
  await click(speaker, "undoBtn");
  await sharedIds([b]);
  await click(guest, "undoBtn");
  await sharedIds([]);
  await click(speaker, "redoBtn");
  await sharedIds([a]);
  assert.deepEqual(await Promise.all(members.map(real)), before);
  await click(speaker, "undoBtn");
  await sharedIds([]);
  console.log("共享手摆、讲解中双端独立撤销、视野与战报隔离通过");
}

async function exercise() {
  const [planner, speaker, guest, old] = await Promise.all(Array.from({ length: 4 }, client));
  await planner.evaluate(() => sb.editor.add({ map: "ignalina-powerplant", type: "unit", color: "own",
    unitId: 57, mods: { 814: 3346 }, pts: [[3222, 3300]] }));
  await Promise.all([speaker, guest, old].map(p => wait(p, () => sb.store.marks.size === 1)));
  await Promise.all([planner, speaker, guest].map(p => wait(p, () => !!window.sbAppearance)));
  const before = await plan(planner);
  await planner.evaluate(() => sbAppearance.use(["board"]));
  await guest.evaluate(() => sbAppearance.use(["shell"]));
  assert.deepEqual(await plan(planner), before);
  assert.ok(await speaker.evaluate(() => sbAppearance.current().board.renderer === "classic"));
  assert.ok(await planner.evaluate(() => sbAppearance.current().shell.surface === "classic"));
  await old.evaluate(() => {
    sb.store.provider.disconnect();
    sb.editor.add({ type: "mark", color: "own", map: "ignalina-powerplant", pts: [[10, 10]], label: "offline" });
  });
  await speaker.evaluate(() => { window.saved = { doc: sb.store.doc, undo: sb.store.undo }; });
  await speaker.evaluate(() => { window.stalePlanner = sb.editor.planning; });
  await wait(speaker, () => document.querySelectorAll(".member-row").length === 3);
  await click(speaker, "memberBtn");
  await wait(speaker, () => document.getElementById("memberSummary").textContent.startsWith("3 / 3"));
  await speaker.evaluate(() => {
    window.planProvider = sb.store.roomProvider;
    sb.store.toggleLecture();
  });
  await wait(guest, () => sb.store.watchingLecture);
  console.log("规划成员与讲解席通过");
  // 模拟一名队员拿不到录像。聊天、成员、进度不受影响。
  await guest.route("**/ws/replays/**", route => route.fulfill({ status: 404 }));
  const first = await share(speaker);
  await joined(planner, first);
  await wait(guest, () => !document.getElementById("rpSyncError").hidden);
  assert.ok(await guest.evaluate(() => !sb.editor.writable));
  assert.ok(await speaker.evaluate(() => !sb.replay.playing && sb.replay.tMs === 0 && sb.store.isLecturer &&
    sb.store.roomProvider === planProvider && sb.store.provider !== planProvider));
  assert.ok(await planner.evaluate(() => sb.store.watchingLecture && document.getElementById("rpExitBtn").disabled));
  await click(speaker, "chatBtn");
  await speaker.fill("#chatInput", "看到这里");
  await click(speaker, "chatSend");
  await wait(guest, () => document.getElementById("chatLog").textContent.includes("看到这里"));
  await wait(speaker, () => document.getElementById("memberList").textContent.includes("未同步"));
  await guest.unroute("**/ws/replays/**");
  await click(guest, "rpRetry");
  await joined(guest, first);
  await wait(guest, () => sb.room.following !== null);
  assert.ok(await guest.evaluate(() => document.getElementById("chatLog").textContent.includes("看到这里")));
  console.log("全房自动进入、失败重试与跨场景聊天通过");
  assert.ok(await speaker.evaluate(() => {
    try { stalePlanner.execute({ type: "clear" }); return false; } catch { /* 旧会话必须失效 */ }
    const note = { type: "unit", unitId: 57, map: "black-coast", color: "enemy", pts: [[12, 12]] };
    for (const patch of [{ unitId: -7 }, { map: "ignalina-powerplant" }, { mods: { 814: -1 } },
      { pts: [[-1, 0]] }, { type: "rubble" }, { type: "arrow", route: {} }]) {
      try { sb.editor.add({ ...note, ...patch }); return false; } catch { /* 批注不可修改地形或写入未知单位 */ }
    }
    return sb.store.marks.size === 0 && !sb.editor.undo.canUndo();
  }));
  await checkReplayPieces(speaker, guest);
  assert.ok(await guest.evaluate(async () => {
    const table = sb.store.table;
    try { await table.change({ action: "end", replayId: sb.store.shared.replayId }); return false; }
    catch { return true; }
  }));
  await speaker.evaluate(() => sb.store.toggleLecture());
  await wait(guest, () => !sb.store.watchingLecture);
  await speaker.evaluate(() => sb.replay.seek(155000, true, false, true));
  await wait(guest, () => sb.replay.tMs === 155000);
  // 按住但没有 input 事件时，暂停定位不能丢。下一次远端更新恰好在错误文件读取期间到达。
  await guest.evaluate(() => document.getElementById("rpScrub").dispatchEvent(new PointerEvent("pointerdown")));
  await speaker.evaluate(() => sb.replay.seek(125000, true, false, true));
  await wait(guest, () => sb.store.replayState.get("baseTMs") === 125000);
  await guest.evaluate(() => window.dispatchEvent(new PointerEvent("pointerup")));
  assert.equal(await guest.evaluate(() => sb.replay.tMs), 125000);
  await guest.evaluate(() => {
    const file = new File([], "bad.zip");
    file.arrayBuffer = () => new Promise(resolve => { window.finishRead = () => resolve(new ArrayBuffer(0)); });
    window.badFile = sb.replay.loadFile(file);
  });
  await speaker.evaluate(() => sb.replay.seek(155000, true, false, true));
  await wait(guest, () => sb.store.replayState.get("baseTMs") === 155000);
  const failure = await guest.evaluate(async () => {
    window.finishRead();
    await window.badFile;
    const message = document.getElementById("rpSyncError").textContent;
    return { message, time: sb.replay.tMs, id: sb.store.shared?.replayId };
  });
  assert.match(failure.message, /ZIP/);
  assert.equal(failure.time, 155000);
  assert.equal(failure.id, first);
  console.log("无位移按住滑块和换片失败后跟随远端进度通过");
  await speaker.evaluate(() => sb.editor.add({ type: "smoke", color: "neutral", map: "black-coast", pts: [[230, 240]] }));
  await wait(guest, () => sb.store.marks.size === 1);
  await speaker.evaluate(() => sb.store.toggleLecture());
  await wait(guest, () => sb.store.watchingLecture);
  await guest.evaluate(() => sb.editor.add({ type: "unit", unitId: 57, mods: { 814: 3346 },
    color: "own", map: "black-coast", pts: [[3500, 3200]] }));
  await wait(speaker, () => sb.store.marks.size === 2);
  await guest.evaluate(() => sb.store.provider.disconnect());
  await speaker.evaluate(() => sb.replay.seek(190000, true, false, true));
  await guest.evaluate(() => sb.store.provider.connect());
  await wait(guest, () => sb.store.provider.synced && sb.store.watchingLecture && sb.replay.tMs === 190000);
  await click(guest, "memberRetry");
  await wait(guest, () => !sb.replay.pending && sb.store.marks.size === 2 && sb.replay.tMs === 190000);
  // 五个在线浏览器共享同一时间轴。两个迟到者分别使用不同的外观和屏幕宽度。
  const [late, small] = await Promise.all([client(), client()]);
  await small.setViewportSize({ width: 390, height: 844 });
  for (const p of [late, small]) {
    await joined(p, first);
    await wait(p, () => document.querySelectorAll("#labels .unit.manual").length === 1 &&
      sb.editor.forMap("black-coast").some(m => m.mods?.[814] === 3346));
    await wait(p, () => window.sbAppearance && sb.replay.tMs === 190000 && sb.store.watchingLecture);
  }
  await late.evaluate(() => sbAppearance.use(["vegetation"]));
  await small.evaluate(() => sbAppearance.use(["board", "shell"]));
  await wait(speaker, () => document.querySelectorAll(".member-row").length === 5);
  assert.ok(await speaker.evaluate(() => sbAppearance.current().vegetation.crown === "classic"));
  assert.ok(await late.evaluate(() => sbAppearance.current().vegetation.crown === "round"));
  assert.ok(await small.evaluate(() => sb.replay.tMs === 190000 && sb.store.watchingLecture &&
    sbAppearance.current().board.renderer === "side" && sbAppearance.current().shell.surface === "ivory"));
  assert.ok(await guest.evaluate(() => sbAppearance.current().shell.surface === "ivory"));
  assert.ok(await planner.evaluate(() => sbAppearance.current().board.renderer === "side"));
  await Promise.all([late.close(), small.close()]);
  console.log("五人复盘独立换肤与小屏同步通过");
  // 收到换片前启动的慢包必须应用到最新场景，禁止恢复旧时间轴。
  const delayed = Promise.withResolvers();
  await planner.route("**/appearance/board.json", route => delayed.resolve(route), { times: 1 });
  await planner.evaluate(() => { window.slowSkin = sbAppearance.use(["board", "vegetation"]); });
  const held = await delayed.promise;
  // 整个房间连接断开期间换片，恢复时不能把旧进度写回。
  await guest.evaluate(() => {
    window.firstNotes = sb.editor.capture();
    sb.store.roomProvider.disconnect();
  });
  const second = await share(speaker);
  await guest.evaluate(() => sb.store.roomProvider.connect());
  await Promise.all([planner, guest].map(p => joined(p, second)));
  assert.ok(await guest.evaluate(() => !firstNotes() && !sb.store.marks.size && sb.replay.tMs === 0 &&
    sb.store.watchingLecture && !document.querySelector("#labels .manual") && !sb.editor.undo.canUndo()));
  await held.continue();
  assert.ok(await planner.evaluate(async id => await slowSkin && sb.store.shared.replayId === id &&
    sb.replay.tMs === 0 && sbAppearance.current().vegetation.crown === "round", second));
  await click(speaker, "rpExitBtn");
  await Promise.all([speaker, planner, guest].map(p => wait(p, () => !sb.replay.active && sb.store.marks.size === 1)));
  assert.ok(await speaker.evaluate(() => sb.store.doc === saved.doc && sb.store.undo === saved.undo && sb.store.isLecturer &&
    !sb.overlay.manualPieces && !document.querySelector("#labels .manual")));
  await speaker.evaluate(() => sb.store.toggleLecture());
  await wait(guest, () => !sb.store.watchingLecture);
  const result = await plan(planner);
  assert.deepEqual(result.marks, before.marks);
  assert.equal(result.hash, before.hash);
  assert.ok(await planner.evaluate(() => sbAppearance.current().board.renderer === "side"));
  assert.ok(await guest.evaluate(() => sbAppearance.current().shell.surface === "ivory"));
  console.log("重连、迟到、讲解中标绘、换片与全房共同返回通过");
  await speaker.selectOption("#mapSel", "black-coast");
  await wait(guest, () => sb.view.hf.data.info.slug === "black-coast");
  await guest.selectOption("#mapSel", "ignalina-powerplant");
  await wait(speaker, () => sb.view.hf.data.info.slug === "ignalina-powerplant");
  await planner.evaluate(() => sb.room.leave());
  // 损坏片源须在切换之前拒绝，原来的私看批注与撤销栈保留。
  const kept = await planner.evaluate(async bytes => {
    const r = sb.replay;
    const file = () => new File([Uint8Array.from(bytes)], "local.zip");
    await r.loadFile(file());
    if (r.playing) r.togglePlay();
    const previous = r.replay;
    const note = sb.editor.add({ type: "mark", color: "own", map: "black-coast", pts: [[65, 33]] });
    const text = new TextDecoder().decode(Uint8Array.from(bytes));
    const offset = text.indexOf('600, "fightId"');
    if (offset < 0) throw new Error("缺少合成时长");
    bytes.splice(offset, 3, 34, 120, 34);
    await r.loadFile(file());
    const message = document.getElementById("rpSyncError").textContent;
    const preserved = r.replay === previous && r.isPrivate && sb.editor.get(note.id)?.id === note.id;
    sb.editor.undo.undo();
    const undone = !sb.editor.get(note.id) && sb.editor.undo.canRedo();
    r.exit();
    return { message, preserved, undone };
  }, [...readFileSync(clip)]);
  assert.match(kept.message, /时长/);
  assert.ok(kept.preserved && kept.undone);
  console.log("错误时长未切走私看录像，原批注可撤销");
  assert.deepEqual(uploads, [readFileSync(clip), readFileSync(clip)]);

  await speaker.evaluate(() => sb.editor.add({ type: "mark", color: "own", map: "ignalina-powerplant", pts: [[40, 50]] }));
  await wait(guest, () => sb.store.marks.size === 2);
  const third = await share(speaker);
  await joined(guest, third);
  await speaker.evaluate(() => {
    const ws = sb.store.provider.ws;
    const send = ws.send.bind(ws);
    ws.send = data => { if (data[0] !== 0) send(data); };
    sb.editor.add({ type: "mark", color: "own", map: "black-coast", pts: [[35, 40]], label: "pending" });
    sb.editor.add({ type: "unit", unitId: 57, mods: { 814: 3346 }, color: "enemy", map: "black-coast", pts: [[70, 90]] });
  });
  writeFileSync(policy, JSON.stringify({ readOnly: true }));
  await Promise.all([speaker, guest].map(p => wait(p, () => sb.store.status === "obsolete" && !sb.editor.writable)));
  assert.ok(await speaker.evaluate(() => sb.replay.locked && document.getElementById("rpPlay").disabled &&
    document.querySelector('#toolBtns [data-t="unit"]').disabled && !sb.editor.undo.undo()));
  await speaker.evaluate(() => sb.room.leave());
  assert.ok(await speaker.evaluate(() => sb.store.status === "local" && !!sb.store.interruptedNotes.length));
  const recoveredFile = speaker.waitForEvent("download");
  await click(speaker, "recoverNotes");
  const recovered = JSON.parse(readFileSync(await (await recoveredFile).path()));
  assert.equal(recovered.marks[0].label, "pending");
  assert.equal(recovered.marks[1].unitId, 57);
  assert.deepEqual(recovered.marks[1].mods, { 814: 3346 });
  assert.equal(recovered.source.mapRevisions["black-coast"], recovered.mapRevisions["black-coast"]);
  writeFileSync(policy, JSON.stringify({ readOnly: false }));
  await speaker.evaluate(key => sb.room.join(key), key);
  await joined(speaker, third);
  await click(speaker, "rpExitBtn");
  await wait(speaker, () => !sb.replay.active && sb.store.marks.size === 2);
  await speaker.evaluate(() => sb.room.leave());
  writeFileSync(policy, JSON.stringify({ generation: "second" }));
  await speaker.evaluate(key => sb.room.join(key), key);
  await synced(speaker);
  await old.evaluate(() => sb.store.provider.connect());
  await wait(old, () => sb.store.status === "obsolete");
  assert.ok((await plan(old)).marks.some(m => m.label === "offline"));
  assert.equal((await plan(speaker)).marks.length, 0);
  await speaker.evaluate(() => sb.room.leave());
  writeFileSync(policy, JSON.stringify({ generation: "initial", readOnly: true }));
  await speaker.evaluate(key => sb.room.join(key), key);
  await synced(speaker);
  assert.ok(await speaker.evaluate(() => sb.store.readOnly && sb.store.marks.size === 2));
  writeFileSync(policy, JSON.stringify({ generation: "initial" }));
  await speaker.evaluate(key => sb.room.join(key), key);
  await synced(speaker);
  await guest.evaluate(key => sb.room.join(key), key);
  await synced(guest);
  assert.ok(await guest.evaluate(() => !sb.store.readOnly));
  await speaker.evaluate(() => sb.store.doc.getMap("test").set("padding", "x".repeat(33000)));
  await Promise.all([speaker, guest].map(p => wait(p, () => sb.store.status === "obsolete" && !sb.editor.writable)));
  await speaker.evaluate(key => sb.room.join(key), key);
  await synced(speaker);
  assert.ok(await speaker.evaluate(() => sb.store.readOnly && sb.store.marks.size === 2));
  console.log("文档超限通知全部写者，再次进入只读通过");
  assert.deepEqual(errors, []);
}

try {
  const [line] = await once(service.stdout, "data");
  const target = "http://127.0.0.1:" + /端口 (\d+)/.exec(String(line))[1];
  vite = await createServer({ root, logLevel: "silent", cacheDir: join(data, "vite"),
    // 仅低精度软件绘制模式缩小地表网格，视野和同步仍用原始地图数据。
    plugins: process.env.TEST_WEBGL === "lite" ? [{
      name: "test-small-surface",
      transform(code, id) {
        if (id.endsWith("/src/view.ts")) return code.replace("const MAX_SEGMENTS = 1024", "const MAX_SEGMENTS = 128");
      },
    }] : [],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null, proxy: { "/ws": { target, ws: true } } } });
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  await exercise();
  console.log("共享复盘与规划隔离、讲解重连、实例升级和旧标签页回归通过");
} finally {
  await browser?.close();
  if (service.exitCode === null && service.signalCode === null) {
    const exit = once(service, "exit");
    service.kill();
    await exit;
  }
  await vite?.close();
  rmSync(data, { recursive: true, force: true });
}
