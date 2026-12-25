import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createServer } from "vite";
import { combatEntry } from "./entry.mjs";

test("战斗页只有一个应用入口，计时器和界面共用同一个沙盘", async t => {
  const vite = await createServer({
    configFile: false, plugins: [combatEntry],
    server: { middlewareMode: true, watch: null, ws: false, hmr: false, preTransformRequests: false },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const source = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const html = await vite.transformIndexHtml("/", source);
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"?]+)/g)].map(m => m[1]);
  assert.deepEqual(scripts.filter(src => src !== "/@vite/client"), ["/combat/start.ts"]);
  // Exercise Vite's output so type-only imports are excluded. If two importers
  // use different hot-update timestamps, the browser creates a second board.
  for (const file of ["start", "live", "layer", "playbar"]) {
    await vite.transformRequest(`/combat/${file}.ts`);
  }
  const main = await vite.environments.client.moduleGraph.getModuleByUrl("/src/main.ts");
  assert.deepEqual([...main.importers].map(m => m.url), ["/combat/start.ts"]);
  assert.throws(() => combatEntry.transformIndexHtml.handler(html), /唯一/);
});
