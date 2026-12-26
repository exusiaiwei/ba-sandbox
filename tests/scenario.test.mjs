import assert from "node:assert/strict";
import { test } from "node:test";
import { createScenario } from "../src/scenario.ts";

const map = "black-coast";
const unit = () => ({
  id: "squad", map, type: "unit", pts: [[12, 14]], at: 1,
  color: "own", unitId: 57, mods: { 814: 3346 },
});
const smoke = () => ({
  id: "smoke", map, type: "smoke", pts: [[25, 30], [40, 35]], at: 2,
  color: "neutral", r: 12,
});

test("输入标记和只读快照的坐标、挂载不影响场景内部状态", () => {
  const squad = unit();
  const scene = createScenario({ id: "plan", map, marks: [squad] });
  const first = scene.observe();
  squad.mods[814] = 0;
  assert.throws(() => { first.marks[0].pts[0][0] = 0; }, TypeError);
  assert.throws(() => { first.marks[0].mods[814] = 0; }, TypeError);
  assert.throws(() => first.marks.pop(), TypeError);
  const mark = smoke();
  assert.ok(scene.execute({ type: "put", mark }));
  mark.pts[1][1] = 0;
  assert.deepEqual(first, { id: "plan", map, revision: 0, marks: [unit()], canUndo: false, canRedo: false });
  assert.deepEqual(scene.observe().marks, [unit(), smoke()]);
});

test("副本保留当前部署，独立放烟和撤销，不继承原方案的历史", () => {
  const plan = createScenario({ id: "plan", map });
  plan.execute({ type: "put", mark: unit() });
  const trial = plan.fork("trial");
  assert.equal(trial.execute({ type: "undo" }), false);
  assert.equal(trial.observe().revision, 0);
  assert.equal(trial.observe().id, "trial");
  trial.execute({ type: "put", mark: smoke() });
  assert.deepEqual(plan.observe().marks, [unit()]);
  assert.ok(plan.execute({ type: "undo" }));
  assert.deepEqual(plan.observe().marks, []);
  assert.deepEqual(trial.observe().marks, [unit(), smoke()]);
  trial.execute({ type: "undo" });
  assert.deepEqual(trial.observe().marks, [unit()]);
  plan.execute({ type: "redo" });
  assert.deepEqual(plan.observe().marks, [unit()]);
  assert.equal(plan.observe().revision, 3);
  assert.equal(trial.observe().revision, 2);
});

test("标记按存储时间排序，撤销删除恢复原层次，新编辑清除重做历史", () => {
  const a = unit(), b = { ...smoke(), at: a.at }, c = { ...smoke(), id: "later" };
  const scene = createScenario({ id: "plan", map, marks: [c, a] });
  scene.execute({ type: "put", mark: b });
  scene.execute({ type: "remove", id: a.id });
  assert.deepEqual(scene.observe().marks, [b, c]);
  scene.execute({ type: "undo" });
  assert.deepEqual(scene.observe().marks, [a, b, c]);
  assert.ok(scene.observe().canRedo);
  assert.ok(scene.execute({ type: "redo" }));
  assert.deepEqual(scene.observe().marks, [b, c]);
  scene.execute({ type: "undo" });
  scene.execute({ type: "remove", id: b.id });
  assert.equal(scene.execute({ type: "redo" }), false);
  assert.deepEqual(scene.observe().marks, [a, c]);
});

test("跨图和重复标记被拒绝，失败和无效操作不改变版本或丢失重做记录", () => {
  const draft = { id: "plan", map, marks: [unit()] };
  assert.throws(() => createScenario({ ...draft, marks: [unit(), unit()] }));
  assert.throws(() => createScenario({ ...draft, map: "other" }));
  const scene = createScenario(draft);
  scene.execute({ type: "put", mark: smoke() });
  scene.execute({ type: "undo" });
  const before = scene.observe();
  assert.throws(() => scene.fork("plan"));
  assert.throws(() => scene.fork(""));
  assert.throws(() => scene.execute({ type: "unknown", id: "squad" }));
  assert.throws(() => scene.execute({ type: "put", mark: unit() }));
  assert.throws(() => scene.execute({ type: "put", mark: { ...smoke(), map: "other" } }));
  assert.equal(scene.execute({ type: "remove", id: "missing" }), false);
  assert.deepEqual(scene.observe(), before);
  assert.ok(scene.execute({ type: "redo" }));
  assert.deepEqual(scene.observe().marks, [unit(), smoke()]);
});
