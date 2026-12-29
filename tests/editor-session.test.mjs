import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { readFileSync } from "node:fs";
import { createUnitCatalog } from "../src/units.ts";
import { createPlanningSession } from "../src/planning-session.ts";
import { EditorSession } from "../src/editor-session.ts";
import { Store } from "../src/store.ts";

const map = "coast";
const mark = (type = "mark") => ({ map, type, color: "own", pts: [[12, 14]] });

const catalog = createUnitCatalog(JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))));
const env = { envId: "current", catalog, capabilities: { planning: true }, mapRevisions: { coast: "v1", other: "v2" } };
function terrain(slug = map) {
  const shape = { w: 600, h: 60, px: 1 }, n = shape.w * shape.h;
  return { info: { size: [shape.w, shape.h], slug, height: shape, landcover: shape },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n) };
}

// 真实 Store 与 EditorSession。只替代本地持久化和地图加载。
function fixture(t, replayCatalog) {
  const plan = new Store();
  t.after(() => plan.doc.destroy());
  const editor = new EditorSession(plan, replayCatalog);
  const grid = terrain();
  editor.bindMap(grid, env);
  async function open() {
    const doc = new Y.Doc();
    await plan.changeLocal(async () => ({ doc, plan: { documentId: doc.guid }, close: () => doc.destroy() }));
  }
  return { plan, editor, open, grid };
}

test("规划拖动仍走原文档，回放画笔、改字、橡皮和清空不改原文档或撤销栈", t => {
  const { plan, editor } = fixture(t);
  const u = editor.add({ ...mark("unit"), unitId: 57 });
  editor.update(u.id, { pts: [[24, 28]] });
  assert.equal(plan.undo.undoStack.length, 2);
  editor.undo.undo();
  assert.deepEqual(editor.get(u.id), u);
  const before = Y.encodeStateAsUpdate(plan.doc);
  editor.enterReplay(map);
  assert.deepEqual(editor.forMap(map), []);
  assert.equal(editor.get(u.id), undefined);
  assert.equal(editor.undo.canUndo(), false);
  assert.equal(editor.undo.canRedo(), false);
  editor.update(u.id, { label: "不应写入" });
  editor.remove([u.id]);
  const a = editor.add({ ...mark("pen"), pts: [[0, 0], [1, 2]] });
  const b = editor.add(mark());
  editor.update(b.id, { label: "第二波" });
  assert.equal(editor.get(b.id).label, "第二波");
  editor.undo.undo();
  assert.equal(editor.get(b.id).label, undefined);
  editor.undo.redo();
  editor.remove([a.id]);
  assert.deepEqual(editor.forMap(map), [{ ...b, label: "第二波" }]);
  editor.undo.undo();
  const all = editor.forMap(map);
  assert.deepEqual(all.map(m => m.id), [a.id, b.id]);
  editor.clearMap("other");
  assert.deepEqual(editor.forMap(map), all);
  editor.clearMap(map);
  assert.deepEqual(editor.forMap(map), []);
  editor.undo.undo();
  assert.deepEqual(editor.forMap(map), all);
  editor.undo.redo();
  assert.deepEqual(editor.forMap(map), []);
  editor.leaveReplay();
  assert.deepEqual(Y.encodeStateAsUpdate(plan.doc), before);
  assert.equal(plan.undo.undoStack.length, 1);
  assert.equal(plan.undo.redoStack.length, 1);
  assert.deepEqual(editor.forMap(map), [u]);
  editor.undo.redo();
  assert.deepEqual(editor.get(u.id).pts, [[24, 28]]);
});

test("复盘时房间变更不重绘批注，退出后读取最新文档及其撤销栈", async t => {
  const { plan, editor, open } = fixture(t);
  const original = editor.add(mark());
  let redraws = 0;
  editor.onChange(() => redraws++);
  editor.enterReplay(map);
  const smoke = editor.add(mark("smoke"));
  plan.doc.transact(() => plan.marks.delete(original.id), "remote");
  assert.equal(redraws, 2);
  await open();
  const updated = { ...mark("arrow"), id: "remote", at: 1 };
  plan.doc.transact(() => plan.marks.set(updated.id, updated), "remote");
  assert.equal(redraws, 2);
  assert.deepEqual(editor.forMap(map), [smoke]);
  assert.equal(editor.get(updated.id), undefined);
  editor.leaveReplay();
  assert.equal(redraws, 3);
  assert.deepEqual(editor.forMap(map), [updated]);
  assert.equal(editor.undo.canUndo(), false);
  editor.add(mark("pen"));
  editor.undo.undo();
  assert.equal(plan.marks.size, 1);
  assert.deepEqual(plan.marks.get(updated.id), updated);
});

test("切图、换房和切换回放令旧输入失效，每次打开同一回放也从空白批注开始", async t => {
  const { editor, open } = fixture(t);
  let interrupted = 0;
  editor.onTargetChange(() => interrupted++);
  const start = editor.capture();
  editor.add(mark());
  assert.equal(start(), true);
  editor.invalidate();
  assert.equal(start(), false);
  const beforeRoom = editor.capture();
  await open();
  assert.equal(beforeRoom(), false);
  const beforeReplay = editor.capture();
  editor.enterReplay(map, "same-replay");
  const inReplay = editor.capture();
  editor.add(mark("rubble"));
  editor.enterReplay(map, "same-replay");
  assert.equal(inReplay(), false);
  assert.deepEqual(editor.forMap(map), []);
  assert.equal(editor.undo.canUndo(), false);
  const pending = editor.capture();
  editor.leaveReplay();
  assert.equal(pending(), false);
  assert.equal(beforeReplay(), false);
  assert.equal(interrupted, 5);
});

test("批注不能跨图、写入单位或路线，批量擦除作为一步撤销且保持原层次", t => {
  const { editor } = fixture(t);
  editor.enterReplay(map);
  assert.throws(() => editor.add({ ...mark(), map: "other" }));
  assert.throws(() => editor.add(mark("unit")));
  assert.throws(() => editor.add({ ...mark("arrow"), route: {} }));
  assert.equal(editor.undo.canUndo(), false);
  const all = ["pen", "arrow", "ring", "area"].map(type => editor.add(mark(type)));
  assert.deepEqual(editor.forMap("other"), []);
  editor.remove([all[2].id, all[0].id, all[2].id]);
  assert.deepEqual(editor.forMap(map), [all[1], all[3]]);
  editor.undo.undo();
  assert.deepEqual(editor.forMap(map), all);
  assert.throws(() => editor.update(all[0].id, { type: "unit" }));
  editor.update(all[0].id, { label: undefined });
  assert.equal(editor.undo.canRedo(), true);
});

test("真实绘图工具切换目标后丢弃拖动、橡皮和迟到的新增或改字结果", async t => {
  const { createServer } = await import("vite");
  const vite = await createServer({
    configFile: false, server: { middlewareMode: true, watch: null, ws: false, hmr: false },
    optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: "{}" },
  });
  const noop = () => {};
  globalThis.document = { baseURI: "http://localhost/", getElementById: () => null };
  globalThis.addEventListener = noop;
  t.after(async () => {
    delete globalThis.document;
    delete globalThis.addEventListener;
    await vite.close();
  });
  const { Tools } = await vite.ssrLoadModule("/src/tools.ts");
  const { editor } = fixture(t);
  const original = editor.add(mark());
  const canvas = Object.assign(new EventTarget(), {
    dataset: {}, setPointerCapture: noop, getBoundingClientRect: () => ({ left: 0, top: 0 }),
  });
  const view = { canvas, pick: (x, y) => [x, y], metersPerPixel: () => 1, setLeftPan: noop };
  const overlay = { setDraft: noop, setPreview: noop, setMeasure: noop };
  let input, placed = 0;
  const tools = new Tools(view, overlay, editor, {
    map: () => map, author: () => "local", hover: noop,
    askLabel: () => (input = Promise.withResolvers()).promise, afterPlace: () => placed++,
  });
  const send = (type, x = 12) => canvas.dispatchEvent(Object.assign(new Event(type), {
    button: 0, clientX: x, clientY: 14,
  }));
  tools.setTool("pen");
  send("pointerdown");
  send("pointermove", 40);
  editor.enterReplay(map);
  send("pointerup", 40);
  assert.deepEqual(editor.forMap(map), []);
  send("pointerdown");
  send("pointermove", 40);
  send("pointerup", 40);
  assert.equal(editor.forMap(map)[0].type, "pen");
  tools.setTool("eraser");
  send("pointerdown");
  assert.deepEqual(editor.forMap(map), []);
  editor.leaveReplay();
  send("pointermove");
  send("pointerup");
  assert.deepEqual(editor.forMap(map), [original]);

  tools.setTool("pan");
  send("dblclick");
  editor.enterReplay(map);
  editor.leaveReplay();
  input.resolve("旧目标");
  await input.promise;
  assert.equal(editor.get(original.id).label, undefined);

  editor.enterReplay(map);
  tools.setTool("mark");
  send("pointerdown");
  input.resolve("本地");
  await input.promise;
  assert.equal(editor.forMap(map)[0].label, "本地");
  send("pointerdown", 50);
  editor.leaveReplay();
  input.resolve("迟到");
  await input.promise;
  assert.equal(placed, 1);
  assert.deepEqual(editor.forMap(map), [original]);
});

test("同一串部署、改装、放烟和撤销经编辑器与内存入口得到相同战术结果", t => {
  const { editor, grid, plan } = fixture(t);
  const local = createPlanningSession({ id: "local", environment: env, map: grid, mapRevision: "v1" });
  const browser = editor.planning;
  const query = { type: "visibility", from: "vehicle", to: "team" };
  const put = (id, x, unitId) => ({ type: "put", mark: {
    ...mark("unit"), unitId, pts: [[x, 14]], id, at: x,
  } });
  for (const command of [put("vehicle", 10, 235), put("team", 290, 57),
    { type: "update", id: "team", patch: { mods: { 814: 3346 }, yaw: 2, color: "enemy" } },
    { type: "put", mark: { ...mark("smoke"), id: "puff", at: 3, pts: [[150, 14]] } },
    { type: "undo" }, { type: "redo" }, { type: "remove", ids: ["puff", "puff"] }]) {
    assert.equal(browser.execute(command), local.execute(command));
    assert.deepEqual(browser.observe().marks, local.observe().marks);
    assert.deepEqual(editor.forMap(map), local.observe().marks);
    if (!editor.get("team")) continue;
    assert.deepEqual(browser.query(query), local.query(query));
    assert.deepEqual(browser.query({ type: "unit", id: "team" }), local.query({ type: "unit", id: "team" }));
  }
  const trial = browser.fork("trial");
  const saved = Y.encodeStateAsUpdate(plan.doc);
  assert.equal(trial.execute({ type: "undo" }), false);
  trial.execute({ type: "clear" });
  assert.equal(trial.observe().marks.length, 0);
  assert.deepEqual(Y.encodeStateAsUpdate(plan.doc), saved);
  assert.equal(browser.query(query).detected, true);
  assert.throws(() => { editor.get("team").pts[0][0] = 50; });
  for (const patch of [{ unitId: 99 }, { id: "other" }, { pts: [[-1, 0]] }, { mods: { 814: -1 } }]) {
    assert.throws(() => editor.update("team", patch));
    assert.throws(() => local.execute({ type: "update", id: "team", patch }));
  }
  assert.deepEqual(Y.encodeStateAsUpdate(plan.doc), saved);
});

test("过期的规划句柄不能跨图、跨文档或通过私看修改原方案", async t => {
  const { editor, grid, plan, open } = fixture(t);
  const original = editor.add(mark());
  const a = editor.planning;
  const trial = a.fork("independent");
  editor.bindMap(terrain("other"), env);
  assert.equal(editor.get(original.id), undefined);
  assert.throws(() => a.execute({ type: "clear" }));
  assert.equal(editor.update(original.id, { label: "cross-map" }), false);
  assert.equal(editor.remove([original.id]), false);
  assert.throws(() => editor.planning.execute({ type: "put", mark: { ...original, map: "other" } }));
  editor.bindMap(grid, env);
  const b = editor.planning;
  editor.enterReplay(map);
  assert.equal(plan.sceneStorage.writable, false);
  assert.throws(() => b.execute({ type: "undo" }));
  assert.throws(() => editor.planning);
  editor.leaveReplay();
  assert.equal(plan.sceneStorage.writable, true);
  assert.throws(() => b.observe());
  assert.deepEqual(editor.get(original.id), original);
  const c = editor.planning;
  await open();
  assert.throws(() => c.execute({ type: "clear" }));
  assert.equal(editor.forMap(map).length, 0);
  assert.deepEqual(trial.observe().marks, [original]);
});

test("两种规划入口都在提交前拒绝无法重开的路线、烟幕及未解析的关系", t => {
  const { editor, grid } = fixture(t);
  const node = createPlanningSession({ id: "node", environment: env, map: grid, mapRevision: "v1" });
  for (const scene of [editor.planning, node]) {
    const before = scene.observe();
    for (const [data, reason] of [
      [{ ...mark("arrow"), pts: [[1, 1], [2, 2]], route: { speed: [0, 0], legs: [{ roadFraction: 1 }] } }, /路线/],
      [{ ...mark("smoke"), r: 0 }, /烟幕半径/],
      [{ ...mark("unit"), unitId: 57, transportId: "a" }, /运输/],
      [{ ...mark(), capId: "A" }, /占点/],
    ]) {
      assert.throws(() => scene.execute({ type: "put", mark: { ...data, id: "m", at: 1 } }), reason);
      assert.equal(scene.observe(), before);
    }
  }
});

test("旧档图外标记能改名、复制和移回图内，但新坐标仍受边界约束", t => {
  const { editor, plan } = fixture(t);
  const old = { ...mark("unit"), unitId: 57, pts: [[-1, 4]], at: 1, id: "legacy" };
  plan.marks.set(old.id, old);
  const copy = editor.planning.fork("copy");
  for (const scene of [editor.planning, copy]) {
    assert.ok(scene.execute({ type: "update", id: old.id, patch: { label: "旧位置" } }));
    assert.throws(() => scene.execute({ type: "update", id: old.id, patch: { pts: [[-2, 4]] } }), /地图范围/);
    assert.ok(scene.execute({ type: "update", id: old.id, patch: { pts: [[1, 4]] } }));
    assert.ok(scene.execute({ type: "remove", id: old.id }));
  }
});

test("本机复盘可选择开启手摆单位，时间轴外的批注和规划各有独立的撤销栈", t => {
  const { plan, editor } = fixture(t, () => catalog);
  const piece = { ...mark("unit"), unitId: 57 };
  const planned = editor.add(piece);
  const before = Y.encodeStateAsUpdate(plan.doc);
  editor.enterReplay(map);
  assert.ok(editor.unitToolsEnabled);
  assert.throws(() => editor.planning, /规划地图/);
  const note = editor.add(piece);
  assert.ok(editor.update(note.id, { pts: [[77, 21]], color: "enemy" }));
  assert.deepEqual(editor.get(note.id).pts, [[77, 21]]);
  editor.undo.undo();
  assert.deepEqual(editor.get(note.id), note);
  editor.undo.redo();
  assert.equal(editor.get(note.id).color, "enemy");
  assert.throws(() => editor.add({ ...piece, unitId: -7 }), /没有单位/);
  assert.throws(() => editor.update(note.id, { pts: [[-1, 21]] }), /超出地图/);
  assert.throws(() => editor.add({ ...mark("arrow"), route: {} }), /路线/);
  assert.throws(() => editor.add(mark("rubble")), /地形/);
  assert.deepEqual(Y.encodeStateAsUpdate(plan.doc), before);
  editor.leaveReplay();
  assert.deepEqual(editor.forMap(map), [planned]);
  assert.equal(plan.undo.undoStack.length, 1);
  editor.enterReplay(map);
  assert.deepEqual(editor.forMap(map), []);
  assert.equal(editor.undo.canUndo(), false);
});

test("共享手摆固定站点目录，错图、错版、失效、只读均不可写；离开恢复规划", t => {
  const { plan, editor, grid } = fixture(t, () => ({ unitDef: () => undefined }));
  const site = { ...env, replayEnvId: "review" };
  editor.bindMap(grid, site);
  const piece = { ...mark("unit"), unitId: 57, mods: { 814: 3346 } };
  const old = editor.add(piece);
  const original = Y.encodeStateAsUpdate(plan.doc);
  editor.enterReplay(map);
  assert.throws(() => editor.add(piece), /没有单位/);
  editor.leaveReplay();

  function open(documentId, permission = "write", patch = {}) {
    const doc = new Y.Doc();
    const replay = { replayId: documentId, mapSlug: map, mapRevision: "v1", envId: "review", ...patch };
    plan.enterShared({
      doc, binding: { permission, documentId, replay }, status: "connected",
      provider: { synced: true }, close: () => doc.destroy(),
    });
  }
  open("shared");
  assert.ok(editor.unitToolsEnabled && editor.writable);
  const entry = editor.add(piece);
  assert.equal(plan.forMap(map).length, 1);
  assert.deepEqual(editor.get(entry.id), entry);
  assert.throws(() => editor.add({ ...piece, unitId: -7 }), /没有单位/);
  assert.throws(() => editor.update(entry.id, { mods: { 814: -1 } }), /无效改装/);
  assert.throws(() => editor.update(entry.id, { pts: [[601, 2]] }), /超出地图/);
  assert.throws(() => editor.add({ ...piece, map: "other" }), /地图不一致/);
  assert.throws(() => editor.add(mark("rubble")), /地形/);
  assert.throws(() => editor.add({ ...mark("arrow"), route: {} }), /路线/);
  assert.equal(plan.undo.undoStack.length, 1);
  const before = Y.encodeStateAsUpdate(plan.doc);
  const current = editor.capture();
  editor.bindMap(terrain("other"), site);
  assert.ok(!current() && !editor.writable && !editor.unitToolsEnabled);
  assert.deepEqual(editor.forMap(map), []);
  assert.throws(() => editor.add(piece), /无法新增/);
  editor.bindMap(grid, site);
  assert.deepEqual(editor.get(entry.id), entry);
  assert.deepEqual(Y.encodeStateAsUpdate(plan.doc), before);
  const previous = plan.sceneStorage;
  open("different-revision", "write", { mapRevision: "old" });
  assert.equal(previous.writable, false);
  assert.equal(previous.undo(), false);
  assert.equal(editor.writable, false);
  assert.throws(() => editor.add(piece), /无法新增/);
  open("different-environment", "write", { envId: "old" });
  assert.equal(editor.writable, false);
  assert.throws(() => editor.add(piece), /无法新增/);
  open("read-only", "read");
  Y.applyUpdate(plan.doc, before);
  assert.deepEqual(editor.forMap(map), [entry]);
  assert.equal(editor.writable, false);
  assert.equal(editor.unitToolsEnabled, false);
  assert.throws(() => editor.add(piece), /无法新增/);
  assert.equal(editor.update(entry.id, { pts: [[34, 20]] }), false);
  assert.equal(editor.undo.undo(), false);
  plan.leaveShared();
  assert.deepEqual(editor.forMap(map), [old]);
  assert.deepEqual(Y.encodeStateAsUpdate(plan.doc), original);
  assert.equal(plan.undo.undoStack.length, 1);
});
