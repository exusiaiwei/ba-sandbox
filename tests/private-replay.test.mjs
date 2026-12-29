import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { ReplayController } from "../src/replay-controller.ts";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const { ReplayPlayer } = await vite.ssrLoadModule("/src/replay-view.ts");
const { Room } = await vite.ssrLoadModule("/src/room.ts");

function player() {
  const calls = [];
  const store = { room: null, provider: { synced: true }, watchingLecture: false, readOnly: false };
  const replay = Object.assign(Object.create(ReplayPlayer.prototype), {
    replay: null, pending: null, store, playback: new ReplayController(store),
    host: { setLoading() {} },
    cancelLoad() { this.pending?.controller.abort(); this.pending = null; },
    async uploadToRoom() { calls.push("upload"); return "shared"; },
    async loadArrayBuffer(_, __, signal, table) {
      calls.push("open", table);
      assert.equal(signal.aborted, false);
      this.playback.open({ durationMs: 120000 });
      this.replay = {};
    },
  });
  const file = { name: "test.zip", async arrayBuffer() { calls.push("read"); return new ArrayBuffer(8); } };
  return { calls, replay, file };
}

test("房间外只在本机打开，不读写共享进度", async () => {
  const { calls, replay, file } = player();
  await replay.loadFile(file);
  assert.deepEqual(calls, ["read", "open", undefined]);
  assert.equal(replay.isPrivate, true);
  assert.equal(replay.locked, false);
  assert.equal(replay.sharedSecond, null);
  replay.applyRoomState();
  replay.playback.publish(true);
});

test("房间复盘版本不同会保留原规划，不能把版本冲突当作下载失败重试", async () => {
  const { Store } = await vite.ssrLoadModule("/src/store.ts");
  const recording = { replayId: "a", envId: "old", mapSlug: "coast", mapRevision: "1" };
  const site = { replayEnvId: "new", mapRevisions: { coast: "1" } };
  const store = new Store();
  store.site = site;
  const activity = { replay: recording };
  store.plan.connection = { provider: { synced: true }, table: { ready: true, activity }, room: {},
    binding: { permission: "write" } };
  const prev = store.doc;
  const { replay } = player();
  replay.store = store;
  replay.host.siteEnvironment = () => site;
  replay.applyRoomState = () => {};
  const failures = [];
  replay.roomError = (text, retry) => failures.push({ text, retry });
  await replay.followRoom();
  assert.equal(failures[0].retry, false);
  assert.match(failures[0].text, /版本不同.*结束复盘/);
  assert.doesNotMatch(failures[0].text, /保存批注/);
  assert.equal(store.doc, prev);
  assert.equal(store.switchingReplay, true);
  recording.envId = "new";
  recording.mapRevision = "2";
  assert.equal(store.replayVersionMismatch, true);
  recording.mapRevision = "1";
  assert.equal(store.replayVersionMismatch, false);
  activity.replay = undefined;
  assert.equal(store.switchingReplay, false);
  assert.equal(store.doc, prev);
});

test("隐藏烟幕时仍保留实录烟幕用于通视", () => {
  const { replay } = player();
  replay.replay = {};
  replay.showSmokes = false;
  replay.frame = { smokes: [{ t: 1, x: 10, y: 12, r: 45 }] };
  assert.deepEqual(replay.activeSmokes(), [{ x: 10, y: 12, r: 45 }]);
});

test("私看取消排队的镜头与光标，屏蔽草稿、地图、跟随与召集，返回后恢复", () => {
  const writes = [], views = [];
  let presence = { user: { name: "A" }, map: "plan", cursor: [1, 2], view: { map: "plan" } };
  const awareness = {
    getLocalState: () => presence,
    setLocalState(v) { presence = v; },
    setLocalStateField(k, v) { writes.push([k, v]); },
    getStates: () => new Map([[2, { user: { name: "B" }, view: { map: "elsewhere" } }]]),
  };
  const room = Object.assign(Object.create(Room.prototype), {
    store: { roomProvider: { awareness }, lecturer: null }, following: null,
    privateReplay: false, summonSeen: new Map(), slug: () => "plan",
    onFollow: p => views.push(p), renderMembers() {}, renderFollow() {}, hideToast() {},
    camTimer: setTimeout(() => writes.push("stale"), 500),
    cursorTimer: setTimeout(() => writes.push("stale"), 500),
    pendingCam: "stale", pendingCursor: [1, 2],
  });
  room.setPrivate(true);
  assert.equal(presence.view, null);
  assert.equal(presence.cursor, null);
  assert.equal(room.camTimer, null);
  assert.equal(room.cursorTimer, null);
  assert.equal(room.pendingCam, null);
  assert.equal(room.pendingCursor, null);
  room.mapChanged();
  room.cursor([2, 1]);
  room.draft({ type: "arrow" });
  room.camera({ mode: "2d", t: [100, 100] });
  room.follow(2);
  room.summon();
  assert.deepEqual(views, []);
  assert.deepEqual(writes, []);
  room.setPrivate(false);
  room.mapChanged();
  assert.deepEqual(writes, [["scene", null], ["map", "plan"], ["cursor", null]]);
});

test("房间中不允许自备表或听众换片，私下可同时选择本机表", async () => {
  const { replay, file, calls } = player();
  const table = new File(["{}"], "units.json");
  replay.store.room = {};
  replay.store.table = { ready: true, activity: { revision: 1 } };
  await replay.loadFile(file, table);
  replay.store.watchingLecture = true;
  await replay.loadFile(file);
  assert.deepEqual(calls, []);
  replay.store.room = null;
  replay.store.watchingLecture = false;
  await replay.loadFile(file, table);
  assert.deepEqual(calls, ["read", "open", table]);
});

test("取消读取本机表后，迟到的文件不再解析或覆盖目录", async () => {
  const { readUnitTable } = await vite.ssrLoadModule("/src/replay-catalog-ui.ts");
  const controller = new AbortController();
  const pending = Promise.withResolvers();
  const result = readUnitTable({ arrayBuffer: () => pending.promise }, {}, controller.signal);
  controller.abort();
  pending.resolve(new ArrayBuffer(8));
  await assert.rejects(result, { name: "AbortError" });
});

test("切换阵营时复用补给点徽标，并刷新已显示的颜色", t => {
  const { replay } = player();
  const css = new Map();
  const el = { classList: { toggle() {} }, querySelector: () => null,
    style: { getPropertyValue: k => css.get(k), setProperty: (k, v) => css.set(k, v) } };
  const supply = { netId: 9, team: 0, clientId: 1, x: 10, y: 20, initialPoints: 100 };
  globalThis.document = { body: { classList: { contains: () => false } }, createElement: () => el };
  t.after(() => { delete globalThis.document; });
  Object.assign(replay, {
    replay: { players: new Map() }, frame: { displayUnits: [], supplies: [{ supply, points: 90 }] },
    showSupplies: true, teamView: "all", filterPlayerId: null, skulls: { draw() {} },
    view: { hf: {}, viewportWidth: 200, viewportHeight: 200, metersPerPixel: () => 1,
      project: () => ({ x: 70, y: 50, visible: true }) },
    board: { beginFrame() {}, endFrame() {} }, labelPool: new Map(), supplyPool: new Map(),
    labelRoot: { appendChild() {} },
  });
  for (const color of ["#187abc", "#bc2d18", "#187abc"]) {
    replay.colors = { player: () => color };
    replay.placeLabels();
    assert.equal(replay.supplyPool.get(9), el);
    assert.equal(css.get("--c"), color);
  }
});

test("回放绘制按图层和点亮结果更新实例，退出清空烟幕、补给、火焰和轨迹", async t => {
  const { Scene } = await import("three");
  const { ReplayMeshes } = await vite.ssrLoadModule("/src/replay-meshes.ts");
  const { ReplayColors } = await vite.ssrLoadModule("/src/replay-colors.ts");
  const ring = { setLineDash() {}, beginPath() {}, arc() {}, stroke() {} };
  globalThis.document = { createElement: () => ({ getContext: () => ring }) };
  t.after(() => { delete globalThis.document; });
  const hf = { inside: () => true, meshHeight: () => 0, ground: () => 0, rules: { smokeHeight: 20 } };
  const meshes = new ReplayMeshes({ scene: new Scene(), mode: "3d", exag: 1 });
  const track = { netId: 7, clientId: 2, team: 0 };
  const frame = {
    tMs: 2000, displayUnits: [{ track, x: 8, y: 10, elev: 100 }], shots: [], missiles: [],
    smokes: [{ unitNetId: 7, x: 9, y: 10, r: 45, t: 0, endT: 20000 }],
    supplies: [{ supply: { ...track, x: 10, y: 12, initialPoints: 100 }, points: 90 }],
    collapses: [],
    impacts: [{ x: 12, y: 14, loss: { victimTeam: 1, victimNetId: 10, t: 1500 }, t: 1500 }],
  };
  const layers = {
    colors: new ReplayColors([], 0), matchesCat: () => true, filterPlayerId: null,
    visible: () => true, visibleLoss: () => true, spottedMissiles: new Map(), team: "all", showTracers: false, siteVersion: "1.5.0.1",
    showSmokes: true, showSupplies: true, hideUnit: () => false, hideSupply: () => false,
  };
  meshes.group.visible = true;
  const lines = meshes.group.children.find(m => m.isLineSegments);
  meshes.draw(hf, frame, {}, layers);
  const pools = [];
  meshes.group.traverse(m => { if (m.isInstancedMesh) pools.push(m); });
  assert.equal(pools.length, 9);
  assert.ok(pools.every(m => m.count > 0 && m.instanceMatrix.array.slice(0, m.count * 16).every(Number.isFinite)));
  assert.equal(lines.geometry.drawRange.count, 2);
  const bases = meshes.group.getObjectByName("replay-bases");
  assert.equal(bases.count, 1); // 空中投影
  const { innerRadius, outerRadius, thetaSegments } = bases.geometry.parameters;
  assert.ok(Math.abs(innerRadius / outerRadius - .34 / .358) < 1e-6);
  assert.equal(thetaSegments, 56);
  const surface = { ...frame, displayUnits: [{ ...frame.displayUnits[0], elev: 0 }] };
  for (const firing of [false, true]) {
    surface.displayUnits[0].firing = firing;
    meshes.draw(hf, surface, {}, layers);
    assert.equal(bases.count, 0);
    for (const focus of [{ hoveredNetId: 7 }, { selectedNetId: 7 }, { hoveredNetId: 7, selectedNetId: 7 }]) {
      meshes.draw(hf, surface, {}, { ...layers, ...focus });
      assert.equal(bases.count, 1);
      assert.equal(bases.instanceMatrix.array[0], 1);
    }
  }
  // 贴地悬停也有投影，升高后才连垂线。高处的地面单位不应被当成飞机。
  const { trackDefinitions } = await vite.ssrLoadModule("/src/replay.ts");
  for (const [type, elev, rings, vertices] of [
    ["Helicopter", 0, 0, 0], ["Helicopter", 1, 1, 0], ["Helicopter", 8, 1, 2],
    ["Plane", 100, 1, 2], ["Infantry", 20, 0, 0],
  ]) {
    const def = () => ({ type });
    const bound = { ...track, ...trackDefinitions({ unitDef: def, resolve: def }, 1) };
    const unit = { ...frame.displayUnits[0], track: bound, elev };
    meshes.draw(hf, { ...frame, displayUnits: [unit] }, {}, layers);
    assert.equal(bases.count, rings);
    assert.equal(lines.geometry.drawRange.count, vertices);
  }
  meshes.draw(hf, frame, {}, { ...layers, selectedNetId: 7, hoveredNetId: 7 });
  assert.equal(bases.count, 1);
  meshes.draw(hf, frame, {}, { ...layers, selectedNetId: 7, showSmokes: false, hideSupply: () => true, hideUnit: () => true });
  assert.equal(bases.count, 0);
  assert.equal(pools.filter(m => m.count).length, 2); // 仅剩击杀效果
  assert.equal(lines.geometry.drawRange.count, 0);
  assert.equal(frame.smokes.length, 1);
  const crossfire = {
    ...frame, impacts: [],
    shots: [{ shot: { t: 1980, weaponSlot: 19, shooterNetId: 7, targetNetId: 8 },
      ax: 10, ay: 10, ae: 2, bx: 90, by: 90, be: 3, team: 0, ageMs: 20 }],
    missiles: [{ track: { netId: 99, team: 1, clientId: 3 }, x: 10, y: 10, elev: 20, px: 20, py: 20, pe: 21 }],
  };
  const replay = { header: {}, shots: [], missiles: [], unitByNetId: new Map([[7, track], [8, { netId: 8, team: 1 }]]) };
  const active = { ...layers, showTracers: true };
  meshes.draw(hf, crossfire, replay, active);
  const fire = meshes.group.getObjectByName("replay-fire").children;
  assert.ok(fire.every(m => m.count > 0));
  meshes.draw(hf, crossfire, replay, { ...active, team: 0, visible: id => id === 7 });
  assert.ok(fire.every(m => m.count === 0)); // 隐藏的瞄准目标和敌方导弹
  assert.equal(lines.geometry.drawRange.count, 2); // 只剩本机垂线
  meshes.draw(hf, crossfire, replay, { ...active, team: 0, visible: () => false,
    spottedMissiles: new Map([[99, .5]]) });
  assert.ok(fire.some(m => m.count > 0)); // 来袭导弹独立点亮，射手仍然不可见
  meshes.draw(hf, frame, replay, { ...active, visible: () => false, visibleLoss: () => true });
  assert.ok(pools.slice(-2).some(m => m.count > 0));
  meshes.draw(hf, frame, replay, { ...active, visibleLoss: () => false });
  assert.ok(pools.slice(-2).every(m => m.count === 0));
  const tank = () => ({ type: "Vehicle", h: 3 });
  const bound = { ...track, ...trackDefinitions({ unitDef: tank, resolve: tank }, 1),
    spawnMs: 0, despawnMs: 8000, t: [0], x: [10], y: [10], yaw: [0], elev: [0], garrison: [] };
  const ap = { ...crossfire.shots[0].shot, weaponSlot: 11 };
  const duel = { ...replay, unitByNetId: new Map([[7, bound], [8, { ...bound, netId: 8, team: 1, x: [535] }]]), shots: [ap] };
  const cannon = { ...crossfire, displayUnits: [], missiles: [], shots: [{ ...crossfire.shots[0], shot: ap }] };
  meshes.draw(hf, cannon, duel, active);
  assert.equal(fire[0].count, 3); // 炮口亮芯、火焰和一条曳光，去掉原有的通用炮线
  assert.equal(lines.geometry.drawRange.count, 0);
  for (const opts of [{ visible: id => id === 7 }, { visible: id => id === 8 }, { filterPlayerId: 99 },
    { matchesCat: () => false }, { showTracers: false }]) {
    meshes.draw(hf, cannon, duel, { ...active, ...opts });
    assert.ok(fire.every(m => !m.count));
  }
  meshes.draw(hf, cannon, duel, { ...active, siteVersion: undefined });
  assert.ok(fire.every(m => !m.count));
  assert.equal(lines.geometry.drawRange.count, 2);
  const gun = () => ({ flight: [{ id: 931, kind: 40, min: 750, max: 2750, velocity: 50, top: 280, accel: 70 }] });
  const launcher = { ...track, ...trackDefinitions({ unitDef: gun, resolve: gun }, 1),
    spawnMs: 0, despawnMs: 8000, t: [0], x: [10], y: [10], yaw: [0], elev: [0], garrison: [] };
  const shot = { t: 1500, shooterNetId: 7, targetNetId: 0, weaponSlot: 931, gx: 1800, gy: 110 };
  const battery = { ...replay, unitByNetId: new Map([[7, launcher]]), shots: [shot] };
  const launch = { ...crossfire, displayUnits: [], missiles: [],
    shots: [{ ...crossfire.shots[0], shot, ageMs: 500 }] };
  meshes.draw(hf, launch, battery, active);
  const artillery = meshes.group.getObjectByName("replay-artillery").children;
  assert.ok(artillery.every(m => m.count > 0));
  assert.ok(fire.every(m => !m.count));
  assert.equal(lines.geometry.drawRange.count, 0); // 不重复绘制旧直线
  const flight = { ...launch, shots: [], tMs: 4400 };
  for (const opts of [{ visible: () => false }, { filterPlayerId: 99 }, { matchesCat: () => false },
    { showTracers: false }, { siteVersion: undefined }]) {
    meshes.draw(hf, flight, battery, { ...active, ...opts });
    assert.ok(artillery.every(m => !m.count));
  }
  meshes.draw(hf, flight, battery, active);
  assert.ok(artillery.some(m => m.count > 0));
  const cruise = { ...replay, missiles: [{ ammoId: 453, clientId: 2, netId: 91, spawnMs: 1200, despawnMs: 4000,
    terminal: { x: 15, y: 29, elev: 0, reason: 1 } }] };
  meshes.draw(hf, { ...flight, tMs: 3999 }, cruise, active);
  assert.equal(meshes.group.getObjectByName("replay-nuclear"), undefined);
  meshes.draw(hf, flight, cruise, { ...active, team: 1, visible: () => false });
  const cloud = meshes.group.getObjectByName("replay-nuclear").children;
  assert.ok(cloud.some(m => m.count));
  for (const opts of [{ showTracers: false }, { filterPlayerId: 9 }, { siteVersion: undefined }]) {
    meshes.draw(hf, flight, cruise, { ...active, ...opts });
    assert.ok(cloud.every(m => !m.count));
  }
  meshes.draw(hf, frame, {}, layers);
  meshes.clear();
  assert.equal(meshes.group.getObjectByName("replay-nuclear"), undefined);
  assert.equal(meshes.group.getObjectByName("replay-artillery"), undefined);
  assert.equal(meshes.group.getObjectByName("replay-fire"), undefined);
  assert.equal(meshes.group.visible, false);
  assert.ok(pools.every(m => m.count === 0));
  assert.equal(lines.geometry.drawRange.count, 0);
});

test("进入房间时，未共享的本机地图不广播位置、镜头或临时草稿", () => {
  const local = "pack-" + "0".repeat(24), writes = [];
  const activity = { map: "coast" };
  const awareness = { setLocalStateField: (k, v) => writes.push([k, v]), getStates: () => new Map() };
  const room = Object.assign(Object.create(Room.prototype), {
    store: { roomProvider: { awareness }, table: { activity } },
    slug: () => local, privateReplay: false,
  });
  room.mapChanged();
  room.cursor([1, 2]);
  room.camera({ mode: "2d", t: [50, 50] });
  room.draft({ type: "arrow" });
  room.summon();
  assert.deepEqual(writes, []);
  activity.map = local;
  room.mapChanged();
  assert.deepEqual(writes, [["scene", null], ["map", local], ["cursor", null]]);
});
