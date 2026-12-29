// 手动演习，在仓库根执行 npm ci、npm ci --prefix server 后运行
// node --experimental-strip-types tests/upgrade-room.mjs
// 需本地有 a76279c 历史，不加入浅克隆 CI。使用合成录像、独立数据目录和系统分配的回环端口。
// 用与两代网页相同的 y-websocket 客户端模拟标签页断线和积压更新。网页与 IndexedDB 另测。
import assert from "node:assert/strict";
import { withChess } from "./upgrade-dependencies.mjs";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { negotiateRoom } from "../src/room-protocol.ts";
import { roomId } from "../src/store.ts";
import { parsePlan } from "../src/plan-document.ts";
import { exportLegacyRoom } from "../scripts/export-legacy-room.mjs";

const baseline = "a76279c17c342aa8213a9cce1727d2fb9858e503";
const envA = "ba-0000000000000001", envB = "ba-0000000000000002";
const initial = { generation: "initial", envId: envA };
const next = { generation: "next", envId: envB };
const sha = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 32);
const mark = id => ({ id, type: "mark", map: "black-coast", color: "own", pts: [[412, 335]], at: 1 });
const empty = () => ({ marks: {}, replay: {}, invitations: {} });
const state = doc => Object.fromEntries(Object.keys(empty()).map(k => [k, doc.getMap(k).toJSON()]));

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail("等待超时 " + check);
}

async function resume(client) {
  client.provider.connect();
  await until(() => client.provider.synced);
}

// 同一连接的讲解席查询回包在之前的同步更新处理完毕后才返回。
async function flush(client) {
  const count = client.replies;
  client.provider.ws.send(new Uint8Array([4, 0]));
  await until(() => client.replies > count);
}

async function rejected(client) {
  const { provider } = client;
  let error = false, opened = false;
  provider.once("connection-error", () => { error = true; });
  const watch = event => { if (event.status === "connected") opened = true; };
  provider.on("status", watch);
  provider.connect();
  await until(() => error || opened);
  provider.disconnect();
  provider.off("status", watch);
  assert(!opened, "被拒的重连不能进入 Yjs 首轮同步");
}

test("同一房间链接及 DATA_DIR 经旧版、升级、回退、再升级与代次回切，规划和复盘仍各自完整", {
  timeout: 30000,
}, async t => {
  const tmp = await mkdtemp(join(tmpdir(), "sandbox-upgrade-"));
  const data = join(tmp, "data"), policy = join(data, "room-policy.json");
  const old = join(tmp, "legacy.mjs"), current = resolve("server/server.mjs");
  const clients = new Set();
  let server, port = 0, origin;
  t.after(async () => {
    await stop();
    delete globalThis.location;
    await rm(tmp, { recursive: true, force: true });
  });

  // 旧进程直接运行历史源码。除新版新增的棋局库外，服务端锁文件必须保持一致。
  const previous = file => execFileSync("git", ["show", baseline + ":server/" + file]);
  assert.deepEqual(withChess(JSON.parse(previous("package-lock.json"))), JSON.parse(await readFile("server/package-lock.json")));
  await writeFile(old, previous("server.mjs"));
  await symlink(resolve("server/node_modules"), join(tmp, "node_modules"), "junction");

  async function start(entry) {
    server = spawn(process.execPath, [entry], {
      cwd: tmp, stdio: ["ignore", "pipe", "inherit"],
      env: { PORT: String(port), SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", ROOM_TTL_DAYS: "30", DATA_DIR: data },
    });
    // 过期清理可能先打印日志。等子进程确认监听成功后才访问，后续沿用本次分配的端口。
    for await (const line of createInterface({ input: server.stdout })) {
      const match = /端口 (\d+)/.exec(line);
      if (!match) continue;
      assert(!port || port === Number(match[1]));
      port = Number(match[1]);
      origin = "http://127.0.0.1:" + port;
      return;
    }
    assert.fail("同步服务未启动 " + entry);
  }

  // 只保留下一步仍会操作的标签页，断线期间复用原 Y.Doc、Provider 和协商凭据。
  async function stop(...preserve) {
    for (const client of clients) {
      if (preserve.includes(client)) client.provider.disconnect();
      else {
        client.provider.destroy();
        client.doc.destroy();
        clients.delete(client);
      }
    }
    if (server?.exitCode === null && server.signalCode === null) {
      const done = once(server, "exit");
      server.kill("SIGTERM");
      assert.deepEqual(await done, [0, null]);
    }
  }

  async function configure(value) {
    await writeFile(policy + ".tmp", JSON.stringify(value));
    await rename(policy + ".tmp", policy);
  }

  async function open(binding) {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(binding.serverUrl, binding.roomName, doc, {
      protocols: binding.protocols, disableBc: true, connect: false,
    });
    const client = { provider, doc, replies: 0 };
    provider.messageHandlers[4] = () => client.replies++;
    clients.add(client);
    await resume(client);
    return client;
  }

  const file = b => b ? join(data, "scenes", `v2-${b.instanceId}-${b.documentId}.ydoc`) : join(data, room.id + ".ydoc");
  async function disk(binding, expected) {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await readFile(file(binding)));
    assert.deepEqual(state(doc), expected);
    doc.destroy();
  }

  async function request(url, options) {
    const response = await fetch(origin + url, options);
    assert.equal(response.status, 200, url);
    return response;
  }

  async function lobby(v2 = false) {
    const { rooms } = await (await request("/ws/lobby" + (v2 ? "?protocol=2" : ""))).json();
    const entry = rooms.find(r => r.id === room.id);
    assert.equal(entry?.key, room.key, "原公开链接应保留在大厅");
    assert.equal(entry.title, published.title);
    return entry;
  }

  await start(old);
  const published = await (await request("/ws/lobby", {
    method: "POST", body: JSON.stringify({ title: "公开升级演习" }),
  })).json();
  globalThis.location = new URL("/#black-coast/3d;room=" + published.key, origin);
  const key = new URLSearchParams(location.hash.split(";")[1]).get("room");
  const room = { key, id: await roomId(key) };
  assert.equal(room.id, published.id);
  const legacy = { roomName: room.id, serverUrl: origin.replace("http", "ws") + "/ws", protocols: ["ba-sandbox", "k" + key] };
  const upload = "/ws/replays/" + room.id;
  const headers = { "x-room-key": key };
  const zip = await readFile("tests/fixtures/black-coast.synthetic.replay.zip");
  const uploadClip = async () => (await request(upload, { method: "POST", headers, body: zip })).json();
  const { fileId } = await uploadClip();
  assert.equal(fileId, sha(zip));
  const download = async () => assert.deepEqual(Buffer.from(await (await request(upload + "/" + fileId, { headers })).arrayBuffer()), zip);
  const tab = await open(legacy);
  const v1 = empty(), plan = empty(), review = empty(), other = empty();
  const write = (client, expected, group, id, value) => {
    expected[group][id] = value;
    client.doc.getMap(group).set(id, value);
  };
  const add = (client, expected, id) => write(client, expected, "marks", id, mark(id));
  write(tab, v1, "marks", "squad", { ...mark("squad"), type: "unit", unitId: 57, mods: { 814: 3346 } });
  for (const [k, v] of Object.entries({ fileId, baseTMs: 12000, fightId: "101" })) write(tab, v1, "replay", k, v);
  await flush(tab);
  assert.deepEqual(state((await open(legacy)).doc), v1);
  await stop(tab);
  await disk(null, v1);
  const exported = join(tmp, "legacy.json");
  exportLegacyRoom(file(null), exported);
  const legacyPlan = parsePlan(await readFile(exported, "utf8"));
  assert.equal(legacyPlan.envId, null);
  assert.deepEqual(legacyPlan.marks, Object.values(v1.marks));
  add(tab, v1, "old-offline");

  await configure(initial);
  await start(current);
  const a = await negotiateRoom(room, envA);
  const planner = await open(a);
  assert.deepEqual(state(planner.doc), empty());
  assert.notEqual(a.cacheKey, "ba-sandbox:room:" + room.id);
  assert.equal((await uploadClip()).fileId, fileId);
  const replay = { replayId: randomUUID(), fileId, envId: "ba-0000000000000003", mapSlug: "black-coast", mapRevision: "a".repeat(16) };
  const options = { instanceId: a.instanceId, replay };
  const r = await negotiateRoom(room, envA, { ...options, create: true });
  const viewer = await open(r);
  add(planner, plan, "plan-a");
  write(planner, plan, "invitations", "latest", { ...replay, fileName: "synthetic.replay.zip" });
  add(viewer, review, "annotation");
  for (const [k, v] of Object.entries({ ...replay, baseTMs: 155000, fightId: "202" })) write(viewer, review, "replay", k, v);
  await flush(planner);
  await flush(viewer);
  await resume(tab);
  add(tab, v1, "old-live");
  await flush(tab);
  assert.deepEqual(state((await open(legacy)).doc), v1);
  assert.equal((await lobby()).replay.fightId, "101");
  assert.equal((await lobby(true)).replay.fightId, "202");
  await stop(tab, planner, viewer);
  await disk(null, v1);
  await disk(a, plan);
  await disk(r, review);
  t.diagnostic("升级后旧标签页的离线和在线更新只进旧文档，两套大厅摘要相互隔离");

  const protectedFiles = [file(a), file(r), join(data, "scenes", room.id + ".initial.json"), policy];
  const snapshot = () => Promise.all(protectedFiles.map(f => readFile(f)));
  const before = await snapshot();
  add(planner, plan, "queued-a");
  add(viewer, review, "queued-note");
  await start(old);
  await assert.rejects(negotiateRoom(room, envA), { status: 404 });
  await rejected(planner);
  await rejected(viewer);
  assert.equal((await (await request("/health")).json()).activeRooms, 0);
  const writer = await open(legacy);
  assert.deepEqual(state(writer.doc), v1);
  add(writer, v1, "during-rollback");
  await flush(writer);
  await download();
  await stop(tab, planner, viewer);
  await disk(null, v1);
  assert.deepEqual(await snapshot(), before);
  t.diagnostic("旧进程拒绝 v2 规划及复盘重连，旧房间写入后 v2 文档、元数据与配置逐字节不变");

  await start(current);
  assert.deepEqual(await negotiateRoom(room, envA), a);
  assert.deepEqual(await negotiateRoom(room, envA, options), r);
  await resume(planner);
  await resume(viewer);
  await flush(planner);
  await flush(viewer);
  const active = await open(a);
  assert.deepEqual(state(active.doc), plan);
  assert.deepEqual(state((await open(r)).doc), review);
  planner.provider.disconnect();
  const pending = mark("late-a");
  planner.doc.getMap("marks").set(pending.id, pending);
  await configure(next);
  await assert.rejects(negotiateRoom(room, envA, options), { status: 409 });
  const b = await negotiateRoom(room, envB);
  for (const k of ["instanceId", "documentId", "cacheKey"]) assert.notEqual(a[k], b[k]);
  const currentPlan = await open(b);
  assert.deepEqual(state(currentPlan.doc), empty());
  await rejected(planner);
  add(active, plan, "still-on-a");
  add(currentPlan, other, "plan-b");
  await resume(tab);
  add(tab, v1, "old-in-b");
  for (const client of [active, currentPlan, tab]) await flush(client);
  assert.equal((await lobby(true)).replay, null);
  await stop(planner);
  await disk(null, v1);
  await disk(a, plan);
  await disk(r, review);
  await disk(b, other);
  t.diagnostic("再次升级接回积压编辑，代次切换后旧在线者继续写 A，断线者不能重连到 B");

  // 已归档复盘仍有引用。让历史进程真的执行启动清理，随后确认新版能找回入口、文档和原 ZIP。
  const past = new Date(Date.now() - 40 * 86400_000);
  const clip = join(data, "replays", fileId + ".replay.zip");
  for (const f of [file(null), file(a), file(r), clip]) await utimes(f, past, past);
  await start(old);
  for (const f of [file(null), clip]) await assert.rejects(readFile(f), { code: "ENOENT" });
  assert.deepEqual((await (await request("/ws/lobby")).json()).rooms, []);
  await stop(planner);
  await start(current);
  assert.deepEqual(await negotiateRoom(room, envB), b);
  assert.deepEqual(state((await open(b)).doc), other);
  await configure(initial);
  assert.deepEqual(await negotiateRoom(room, envA), a);
  assert.deepEqual(await negotiateRoom(room, envA, options), r);
  await download();
  await lobby(true);
  await resume(planner);
  await flush(planner);
  plan.marks[pending.id] = pending;
  assert.deepEqual(state((await open(a)).doc), plan);
  assert.deepEqual(state((await open(r)).doc), review);
  await stop();
  await disk(a, plan);
  await disk(r, review);
  await disk(b, other);
  t.diagnostic("旧版清理已过期的 v1 房间后，回切 A 仍能找回原公开链接、批注、录像和积压编辑");
});
