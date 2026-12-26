import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { createServer } from "vite";
import { SceneSession } from "../src/scene-session.ts";

const files = { "maps/index.json": Buffer.from('[{"slug":"a"},{"slug":"b"}]') };
for (const slug of ["a", "b"]) {
  const grid = { w: 1, h: 1, px: 1, base: 0 };
  const path = "maps/" + slug + "/";
  files[path + "map.json"] = Buffer.from(JSON.stringify({
    slug, height: grid, landcover: grid, tactical: true, buildings: { count: 2 }, trees: { count: 1 },
  }));
  files[path + "buildings.bin"] = Buffer.concat([Buffer.alloc(32, 1), Buffer.alloc(32, 2)]);
  for (const name of ["height.png", "landcover.png", "tactical.png", "navigation.bin", "roads.bin", "trees.bin"]) {
    files[path + name] = Buffer.alloc(8, 3);
  }
}
const versions = Object.fromEntries(Object.entries(files).map(([path, bytes]) =>
  [path, createHash("sha256").update(bytes).digest("hex").slice(0, 16)]));
const vite = await createServer({
  configFile: false, base: "/site/", server: { middlewareMode: true, watch: null, ws: false, hmr: false },
  optimizeDeps: { noDiscovery: true }, define: { __DATA_VERSIONS__: JSON.stringify(versions) },
});
after(() => vite.close());
const { loadIndex, loadMap } = await vite.ssrLoadModule("/src/maps.ts");
const { loadScenery } = await vite.ssrLoadModule("/src/scenery.ts");

test("旧页切图时，固定路径下的同长替换不能绕过修订校验或覆盖前台", async t => {
  let drift;
  const served = t.mock.method(globalThis, "fetch", async url => {
    const path = url.split("?")[0].slice("/site/".length);
    assert.equal(url, "/site/" + path + "?v=" + versions[path]);
    const bytes = Buffer.from(files[path]);
    if (path === drift) {
      if (path.endsWith("buildings.bin")) bytes.reverse(); // 对换两栋楼，实例数不变
      else bytes[0] ^= 1;
    }
    return new Response(bytes);
  });
  globalThis.createImageBitmap = async () => ({ close: t.mock.fn() });
  globalThis.OffscreenCanvas = class {
    getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }; }
  };
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.OffscreenCanvas; });

  assert.equal((await loadIndex()).length, 2);
  drift = "maps/index.json";
  await assert.rejects(loadIndex(), /index.json 内容与环境修订不匹配/);
  const install = t.mock.fn();
  const scenes = new SceneSession(loadMap, loadScenery, install);
  const signal = new AbortController().signal;
  (await scenes.prepare("a", signal)).activate();
  const first = install.mock.calls[0].arguments[0].data;
  assert.deepEqual(Buffer.from(await first.navigation.arrayBuffer()), files["maps/a/navigation.bin"]);
  assert.equal(served.mock.calls.filter(c => c.arguments[0].includes("navigation.bin")).length, 1);
  for (const path of Object.keys(files).filter(name => name.startsWith("maps/b/"))) {
    drift = path;
    await assert.rejects(scenes.prepare("b", signal), new RegExp(path + " 内容与环境修订不匹配"));
    assert.equal(scenes.planningMap, "a");
    assert.equal(install.mock.callCount(), 1);
    assert.equal(first.tactical.close.mock.callCount(), 0);
  }
  drift = undefined;
  (await scenes.prepare("b", signal)).activate();
  assert.equal(scenes.planningMap, "b");
  assert.equal(first.tactical.close.mock.callCount(), 1);
  await assert.rejects(loadMap("missing"), /缺少环境资源修订/);
});
