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
const site = join(root, "public/units.json");
const alternate = JSON.parse(readFileSync(site));
const squad = alternate.units.find(u => u.id === 57);
squad.cost += 10;
squad.arm[0] += 5;
delete squad.mods;
delete alternate.gameVersion;
const table = { name: "test.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(alternate)) };
const data = mkdtempSync(join(tmpdir(), "sandbox-shared-"));
const policy = join(data, "room-policy.json");
const key = randomBytes(16).toString("hex");
const errors = [], uploads = [];
const service = spawn(process.execPath, ["server/server.mjs"], {
  cwd: root, env: { ...process.env, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: data, MAX_ROOM_BYTES: "32768" },
  stdio: ["ignore", "pipe", "inherit"],
});
let vite, browser;

const wait = (page, goal, arg) => page.waitForFunction(goal, arg, { polling: 100, timeout: 90000 });
const synced = p => wait(p, () => sb.store.provider?.synced && sb.store.lectureReady);
const click = (p, id) => p.evaluate(id => document.getElementById(id).click(), id);
const plan = p => p.evaluate(() => ({
  hash: location.hash, camera: sb.view.getCam(), marks: JSON.parse(sb.store.exportJSON()).marks,
  slug: sb.view.hf.data.info.slug, active: sb.replay.active,
}));
const observed = p => p.evaluate(() => {
  const r = sb.replay, track = r.replay.unitByNetId.get(11);
  return { env: r.binding.environment.envId, cost: track.cost, hp: track.maxHp,
    visible: [...r.timeline.spotted(r.tMs, 0).spottedUnits] };
});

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

async function share(p, useTable) {
  const prev = await p.evaluate(() => sb.store.shared?.replayId);
  console.log("准备分享", await p.evaluate(() => ({
    room: sb.store.status, plan: sb.store.plan.connection.provider.synced, replay: !!sb.store.shared,
    connected: sb.store.provider.synced, watchingLecture: sb.store.watchingLecture,
  })));
  await p.setInputFiles("#replayFile", clip);
  await wait(p, () => document.getElementById("replayScope").open);
  if (useTable) {
    const event = p.waitForEvent("filechooser");
    await click(p, "shareWithTable");
    await (await event).setFiles(table);
  } else {
    assert.ok(await p.locator("#shareReplay").isEnabled());
    await click(p, "shareReplay");
  }
  await wait(p, id => sb.store.shared && sb.store.shared.replayId !== id && !sb.replay.pending, prev);
  await synced(p);
  return p.evaluate(() => {
    const r = sb.replay;
    if (r.playing) r.togglePlay();
    r.seek(155000, true, false, true);
    return sb.store.shared.replayId;
  });
}

async function exercise() {
  const [planner, speaker, guest, old] = await Promise.all(Array.from({ length: 4 }, client));
  await planner.evaluate(() => sb.editor.add({ map: "ignalina-powerplant", type: "unit", color: "own",
    unitId: 57, mods: { 814: 3346 }, pts: [[3222, 3300]] }));
  await Promise.all([speaker, guest, old].map(p => wait(p, () => sb.store.marks.size === 1)));
  const before = await plan(planner);
  await old.evaluate(() => {
    sb.store.provider.disconnect();
    sb.editor.add({ type: "mark", color: "own", map: "ignalina-powerplant", pts: [[10, 10]], label: "offline" });
  });
  await speaker.evaluate(() => { window.saved = { doc: sb.store.doc, undo: sb.store.undo }; });
  await speaker.evaluate(() => { window.stalePlanner = sb.editor.planning; });
  const first = await share(speaker, true);
  assert.ok(await speaker.evaluate(() => {
    try { stalePlanner.execute({ type: "clear" }); return false; } catch { /* 旧会话必须失效 */ }
    try { sb.editor.add({ type: "unit", unitId: 57, map: "black-coast", color: "enemy", pts: [[12, 12]] }); }
    catch { return sb.store.marks.size === 0 && !sb.editor.undo.canUndo(); }
    return false;
  }));
  console.log("发出跨表复盘邀请");
  await wait(guest, () => !!sb.store.invitation?.unitsRevision);
  assert.deepEqual(await plan(planner), before);
  assert.deepEqual(await plan(guest), before);
  const joinWith = async file => {
    const event = guest.waitForEvent("filechooser");
    await click(guest, "roomReplayJoin");
    await (await event).setFiles(file);
  };
  await joinWith(site);
  await wait(guest, () => !document.getElementById("rpSyncError").hidden);
  assert.deepEqual(await plan(guest), before);
  await joinWith(table);
  await wait(guest, () => sb.store.shared && sb.replay.tMs === 155000 && !sb.replay.playing);
  assert.equal(await guest.evaluate(() => sb.store.shared.replayId), first);
  const state = await observed(guest);
  assert.deepEqual(state, await observed(speaker));
  assert.deepEqual([state.cost, state.hp], [squad.cost, squad.arm[0]]);
  assert.ok(await guest.evaluate(() => sb.store.marks.size === 0 && sb.view.hf.data.info.slug === "black-coast"));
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
    const original = window.alert;
    let message;
    window.alert = text => { message = text; };
    try { window.finishRead(); await window.badFile; } finally { window.alert = original; }
    return { message, time: sb.replay.tMs, id: sb.store.shared?.replayId };
  });
  assert.match(failure.message, /ZIP/);
  assert.equal(failure.time, 155000);
  assert.equal(failure.id, first);
  console.log("无位移按住滑块和换片失败后跟随远端进度通过");
  await speaker.evaluate(() => sb.editor.add({ type: "smoke", color: "neutral", map: "black-coast", pts: [[230, 240]] }));
  await wait(guest, () => sb.store.marks.size === 1);
  await planner.evaluate(() => sb.editor.add({ type: "rubble", bldIdx: 0, color: "warn", map: "ignalina-powerplant", pts: [[110, 200]] }));
  await wait(speaker, () => saved.doc.getMap("marks").size === 2);
  assert.ok(await speaker.evaluate(() => sb.view.hf.rubbleSignature === "" && sb.view.hf.smokePuffs.length === 0));
  console.log("已验证双表解释、标绘隔离与地形");
  await speaker.evaluate(() => sb.store.toggleLecture());
  await wait(guest, () => sb.store.watchingLecture && sb.room.following !== null);
  assert.ok(await planner.evaluate(() => !sb.store.watchingLecture && sb.room.following === null && !sb.replay.active));
  await guest.evaluate(() => sb.store.provider.disconnect());
  await speaker.evaluate(() => sb.replay.seek(190000, true, false, true));
  await guest.evaluate(() => sb.store.provider.connect());
  await wait(guest, () => sb.store.provider.synced && sb.store.watchingLecture && sb.replay.tMs === 190000);
  assert.deepEqual(await observed(guest), await observed(speaker));
  console.log("讲解重连通过");
  await click(guest, "rpExitBtn");
  await wait(guest, () => !sb.store.shared && sb.store.marks.size === 2 && document.getElementById("chatPanel").dataset.ready === "true");
  assert.ok(await speaker.evaluate(() => sb.replay.tMs === 190000 && sb.replay.active));
  await speaker.evaluate(() => sb.store.toggleLecture());
  await wait(speaker, () => !sb.store.isLecturer && sb.store.lectureReady && sb.store.provider.synced);
  const second = await share(speaker, false);
  assert.notEqual(first, second);
  assert.equal(await speaker.evaluate(() => sb.store.marks.size), 0);
  await wait(guest, id => sb.store.invitation?.replayId === id, second);
  // 旧连接的进度和不匹配的邀请都不能切走当前规划。
  await guest.evaluate(() => {
    const s = sb.store;
    s.doc.getMap("invitations").set("latest", { ...s.invitation, envId: "ba-0000000000000000" });
  });
  await click(guest, "roomReplayJoin");
  await wait(guest, () => !document.getElementById("rpSyncError").hidden);
  assert.ok(await guest.evaluate(() => !sb.replay.active && !sb.store.shared && sb.store.marks.size === 2));
  await click(speaker, "rpExitBtn");
  assert.ok(await speaker.evaluate(() => sb.store.doc === saved.doc && sb.store.undo === saved.undo && sb.store.marks.size === 2));
  const result = await plan(planner);
  assert.deepEqual(result.camera, before.camera);
  assert.equal(result.hash, before.hash);
  assert.equal(result.marks.length, 2);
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
    const original = window.alert;
    let message;
    window.alert = text => { message = text; };
    try { await r.loadFile(file()); } finally { window.alert = original; }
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

  // 同时覆盖后台规划、共享复盘和本机私看。保留一笔已落本机、尚未发给服务端的编辑。
  await share(speaker, false);
  await planner.evaluate(async bytes => {
    await sb.replay.loadFile(new File([Uint8Array.from(bytes)], "local.zip"));
    window.privateNote = sb.editor.add({ type: "mark", color: "own", map: "black-coast", pts: [[65, 33]] });
  }, [...readFileSync(clip)]);
  const pendingEdit = p => p.evaluate(() => {
    const ws = sb.store.provider.ws;
    const send = ws.send.bind(ws);
    ws.send = data => { if (data[0] !== 0) send(data); };
    sb.editor.add({ type: "mark", color: "own", map: sb.view.hf.data.info.slug, pts: [[35, 40]], label: "pending" });
  });
  await Promise.all([speaker, guest].map(pendingEdit));
  writeFileSync(policy, JSON.stringify({ readOnly: true }));
  await Promise.all([planner, speaker, guest].map(p => wait(p, () =>
    sb.store.status === "obsolete" && sb.store.plan.connection.status === "obsolete")));
  for (const p of [speaker, guest]) {
    assert.ok(await p.evaluate(() => !sb.store.provider.shouldConnect && sb.store.readOnly && !sb.editor.writable &&
      !sb.editor.undo.undo() && document.getElementById("clearBtn").disabled));
  }
  assert.ok(await speaker.evaluate(() => sb.replay.locked && document.getElementById("rpPlay").disabled));
  const download = speaker.waitForEvent("download");
  await click(speaker, "exportBtn");
  const notes = JSON.parse(readFileSync(await (await download).path()));
  assert.equal(notes.marks.length, 1);
  assert.equal(notes.marks[0].label, "pending");
  assert.ok(!("replay" in notes) && !("baseTMs" in notes));
  assert.ok((await plan(guest)).marks.some(m => m.label === "pending"));
  assert.ok(await planner.evaluate(() => {
    const kept = sb.replay.isPrivate && !sb.replay.locked && sb.editor.writable && sb.editor.get(privateNote.id)
      && sb.editor.undo.undo() && !sb.editor.get(privateNote.id);
    sb.replay.exit();
    return kept && sb.store.readOnly && !sb.editor.writable;
  }));
  await click(speaker, "rpExitBtn");
  assert.ok(await speaker.evaluate(() => sb.store.status === "obsolete" && sb.store.marks.size === 2));
  // 先退出再导出也必须能取回被拒绝的批注，且不能混入原方案。
  assert.ok(await speaker.evaluate(() => !document.getElementById("recoverNotes").hidden));
  const recoveredFile = speaker.waitForEvent("download");
  await click(speaker, "recoverNotes");
  const recovered = JSON.parse(readFileSync(await (await recoveredFile).path()));
  assert.deepEqual(recovered.marks, notes.marks);
  assert.deepEqual(recovered.source, notes.source);
  assert.ok(await speaker.evaluate(() => document.getElementById("recoverNotes").hidden));
  assert.ok(!(await plan(speaker)).marks.some(m => m.label === "pending"));
  await speaker.evaluate(() => sb.room.leave());
  assert.ok(await speaker.evaluate(() => sb.store.status === "local" && sb.editor.writable && !sb.store.marks.size));
  await speaker.evaluate(key => sb.room.join(key), key);
  await synced(speaker);
  assert.ok(await speaker.evaluate(() => sb.store.readOnly && sb.store.marks.size === 2));
  writeFileSync(policy, JSON.stringify({ readOnly: false }));
  await guest.evaluate(key => sb.room.join(key), key);
  await synced(guest);
  assert.ok(await guest.evaluate(() => !sb.store.readOnly && sb.store.marks.size === 2));
  await guest.evaluate(() => sb.editor.add({ type: "mark", color: "own", map: "ignalina-powerplant",
    pts: [[50, 60]], label: "resumed" }));
  await wait(speaker, () => sb.store.marks.size === 3);
  assert.deepEqual((await plan(speaker)).marks.filter(m => m.label).map(m => m.label), ["resumed"]);
  await guest.evaluate(() => sb.editor.undo.undo());
  await wait(speaker, () => sb.store.marks.size === 2);
  console.log("在线热切只读、未同步规划与批注导出、私看隔离、重新协商写入通过");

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
