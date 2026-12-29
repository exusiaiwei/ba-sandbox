import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { makePlan } from "../src/plan-document.ts";
import { RoomSession } from "../src/room-session.ts";
import { createScenario } from "../src/scenario.ts";
import { Store } from "../src/store.ts";

const site = { envId: "env", mapRevisions: { coast: "a", city: "b" } };
const mark = (id, at = 1, map = "coast") => ({ id, at, map, type: "mark", color: "own", pts: [[1, 2]] });
const put = m => ({ type: "put", mark: m });
const unit = id => ({ ...mark(id), type: "unit", unitId: 7 });
const drag = (id, x, dragId = "gesture") => ({ type: "update", id, dragId, patch: { pts: [[x, 2]] } });
const scenario = (store, map = "coast") => createScenario({
  id: store.sceneId, storage: store.sceneStorage, map, annotations: !!store.shared,
});

function fixture(t) {
  const store = new Store();
  store.site = site;
  t.after(() => {
    store.leaveRoom();
    store.doc.destroy();
  });
  return store;
}

// 只代替外部连接，沿用 Store 的换档、入房和共享复盘流程。
function session(documentId, permission = "write", replay) {
  const doc = new Y.Doc();
  return {
    doc, invitations: doc.getMap("invitations"), room: {}, status: "connected",
    provider: { synced: true, awareness: { clientID: 1, setLocalState() {} } },
    binding: { permission, documentId, replay },
    close() { doc.destroy(); },
  };
}

function blocked(storage) {
  assert.equal(storage.writable, false);
  assert.equal(storage.canUndo(), false);
  assert.equal(storage.canRedo(), false);
  const version = storage.revision;
  storage.commit({ type: "insert", marks: [mark("denied")] });
  assert.equal(storage.undo(), false);
  assert.equal(storage.redo(), false);
  assert.equal(storage.get("denied"), undefined);
  assert.equal(storage.revision, version);
}

test("同一组场景命令在内存与 Yjs 中保持相同结果、排序、版本和历史", t => {
  const store = fixture(t);
  const scene = scenario(store);
  const memory = createScenario({ id: store.sceneId, map: "coast" });
  for (const command of [
    put(mark("a", 3)), put(mark("b")), put(unit("c")), drag("c", 2),
    { type: "update", id: "c", patch: { yaw: 2 } },
    { type: "update", id: "c", patch: { label: "改名" } },
    { type: "update", id: "c", patch: { label: "改名" } },
    { type: "remove", ids: ["a", "missing", "b", "b"] },
    { type: "undo" }, { type: "redo" }, { type: "undo" },
    { type: "clear" }, { type: "clear" }, { type: "undo" },
    { type: "remove", id: "b" }, { type: "redo" },
  ]) {
    assert.equal(scene.execute(command), memory.execute(command));
    assert.deepEqual(scene.observe(), memory.observe());
  }
  assert.throws(() => scene.execute(put(mark("a"))), /重复/);
  assert.throws(() => scene.execute(put(mark("z", 1, "city"))), /地图/);
  assert.deepEqual(scene.observe(), memory.observe());
});

test("每个标记事务只重绘一次，回调已能看到远端修改、本地撤销与重做后的快照", t => {
  const store = fixture(t);
  const scene = scenario(store);
  const peer = new Y.Doc();
  t.after(() => peer.destroy());
  const frames = [];
  store.onChange(() => {
    const { revision, marks, canUndo, canRedo } = scene.observe();
    frames.push([revision, marks.map(m => m.id), canUndo, canRedo]);
  });
  const remote = peer.getMap("marks");
  peer.transact(() => {
    remote.set("peer", mark("peer"));
    remote.set("peer2", mark("peer2", 2));
  });
  Y.applyUpdate(store.doc, Y.encodeStateAsUpdate(peer));
  const snapshot = scene.observe();
  assert.equal(scene.execute({ type: "undo" }), false);
  store.replayState.set("time", 1);
  scene.execute(put(mark("mine", 3)));
  remote.delete("peer2");
  Y.applyUpdate(store.doc, Y.encodeStateAsUpdate(peer), "provider");
  scene.execute({ type: "undo" });
  scene.execute({ type: "redo" });
  assert.deepEqual(frames, [
    [1, ["peer", "peer2"], false, false],
    [2, ["peer", "peer2", "mine"], true, false],
    [3, ["peer", "mine"], true, false],
    [4, ["peer"], false, true],
    [5, ["peer", "mine"], true, false],
  ]);
  assert.equal(snapshot.marks.length, 2);
  assert.throws(() => { snapshot.marks[0].pts[0][0] = 3; }, TypeError);
});

test("队友覆盖同一标记后本地撤销只清理失效的历史，不覆盖队友的内容", t => {
  const store = fixture(t);
  const scene = scenario(store);
  scene.execute(put(mark("a")));
  const peer = new Y.Doc();
  t.after(() => peer.destroy());
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(store.doc));
  const other = { ...mark("a"), label: "队友" };
  peer.getMap("marks").set("a", other);
  Y.applyUpdate(store.doc, Y.encodeStateAsUpdate(peer));
  const before = scene.observe();
  assert.equal(before.canUndo, true);
  let frame;
  store.onChange(() => { frame = scene.observe(); });
  assert.equal(scene.execute({ type: "undo" }), false);
  assert.equal(frame.revision, before.revision);
  assert.equal(frame.canUndo, false);
  assert.deepEqual(frame.marks, [other]);
});

function sync(from, to) {
  Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), "provider");
}

for (const action of ["undo", "redo"]) {
  test(`队友删掉编队中间一辆车后，${action} 只移动其余车辆，双方文档一致`, t => {
    const a = fixture(t), b = fixture(t);
    const local = scenario(a), peer = scenario(b);
    const ids = ["a", "b", "c"];
    local.execute({ type: "putMany", marks: ids.map(id => unit(id)) });
    sync(a, b);
    const move = x => ({ type: "updateMany", dragId: "convoy",
      updates: ids.map(id => ({ id, patch: { pts: [[x, 2]] } })) });
    local.execute(move(5));
    local.execute(move(10));
    if (action === "redo") local.execute({ type: "undo" });
    sync(a, b);
    assert.ok(peer.execute({ type: "remove", id: "b" }));
    sync(b, a);
    const frames = [];
    a.onChange(() => frames.push(a.marks.has("b")));
    for (const type of [action, action === "undo" ? "redo" : "undo"]) {
      assert.ok(local.execute({ type }));
      sync(a, b);
      const x = type === "undo" ? 1 : 10;
      assert.deepEqual(local.observe().marks, ["a", "c"].map(id => ({ ...unit(id), pts: [[x, 2]] })));
      assert.deepEqual(peer.observe().marks, local.observe().marks);
    }
    assert.deepEqual(frames, [false, false]);
    // 删除者仍可主动撤销自己的删除。
    assert.ok(peer.execute({ type: "undo" }));
    sync(b, a);
    assert.equal(a.marks.get("b").pts[0][0], action === "undo" ? 10 : 1);
    assert.deepEqual(peer.observe().marks, local.observe().marks);
  });
}

test("队友删后同 ID 重放，本地新编辑可撤销，旧手势失效且不会误撤上一步", t => {
  const a = fixture(t), b = fixture(t);
  const local = scenario(a), peer = scenario(b);
  local.execute({ type: "putMany", marks: [unit("a"), unit("b")] });
  local.execute(drag("b", 5));
  sync(a, b);
  peer.execute({ type: "remove", id: "b" });
  sync(b, a);
  const replacement = { ...unit("b"), label: "队友" };
  peer.execute(put(replacement));
  sync(b, a);
  local.execute(drag("b", 10));
  assert.ok(local.execute({ type: "undo" }));
  assert.equal(local.execute({ type: "undo" }), false);
  assert.deepEqual(local.observe().marks, [unit("a"), replacement]);
  assert.ok(local.execute({ type: "undo" }));
  sync(a, b);
  assert.deepEqual(peer.observe().marks, [replacement]);
});

test("只合并同一单位的连续拖动，切换单位、普通编辑和冻结打断合并", t => {
  const store = fixture(t);
  const scene = scenario(store);
  for (const cmd of [put(unit("a")), put(unit("b")), drag("a", 2), drag("a", 3), drag("b", 4), drag("b", 5)]) {
    scene.execute(cmd);
  }
  assert.equal(store.undo.undoStack.length, 4);
  scene.execute({ type: "undo" });
  assert.deepEqual(store.marks.get("b"), unit("b"));
  assert.deepEqual(store.marks.get("a").pts, [[3, 2]]);
  scene.execute({ type: "undo" });
  assert.deepEqual(store.marks.get("a"), unit("a"));
  scene.execute(drag("a", 6));
  scene.execute({ type: "update", id: "a", patch: { label: "单独撤销" } });
  scene.execute(drag("a", 7));
  store.setSceneFrozen(true);
  blocked(store.sceneStorage);
  assert.equal(scene.execute(drag("a", 8)), false);
  assert.throws(() => store.mergePlan(makePlan(site, [mark("denied")])), /不能合并/);
  store.setSceneFrozen(false);
  scene.execute(drag("a", 9));
  assert.equal(store.undo.undoStack.length, 6);
  scene.execute({ type: "undo" });
  assert.deepEqual(store.marks.get("a").pts, [[7, 2]]);
});

test("手动导入按 ID 统计新增、覆盖和跳过，再次导入同一文件只保留一条", t => {
  const store = fixture(t);
  const valid = mark("a"), bad = { ...mark("b"), pts: undefined };
  const file = (...marks) => JSON.stringify({ ...makePlan(site, []), marks });
  const text = file(valid, bad);
  assert.deepEqual(store.importJSON(text), { added: 1, overwritten: 0, skipped: 1 });
  assert.deepEqual(store.importJSON(text), { added: 0, overwritten: 1, skipped: 1 });
  assert.deepEqual(store.forMap("coast"), [valid]);
  const changed = { ...valid, label: "修订" }, other = mark("b", 2, "city");
  assert.deepEqual(store.importJSON(file(changed, other, null)), { added: 1, overwritten: 1, skipped: 1 });
  assert.deepEqual(store.forMap("coast"), [changed]);
  assert.deepEqual(store.forMap("city"), [other]);
  const n = store.undo.undoStack.length;
  assert.deepEqual(store.importJSON(file(bad)), { added: 0, overwritten: 0, skipped: 1 });
  assert.equal(store.undo.undoStack.length, n);
  assert.deepEqual(store.forMap("city"), [other]);
  scenario(store).execute({ type: "undo" });
  assert.deepEqual(store.forMap("city"), []);
  assert.deepEqual(store.forMap("coast"), [valid]);
});

test("同一文档跨图共用历史，整份导入只撤销一步，单图清空不越界", t => {
  const store = fixture(t);
  const coast = scenario(store);
  const city = scenario(store, "city");
  const plan = makePlan(site, [mark("a"), mark("b", 2, "city")]);
  store.mergePlan(plan);
  plan.marks[0].label = "外部修改";
  assert.deepEqual(coast.observe().marks, [mark("a")]);
  assert.equal(store.undo.undoStack.length, 1);
  assert.equal(coast.execute({ type: "remove", id: "b" }), false);
  coast.execute({ type: "clear" });
  assert.deepEqual(city.observe().marks, [mark("b", 2, "city")]);
  city.execute({ type: "undo" });
  assert.deepEqual(coast.observe().marks, [mark("a")]);
  city.execute({ type: "undo" });
  assert.equal(store.marks.size, 0);
});

test("本机、房间、共享复盘隔离，后台继续同步，切回原文档恢复原存储与历史", async t => {
  const store = fixture(t);
  const initial = store.sceneStorage;
  const doc = new Y.Doc();
  await store.changeLocal(async () => ({ doc, plan: makePlan(site, [], "local-id"), close: () => doc.destroy() }));
  blocked(initial);
  const local = store.sceneStorage;
  assert.equal(store.sceneId, "local-id");
  scenario(store).execute(put(mark("mine")));
  const room = session("plan-id");
  room.doc.getMap("marks").set("keep", mark("keep"));
  t.mock.method(RoomSession, "connect", async () => room);
  await store.joinRoom("key", [{ ...mark("keep"), label: "不可覆盖" }, mark("carried", 2),
    mark("local-only", 3, "pack-" + "0".repeat(24))]);
  assert.ok(!store.marks.has("local-only"));
  assert.equal(store.sceneId, "plan-id");
  assert.deepEqual(store.forMap("coast"), [mark("keep"), mark("carried", 2)]);
  blocked(local);
  const plan = store.sceneStorage;
  const history = store.undo;
  let frames = 0;
  store.onChange(() => frames++);
  for (let i = 0; i < 2; i++) {
    const replay = session("review-" + i, "write", { replayId: "replay-" + i });
    store.enterShared(replay);
    const notes = store.sceneStorage;
    assert.equal(store.sceneId, "review-" + i);
    blocked(plan);
    const review = scenario(store);
    assert.throws(() => review.execute(put(unit("u"))), /批注/);
    review.execute(put(mark("note")));
    const before = frames;
    room.doc.transact(() => room.doc.getMap("marks").set("other", mark("other", 3 + i)), "remote");
    assert.equal(frames, before);
    assert.equal(plan.revision, i + 2);
    assert.deepEqual(review.observe().marks, [mark("note")]);
    store.leaveShared();
    assert.equal(store.sceneStorage, plan);
    assert.equal(store.undo, history);
    assert.equal(store.sceneId, "plan-id");
    assert.equal(plan.get("other").at, 3 + i);
    assert.equal(replay.doc.isDestroyed, true);
    blocked(notes);
  }
  const before = frames;
  assert.equal(plan.undo(), true);
  assert.equal(frames, before + 1);
  assert.deepEqual(store.forMap("coast"), [mark("keep"), mark("other", 4)]);
  store.leaveRoom();
  blocked(plan);
  assert.equal(store.sceneStorage, local);
  assert.equal(store.sceneId, "local-id");
  assert.deepEqual(store.forMap("coast"), [mark("mine")]);
  assert.equal(local.undo(), true);
});

test("只读、过期状态阻止旧场景写入和撤销，原房间断网仍支持离线编辑", async t => {
  const store = fixture(t);
  const room = session("writer");
  const reader = session("reader", "read");
  t.mock.method(RoomSession, "connect", async () => room);
  await store.joinRoom("key");
  const scene = scenario(store);
  room.status = "disconnected";
  room.onState();
  assert.equal(scene.execute(put(mark("offline"))), true);
  room.status = "obsolete";
  room.onState();
  assert.equal(scene.execute({ type: "clear" }), false);
  blocked(store.sceneStorage);
  assert.deepEqual(scene.observe().marks, [mark("offline")]);
  RoomSession.connect.mock.mockImplementation(async () => reader);
  await store.joinRoom("another", [mark("denied")]);
  blocked(store.sceneStorage);
  assert.equal(scenario(store).execute(put(mark("denied"))), false);
  assert.equal(store.marks.size, 0);
  assert.equal(scene.execute({ type: "undo" }), false);
});

test("独立更新、显式手势、同值更新和撤销分支在两个后端一致", t => {
  const store = fixture(t);
  const local = createScenario({ id: store.sceneId, map: "coast" });
  const doc = scenario(store);
  const plain = x => ({ type: "update", id: "a", patch: { pts: [[x, 2]] } });
  function both(command, x, changed = true) {
    for (const scene of [doc, local]) {
      assert.equal(scene.execute(command), changed);
      assert.equal(scene.observe().marks[0].pts[0][0], x);
    }
    assert.deepEqual(doc.observe(), local.observe());
  }
  both(put(unit("a")), 1);
  both(plain(10), 10);
  both(plain(20), 20);
  both({ type: "undo" }, 10);
  both(plain(10), 10, false);
  both({ type: "redo" }, 20);
  both(drag("a", 30, "first"), 30);
  both(drag("a", 31, "first"), 31);
  both(drag("a", 32, "second"), 32);
  both({ type: "undo" }, 31);
  both({ type: "undo" }, 20);
  both({ type: "redo" }, 31);
  both(drag("a", 33, "first"), 33);
  // 即使没有可重做的内容，历史命令也会结束上一个拖动手势。
  both({ type: "redo" }, 33, false);
  both(drag("a", 34, "first"), 34);
  both({ type: "undo" }, 33);
  both({ type: "undo" }, 31);
});

test("同一毫秒的标绘在删除重加和撤销后仍按相同顺序观察", t => {
  const store = fixture(t);
  const scene = scenario(store);
  const memory = createScenario({ id: store.sceneId, map: "coast" });
  for (const command of [put(mark("b")), put(mark("a")), { type: "remove", id: "b" },
    put(mark("b")), { type: "undo" }, { type: "undo" }, { type: "redo" }, { type: "redo" }]) {
    assert.equal(scene.execute(command), memory.execute(command));
    assert.deepEqual(scene.observe(), memory.observe());
  }
  assert.deepEqual(scene.observe().marks.map(m => m.id), ["b", "a"]);
});

test("整组新增、平移、转向、删除各占一步，两种后端保持顺序、通知和历史一致", t => {
  const store = fixture(t);
  const scene = scenario(store);
  const memory = createScenario({ id: store.sceneId, map: "coast" });
  let frames = 0;
  store.onChange(() => frames++);
  function both(command, ids, changed = true) {
    const before = frames;
    for (const s of [scene, memory]) assert.equal(s.execute(command), changed);
    assert.deepEqual(scene.observe(), memory.observe());
    assert.equal(frames - before, Number(changed));
    assert.deepEqual(scene.observe().marks.map(m => m.id), ids.split(""));
  }
  both(put(mark("x", 2)), "x");
  both({ type: "putMany", marks: [{ ...unit("c"), at: 3 }, unit("a"), unit("b")] }, "abxc");
  both({ type: "undo" }, "x");
  both({ type: "redo" }, "abxc");
  const move = (a, b) => ({ type: "updateMany", dragId: "drag",
    updates: [drag("a", a), drag("b", b)].map(({ id, patch }) => ({ id, patch })) });
  // 同一手势中两个单位依次吸附，不能因此把历史拆成两步。
  both(move(2, 1), "abxc");
  both(move(2, 1), "abxc", false);
  both(move(2, 4), "abxc");
  both(move(3, 5), "abxc");
  both({ type: "undo" }, "abxc");
  assert.deepEqual(scene.observe().marks.slice(0, 2).map(m => m.pts[0][0]), [1, 1]);
  both({ type: "redo" }, "abxc");
  assert.deepEqual(scene.observe().marks.slice(0, 2).map(m => m.pts[0][0]), [3, 5]);
  both({ type: "updateMany", updates: ["a", "b"].map(id => ({ id, patch: { yaw: 2 } })) }, "abxc");
  both({ type: "remove", ids: ["a", "b"] }, "xc");
  both({ type: "undo" }, "abxc");
  assert.equal(scene.observe().marks[0].yaw, 2);
  both({ type: "undo" }, "abxc");
  assert.equal(scene.observe().marks[0].yaw, undefined);
});

test("编组校验拒绝部分成功，禁止越图、重复目标、拖动改属性和只读写入", t => {
  const store = fixture(t);
  for (const scene of [scenario(store), createScenario({ id: "local", map: "coast" })]) {
    const a = { id: "a", patch: { pts: [[5, 6]] } };
    scene.execute({ type: "putMany", marks: [unit("a"), unit("b")] });
    const before = scene.observe();
    assert.throws(() => scene.execute({ type: "putMany", marks: [unit("c"), { ...unit("d"), map: "city" }] }), /地图/);
    assert.throws(() => scene.execute({ type: "putMany", marks: [unit("c"), unit("c")] }), /重复/);
    assert.throws(() => scene.execute({ type: "updateMany", updates: [a, a] }), /重复/);
    assert.throws(() => scene.execute({ type: "updateMany", dragId: "grip", updates: [a, { id: "b", patch: { yaw: 1 } }] }), /拖动/);
    assert.equal(scene.execute({ type: "updateMany", updates: [a, { ...a, id: "gone" }] }), false);
    assert.equal(scene.observe(), before);
  }
  store.setSceneFrozen(true);
  assert.equal(scenario(store).execute({ type: "putMany", marks: [unit("c")] }), false);
  assert.equal(scenario(store).execute({ type: "updateMany", updates: [{ id: "b", patch: { yaw: 1 } }] }), false);
});
