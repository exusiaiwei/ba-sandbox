import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
});
after(() => vite.close());
const { ReplayPlayer } = await vite.ssrLoadModule("/src/replay-view.ts");
const { Room } = await vite.ssrLoadModule("/src/room.ts");

function player() {
  const calls = [];
  const replay = Object.assign(Object.create(ReplayPlayer.prototype), {
    replay: null, pending: null, loadedFileId: "",
    store: { room: {}, provider: { synced: true }, watchingLecture: false },
    host: { setLoading() {} },
    cancelLoad() { this.pending?.controller.abort(); this.pending = null; },
    async uploadToRoom() { calls.push("upload"); return "shared"; },
    async loadArrayBuffer(_, __, id) { calls.push(id); this.loadedFileId = id; this.replay = {}; },
  });
  const file = { name: "test.zip", async arrayBuffer() { calls.push("read"); return new ArrayBuffer(8); } };
  return { calls, replay, file };
}

test("房间私看默认不上传，不读写共享进度，讲解不能接管本机时间轴", async () => {
  const { calls, replay, file } = player();
  replay.store.watchingLecture = true;
  await replay.loadFile(file, "room");
  assert.deepEqual(calls, []);
  await replay.loadFile(file);
  assert.deepEqual(calls, ["read", ""]);
  assert.equal(replay.isPrivate, true);
  assert.equal(replay.locked, false);
  assert.equal(replay.sharedSecond, null);
  // 假 Store 故意不提供 replayState 和 doc，访问即应失败。
  await replay.applyRoomState();
  replay.publishRoomState(true, true);
  replay.store.watchingLecture = false;
  await replay.applyRoomState(true);
  replay.publishRoomState(true, true);
  await replay.loadFile(file, "room");
  assert.deepEqual(calls, ["read", "", "read", "upload", "shared"]);
  assert.equal(replay.isPrivate, false);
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
    store: { provider: { awareness }, lecturer: null }, following: null,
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
  assert.deepEqual(writes, [["map", "plan"], ["cursor", null]]);
});

test("房间内携带本机表的录像只允许私看，拒绝共享发生在读文件之前", async () => {
  const { replay, file, calls } = player();
  const table = new File(["{}"], "units.json");
  await assert.rejects(replay.loadFile(file, "room", table), /仅限本机/);
  assert.deepEqual(calls, []);
  replay.loadArrayBuffer = async (_, name, id, remote, signal, source) => {
    calls.push(name, id, remote, signal.aborted, source);
  };
  await replay.loadFile(file, "private", table);
  assert.deepEqual(calls, ["read", file.name, "", false, false, table]);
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
