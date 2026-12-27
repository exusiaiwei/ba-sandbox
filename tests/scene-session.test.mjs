import { test } from "node:test";
import assert from "node:assert/strict";
import { HeightField, DEFAULT_VISION_RULES } from "../src/heightfield.ts";
import { SceneSession } from "../src/scene-session.ts";

function fixture() {
  const events = [];
  const session = new SceneSession(
    async slug => {
      events.push("read " + slug);
      return { info: { slug }, tactical: { close: () => events.push("free " + slug) } };
    },
    async ({ slug }) => {
      if (slug === "broken") throw new Error("invalid scenery");
      return { slug };
    },
    ({ data, scenery }) => {
      assert.equal(data.info.slug, scenery.slug);
      events.push("show " + data.info.slug);
    },
  );
  return { events, session, prepare: (s, controller = new AbortController()) => session.prepare(s, controller.signal) };
}

const start = { camera: { mode: "3d", t: [10, 20], o: [150, 500, -100] }, selected: ["u12", "u21"] };

test("同图复盘不重建底图，换录像后仍回到第一次的规划镜头和选择", async () => {
  const { events, session, prepare } = fixture();
  (await prepare("P")).activate();
  (await prepare("P")).activate(start);
  (await prepare("R")).activate({ ...start, selected: [] });
  (await prepare("S")).activate(start);
  assert.equal(session.planningMap, "P");
  assert.deepEqual(session.restore(), start);
  assert.equal(session.restore(), undefined);
  assert.deepEqual(events, ["read P", "show P", "read R", "show R", "read S", "show S", "free R", "show P", "free S"]);
});

test("中止、取景物失败、放弃绑定、过期提交都不污染前台，也不重复释放", async () => {
  const { events, session, prepare } = fixture();
  (await prepare("P")).activate();
  const controller = new AbortController();
  const pending = prepare("R", controller);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(prepare("broken"), /invalid scenery/);
  const old = await prepare("S");
  const unused = await prepare("T");
  assert.throws(() => old.activate(start), { name: "AbortError" });
  old.release();
  unused.release();
  unused.release();
  (await prepare("P")).release();
  assert.equal(session.restore(), undefined);
  assert.deepEqual(events, ["read P", "show P", "read R", "free R", "read broken", "free broken",
    "read S", "free S", "read T", "free T"]);
});

test("安装新图抛错时仍能恢复原图，不保留失败的返回点", async () => {
  const calls = [];
  const session = new SceneSession(
    async slug => ({ info: { slug }, tactical: { close: () => calls.push("free " + slug) } }),
    async () => ({}),
    ({ data }) => {
      calls.push(data.info.slug);
      if (data.info.slug === "bad") throw new Error("install");
    },
  );
  const { signal } = new AbortController();
  (await session.prepare("plan", signal)).activate();
  const next = await session.prepare("bad", signal);
  assert.throws(() => next.activate(start), /install/);
  next.release();
  assert.equal(session.restore(), undefined);
  assert.deepEqual(calls, ["plan", "bad", "plan", "free bad"]);
});

const base = { mapRevision: "M1", rulesRevision: "R1", rules: DEFAULT_VISION_RULES };

test("同图只换单位表不重装地形，换规则重建高度场并复用原始资源", async t => {
  const close = t.mock.fn();
  const grid = { w: 1, h: 1, px: 1 };
  const maps = t.mock.fn(async slug => ({
    info: { slug, size: [1, 1], height: grid, landcover: grid },
    height: new Float32Array(1), building: new Float32Array(1), landcover: new Uint8Array(1),
    tactical: { close },
  }));
  const scenery = t.mock.fn(async () => ({}));
  const fields = [];
  const session = new SceneSession(maps, scenery, ({ data, rules }) => fields.push(new HeightField(data, rules)));
  const { signal } = new AbortController();
  (await session.prepare("P", signal, base)).activate();
  (await session.prepare("P", signal, { ...base })).activate(start);
  assert.equal(fields.length, 1);
  const local = { ...base, rulesRevision: "R2", rules: { ...base.rules, forestHeight: 8 } };
  const next = await session.prepare("P", signal, local);
  local.rules.forestHeight = 99;
  next.activate(start);
  assert.equal(session.activeBinding.rulesRevision, "R2");
  assert.equal(fields[1].rules.forestHeight, 8);
  assert.equal(fields[1].data, fields[0].data);
  // 同名修订提供了不同的参数也不复用错误的高度场。
  (await session.prepare("P", signal, local)).activate(start);
  assert.equal(fields[2].rules.forestHeight, 99);
  assert.equal(session.restore(), start);
  assert.equal(session.activeBinding.rulesRevision, "R1");
  assert.equal(fields[3].rules.forestHeight, base.rules.forestHeight);
  assert.equal(maps.mock.callCount(), 1);
  assert.equal(scenery.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 0);
  (await session.prepare("Q", signal, base)).activate();
  assert.equal(close.mock.callCount(), 1);
});

test("同名地图跨修订和目录切换，晚到的地物加载不能覆盖返回的规划图", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  const session = new SceneSession(
    async (slug, _, source) => {
      const key = source.mapRoot + source.mapRevision;
      return { info: { slug, key }, tactical: { close: () => calls.push("free " + key) } };
    },
    async (info, signal, source) => {
      assert.equal(info.key, source.mapRoot + source.mapRevision);
      if (source.mapRevision === "M3") {
        started.resolve(signal);
        await pending.promise;
      }
      return { key: info.key };
    },
    ({ data, scenery }) => {
      assert.equal(data.info.key, scenery.key);
      calls.push("show " + data.info.key);
    },
  );
  const { signal } = new AbortController();
  const prepare = (root, rev) => session.prepare("P", signal, { ...base, mapRoot: root, mapRevision: rev });
  (await prepare("A/", "M1")).activate();
  (await prepare("A/", "M2")).activate(start);
  (await prepare("B/", "M2")).activate(start);
  const late = prepare("C/", "M3");
  const loading = await started.promise;
  assert.equal(session.restore(), start);
  assert.equal(loading.aborted, true);
  assert.equal(calls.includes("free C/M3"), true);
  pending.resolve();
  await assert.rejects(late, { name: "AbortError" });
  assert.equal(session.activeBinding.mapRoot, "A/");
  assert.deepEqual(calls, ["show A/M1", "show A/M2", "show B/M2", "free A/M2", "free C/M3", "show A/M1", "free B/M2"]);
});

test("已就绪的候选图中止后立刻释放，已启用的图不归旧信号所有", async () => {
  const { events, prepare } = fixture();
  const active = new AbortController();
  (await prepare("A", active)).activate();
  active.abort();
  const pending = new AbortController();
  const stage = await prepare("B", pending);
  pending.abort();
  assert.deepEqual(events, ["read A", "show A", "read B", "free B"]);
  assert.throws(() => stage.activate(start), { name: "AbortError" });
  stage.release();
  assert.equal(events.length, 4);
});
