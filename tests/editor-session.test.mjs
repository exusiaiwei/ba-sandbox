import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { EditorSession } from "../src/editor-session.ts";
import { Store } from "../src/store.ts";

const map = "coast";
const mark = (type = "mark") => ({ map, type, color: "own", pts: [[12, 14]] });

// 沿用 Store 的实际写入方法、文档和 UndoManager，只跳过 IndexedDB 与网络初始化。
function fixture(t) {
  const plan = Object.create(Store.prototype);
  plan.listeners = [];
  plan.docListeners = [];
  function open() {
    const doc = plan.doc = new Y.Doc();
    t.after(() => doc.destroy());
    plan.marks = doc.getMap("marks");
    plan.undo = new Y.UndoManager(plan.marks, { captureTimeout: 300 });
    const changed = () => plan.listeners.forEach(fn => fn());
    plan.marks.observe(changed);
    for (const fn of plan.docListeners) fn();
    changed();
  }
  open();
  return { plan, editor: new EditorSession(plan), open };
}

test("规划拖动仍走原文档，回放画笔、改字、橡皮和清空不改原文档或撤销栈", t => {
  const { plan, editor } = fixture(t);
  const u = editor.add({ ...mark("unit"), unitId: 7 });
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

test("复盘时房间变更不重绘批注，退出后读取最新文档及其撤销栈", t => {
  const { plan, editor, open } = fixture(t);
  const original = editor.add(mark());
  let redraws = 0;
  editor.onChange(() => redraws++);
  editor.enterReplay(map);
  const smoke = editor.add(mark("smoke"));
  plan.doc.transact(() => plan.marks.delete(original.id), "remote");
  assert.equal(redraws, 2);
  open();
  const updated = plan.add(mark("arrow"));
  assert.equal(redraws, 2);
  assert.deepEqual(editor.forMap(map), [smoke]);
  assert.equal(editor.get(updated.id), undefined);
  editor.leaveReplay();
  assert.equal(redraws, 3);
  assert.deepEqual(editor.forMap(map), [updated]);
  editor.undo.undo();
  assert.equal(plan.marks.size, 0);
});

test("切图、换房和切换回放令旧输入失效，每次打开同一回放也从空白批注开始", t => {
  const { editor, open } = fixture(t);
  let interrupted = 0;
  editor.onTargetChange(() => interrupted++);
  const start = editor.capture();
  editor.add(mark());
  assert.equal(start(), true);
  editor.invalidate();
  assert.equal(start(), false);
  const beforeRoom = editor.capture();
  open();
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
