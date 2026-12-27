import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appearanceController, getAppearance, miniature, resolveAppearance } from "../src/appearance.ts";
import { createTreeArt } from "../src/scene-art/vegetation.ts";

const [board, shell, vegetation, effects] = ["board", "shell", "vegetation", "effects"].map(id =>
  JSON.parse(readFileSync(new URL("../experiments/appearance/" + id + ".json", import.meta.url))));
const pack = { id: "local", schema: 1, revision: "r1" };

test("外观只覆盖所选部位，顺序无关，缺省继承且冻结", () => {
  const local = resolveAppearance([board]);
  assert.equal(local.board.renderer, "side");
  assert.equal(local.shell, miniature.shell);
  assert.equal(local.effects, miniature.effects);
  assert.equal(miniature.effects.destruction, "burst");
  assert.equal(resolveAppearance([effects]).effects.destruction, "classic");
  assert.deepEqual(resolveAppearance([effects, board, shell, vegetation]), resolveAppearance([vegetation, shell, board, effects]));
  assert.equal(local.vegetation, miniature.vegetation);
  assert.deepEqual(resolveAppearance([shell, vegetation, board]), resolveAppearance([vegetation, board, shell]));
  assert.throws(() => local.board.gap = 20);
  assert.deepEqual(resolveAppearance([{ ...pack, board: { gap: 5 } }]).board, { ...miniature.board, gap: 5 });
});

test("拒绝跨域字段、未知实现、脚本样式、无效数字、歧义组合和不兼容版本", () => {
  for (const bad of [null, [], {}, { ...board, schema: 2 }, { ...shell, extends: "chain" },
    { ...shell, rules: {} }, { ...pack, board: { renderer: "missing" } }, { ...pack, board: { finish: "missing" } },
    { ...pack, board: { fieldPalette: "missing" } }, { ...pack, board: { fieldPalette: ["atlas"] } },
    { ...pack, board: { maxWidth: Infinity } }, { ...pack, board: { maxWidth: 48 } },
    { ...pack, shell: { accent: "url(x)" } }, { ...pack, vegetation: { roughness: null } },
    { ...effects, effects: { fragments: 13 } }, { ...effects, effects: { fragments: 1.5 } },
    { ...effects, effects: { scale: -1 } }, { ...effects, effects: { destruction: "unregistered" } },
    { ...effects, effects: { duration: 10000 } }, { ...vegetation, vegetation: { height: 22 } }, { ...board, board: JSON.parse('{"__proto__":{}}') },
  ]) assert.throws(() => resolveAppearance([bad]));
  assert.throws(() => resolveAppearance([board, board]));
  assert.equal(getAppearance(), miniature);
});

test("慢请求不能覆盖新外观，按住和取消手势后也只有最新请求能提交", async () => {
  const changes = [];
  const c = appearanceController(next => changes.push(next));
  let finish;
  const slow = c.switchTo(() => new Promise(resolve => finish = resolve));
  assert.equal(await c.switchTo(async () => [shell]), true);
  finish([board]);
  assert.equal(await slow, false);
  c.hold(7);
  c.hold(8);
  const old = c.switchTo(async () => [board]);
  await Promise.resolve();
  const next = c.switchTo(async () => [vegetation]);
  assert.equal(await old, false);
  c.release(7);
  assert.equal(changes.length, 1);
  c.release();
  assert.equal(await next, true);
  assert.equal(changes.length, 2);
  assert.equal(getAppearance().vegetation.crown, "round");
  await c.switchTo(async () => []);
});

test("载入失败无副作用，应用失败同步恢复上次成功的组合", async () => {
  const previous = getAppearance();
  const applied = [];
  const c = appearanceController(next => {
    applied.push(next);
    if (next.board.renderer === "side") throw new Error("render failed");
  });
  await assert.rejects(c.switchTo(async () => [board, { ...shell, schema: 2 }]));
  assert.equal(applied.length, 0);
  await assert.rejects(c.switchTo(async () => [board, vegetation]), /render failed/);
  assert.equal(getAppearance(), previous);
  assert.equal(applied.at(-1), previous);
});

test("同一林木外观只分配一组近远景，按所有者释放，不影响并存的另一套", () => {
  const create = style => createTreeArt(style, { value: false }, { value: true });
  const a = create(miniature.vegetation), b = create(resolveAppearance([vegetation]).vegetation);
  const releases = [];
  for (const art of [a, b]) {
    const resources = [art.material];
    for (const kind of ["bush", "conifer", "birch", "broadleaf"]) {
      const pair = art.shape(kind);
      assert.equal(pair, art.shape(kind));
      for (const shape of [pair.near, pair.far]) {
        resources.push(shape);
        for (const name of ["position", "normal", "uv", "color"]) assert.ok(shape.getAttribute(name).array.every(Number.isFinite));
        shape.computeBoundingBox();
        assert.ok(shape.boundingBox.max.y <= 1.01 && shape.boundingBox.max.y > .85);
      }
    }
    for (const r of resources) r.addEventListener("dispose", () => releases.push(r));
  }
  assert.notEqual(a.shape("birch").near, b.shape("birch").near);
  a.dispose();
  assert.equal(releases.length, 9);
  assert.ok(!releases.includes(b.material));
  b.dispose();
  assert.equal(new Set(releases).size, 18);
  assert.equal(releases.length, 18);
});
