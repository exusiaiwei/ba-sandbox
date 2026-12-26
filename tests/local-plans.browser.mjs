// 可选浏览器回归。node tests/local-plans.browser.mjs [Playwright 的 index.mjs 绝对路径]
// 在临时浏览器上下文和随机端口内运行，不使用开发站的存档。
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = await import(process.argv[2] || "playwright");
const fixture = fileURLToPath(new URL("./local-plans-fixture.js", import.meta.url));
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  optimizeDeps: { include: ["yjs", "y-indexeddb"] },
  plugins: [{
    name: "local-plans-test",
    configureServer(server) {
      server.middlewares.use("/test.html", (_, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end('<script type="module" src="/fixture.js"></script>');
      });
    },
    resolveId(id) { if (id === "/fixture.js") return fixture; },
    load(id) {
      if (id === fixture) return `
        import * as Y from "yjs";
        import { IndexeddbPersistence } from "y-indexeddb";
        import { LocalPlans } from "/src/local-plans.ts";
        import { makePlan } from "/src/plan-document.ts";
        const site = { envId: "A", unitsRevision: "units", mapRevisions: { city: "C", field: "F" } };
        const mark = (id, map = "city") => ({id, map, at: 1, type: "smoke", color: "neutral", pts: [[1, 2]]});
        window.test = { Y, IndexeddbPersistence, LocalPlans, makePlan, site, mark };
      `;
    },
  }],
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const context = await browser.newContext();
  const url = new URL("/test.html", vite.resolvedUrls.local[0]).href;
  const errors = [];
  async function tab(ctx = context) {
    const p = await ctx.newPage();
    p.on("pageerror", e => errors.push(e.message));
    await p.goto(url);
    await p.waitForFunction(() => window.test);
    return p;
  }
  const clean = await browser.newContext();
  const first = await tab(clean);
  assert.equal(await first.evaluate(async () => {
    const plans = new test.LocalPlans(test.site);
    const handle = await plans.restore();
    await handle.close();
    const pending = await plans.takeLegacyOffer(handle.plan.documentId);
    const dbs = await indexedDB.databases();
    return !pending && !dbs.some(d => d.name === "ba-sandbox:local-default");
  }), true);
  await clean.close();

  const old = await tab();
  const count = () => old.evaluate(() => new Promise(resolve => {
    const req = test.idb.db.transaction("updates").objectStore("updates").count();
    req.onsuccess = () => resolve(req.result);
  }));
  await old.evaluate(async () => {
    const { Y, IndexeddbPersistence, mark } = test;
    const doc = new Y.Doc();
    doc.getMap("marks").set("legacy", mark("legacy"));
    test.idb = new IndexeddbPersistence("ba-sandbox:local-default", doc);
    await test.idb.whenSynced;
  });
  const before = await count();
  const [a, b] = await Promise.all([tab(), tab()]);
  const opened = await Promise.all([a, b].map(p => p.evaluate(async () => {
    const plans = test.plans = new test.LocalPlans(test.site);
    const handle = await plans.restore();
    const out = { id: handle.plan.documentId,
      size: handle.plan.marks.length, total: (await plans.list()).length };
    await handle.close();
    return out;
  })));
  assert.equal(opened[0].id, opened[1].id);
  // 房间链接先创建本机空档。即使中途关页，再次回到本机时仍能且只能提示一次。
  const offers = await Promise.all([a, b].map(p => p.evaluate(async id => {
    const plans = new test.LocalPlans(test.site);
    const handle = await plans.restore();
    await handle.close();
    return (await plans.takeLegacyOffer(id))?.marks.length ?? 0;
  }, opened[0].id)));
  assert.equal(offers[0] + offers[1], 1);
  assert.ok(opened.every(o => o.size === 0 && o.total === 1));
  assert.equal(await count(), before);
  const original = opened[0].id;

  const copy = await a.evaluate(async () => {
    const { site, makePlan, plans, mark } = test;
    const source = await plans.legacy();
    const draft = makePlan(site, [source.marks[0], mark("other", "field")]);
    draft.source = { documentId: source.documentId, envId: null, mapRevisions: {}, unitsRevision: "old" };
    draft.unresolved = [{ mark: mark("removed", "missing"), reason: "缺图", envId: null, mapRevision: null }];
    const handle = await plans.createCopy(draft, "新副本");
    handle.doc.getMap("marks").set("live", mark("live"));
    const snapshot = handle.snapshot();
    await handle.close();
    return snapshot;
  });
  assert.notEqual(copy.documentId, original);
  assert.equal(copy.source.unitsRevision, "old");
  assert.equal(copy.unresolved[0].mark.map, "missing");
  assert.equal(copy.marks.length, 3);
  assert.equal(await count(), before);
  await old.evaluate(() => test.idb.doc.getMap("marks").set("late", test.mark("late")));
  assert.equal(await count(), before + 1);

  const inspect = p => p.evaluate(async () => {
    const plans = new test.LocalPlans(test.site);
    const handle = await plans.restore();
    const result = { current: handle.snapshot(), count: (await plans.list()).length,
      legacy: (await plans.legacy()).marks.length, pending: await plans.takeLegacyOffer(handle.plan.documentId) };
    await handle.close();
    return result;
  });
  const expected = { current: copy, count: 2, legacy: 2, pending: null };
  await a.reload();
  await a.waitForFunction(() => window.test);
  assert.deepEqual(await inspect(a), expected);

  // 在目录切换前主动中止事务，模拟磁盘写入失败。另一次替换建库数据，验证读回检查。
  for (const stage of ["commit", "seed", "cancel"]) {
    const rejected = await a.evaluate(async stage => {
      const { Y, site, makePlan, mark, LocalPlans } = test;
      const plans = new LocalPlans(site);
      const proto = IDBObjectStore.prototype, { put, add } = proto;
      const controller = new AbortController();
      proto.put = function (...args) {
        if (stage === "commit" && this.name === "current") return this.transaction.abort();
        return put.apply(this, args);
      };
      proto.add = function (...args) {
        if (this.name === "updates") {
          if (stage === "cancel") controller.abort();
          if (stage === "seed") {
            const corrupt = new Y.Doc();
            Y.applyUpdate(corrupt, args[0]);
            corrupt.getMap("marks").delete("bad");
            args[0] = Y.encodeStateAsUpdate(corrupt);
            corrupt.destroy();
          }
        }
        return add.apply(this, args);
      };
      try {
        const handle = await plans.createCopy(makePlan(site, [mark("bad")]), "失败副本", controller.signal);
        await handle.close();
        return false;
      } catch { return true; }
      finally { Object.assign(proto, { put, add }); }
    }, stage);
    assert.equal(rejected, true, stage);
    assert.deepEqual(await inspect(b), expected);
  }

  const other = await b.evaluate(async id => {
    const plans = new test.LocalPlans({ ...test.site, envId: "B" });
    const handle = await plans.restore();
    await handle.close();
    let rejected = false;
    try { await plans.open(id); } catch { rejected = true; }
    return { rejected, archived: await plans.read(id), count: (await plans.list()).length, all: (await plans.all()).length };
  }, copy.documentId);
  assert.deepEqual(other, { rejected: true, archived: copy, count: 1, all: 3 });
  assert.deepEqual(await inspect(a), expected);
  await b.evaluate(async id => (await test.plans.open(id)).close(), original);
  assert.equal((await inspect(a)).current.documentId, original);
  assert.deepEqual(errors, []);
  console.log("IndexedDB 多标签页、旧档、隔离副本、失败恢复、刷新与跨版本重开均通过");
} finally {
  await browser?.close();
  await vite.close();
}
