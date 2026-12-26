import { test } from "node:test";
import assert from "node:assert/strict";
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

const start = { camera: { mode: "3d", t: [10, 20], o: [150, 500, -100] }, selected: "u12" };

test("同图复盘不重建底图，换录像后仍回到第一次的规划镜头和选择", async () => {
  const { events, session, prepare } = fixture();
  (await prepare("P")).activate();
  (await prepare("P")).activate(start);
  (await prepare("R")).activate({ ...start, selected: null });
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
    "read S", "read T", "free S", "free T"]);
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
