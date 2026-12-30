import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { negotiateRoom, RoomProtocolError } from "../src/room-protocol.ts";

import { RoomTable } from "../src/room-table.ts";
import { downloadRoomMapPack, roomMapTransfer, uploadRoomMapPack } from "../src/room-map-pack.ts";
import { MAX_FRAME, MAX_ORDER } from "../server/room-battle.mjs";
import { verifyMapPack } from "../server/map-pack.mjs";

const envA = "ba-0000000000000001", envB = "ba-0000000000000002";
const timeout = { timeout: 20000 };
const conflict = error => error instanceof RoomProtocolError && error.status === 409;
const headers = room => ({ "x-room-key": room.key });
const socketUrl = b => b.serverUrl + "/" + b.roomName;
const withPort = (b, origin) => ({ ...b, serverUrl: origin.replace(/^http/, "ws") + "/ws/v2" });

async function until(f) {
  for (let i = 0; i < 300; i++) {
    if (f()) return;
    await delay(10);
  }
  assert.fail("等待条件超时 " + f);
}

// 每个用例独立进程和端口。测试只在临时目录落盘，绝不访问用户的本地房间。
async function fixture(t, limits = {}) {
  const data = await mkdtemp(join(tmpdir(), "sandbox-rooms-"));
  const key = randomBytes(16).toString("hex");
  const room = { key, id: createHash("sha256").update(key).digest("hex").slice(0, 32) };
  const clients = [];
  let server, origin;

  async function start() {
    server = spawn(process.execPath, ["server/server.mjs"], {
      env: { ...process.env, ...limits, PORT: "0", SYNC_HOST: "127.0.0.1", DEFAULT_ROOMS: "", DATA_DIR: data },
      stdio: ["ignore", "pipe", "inherit"],
    });
    // 启动时可能先打印过期清理报告。
    for await (const line of createInterface({ input: server.stdout })) {
      const match = /端口 (\d+)/.exec(line);
      if (!match) continue;
      origin = "http://127.0.0.1:" + match[1];
      globalThis.location = { href: origin + "/" };
      return;
    }
    throw new Error("测试服务未启动");
  }

  async function stop() {
    for (const { provider, doc } of clients.splice(0)) {
      provider.destroy();
      doc.destroy();
    }
    if (server?.exitCode === null && server.signalCode === null) {
      const done = once(server, "exit");
      server.kill("SIGTERM");
      await done;
    }
  }

  t.after(async () => {
    await stop();
    delete globalThis.location;
    await rm(data, { force: true, recursive: true });
  });

  async function policy(config) {
    const file = join(data, "room-policy.json");
    await writeFile(file + ".tmp", JSON.stringify(config));
    await rename(file + ".tmp", file);
  }

  async function connect(binding, backlog) {
    const doc = new Y.Doc();
    const marks = doc.getMap("marks");
    if (backlog) marks.set(backlog, true);
    const provider = new WebsocketProvider(binding.serverUrl, binding.roomName, doc, {
      protocols: binding.protocols, disableBc: true,
    });
    const client = {
      provider, doc, marks, replay: doc.getMap("replay"), lecture: undefined,
      command: action => provider.ws.send(new Uint8Array([4, action])),
    };
    clients.push(client);
    provider.awareness.setLocalStateField("user", { name: "测试者" });
    provider.messageHandlers[4] = (_, decoder) => { client.lecture = readVarUint(decoder) - 1; };
    await until(() => provider.synced);
    client.command(0);
    await until(() => client.lecture !== undefined);
    return client;
  }

  async function disk(binding) {
    const f = binding
      ? join(data, "scenes", `v2-${binding.instanceId}-${binding.documentId}.ydoc`)
      : join(data, room.id + ".ydoc");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, await readFile(f));
    const value = { marks: doc.getMap("marks").toJSON(), replay: doc.getMap("replay").toJSON() };
    doc.destroy();
    return value;
  }

  await start();
  return { data, room, policy, start, stop, connect, disk, get origin() { return origin; } };
}

async function refused(binding, protocols = binding.protocols) {
  // 服务器在 HTTP upgrade 之前拒绝，既不能建立连接，也不能读取首条状态向量。
  const socket = new WebSocket(socketUrl(binding), protocols);
  return new Promise((resolve, reject) => {
    socket.onopen = () => { socket.close(); reject(Error("未协商的 socket 建立了连接")); };
    socket.onmessage = () => reject(Error("收到未授权的同步帧"));
    socket.onerror = resolve;
  });
}

test("未确认的协议、密钥、环境与实例不能触发首帧或写入磁盘", timeout, async t => {
  const f = await fixture(t);
  await f.policy({ envId: envA });
  const { room } = f;
  const post = body => fetch(f.origin + "/ws/v2/" + room.id, {
    method: "POST", headers: headers(room), body: JSON.stringify(body),
  });
  assert.equal((await post({ protocol: 1, format: 2, scope: "plan", envId: envA })).status, 409);
  assert.equal((await post({ protocol: 2, format: 1, scope: "plan", envId: envA })).status, 409);
  await assert.rejects(negotiateRoom({ ...room, key: "0".repeat(32) }, envA), { status: 403 });
  await assert.rejects(negotiateRoom(room, envB), conflict);
  await assert.rejects(negotiateRoom(room, envA, { instanceId: "a".repeat(32) }), conflict);
  assert.deepEqual(await readdir(join(f.data, "scenes")), []);
  const a = await negotiateRoom(room, envA);
  assert.deepEqual(await negotiateRoom(room, envA), a);
  assert(!socketUrl(a).includes(room.key));
  assert(!a.cacheKey.includes(room.key));
  await refused(a, ["ba-sandbox", "k" + room.key]);
  await refused(a, ["ba-sandbox-v2", "k" + room.key]);
  await refused(a, ["ba-sandbox-v2", "k" + "0".repeat(32), a.protocols[2]]);
  await refused({ ...a, roomName: a.roomName.replace(a.documentId, "0".repeat(32)) });
  assert.equal((await (await fetch(f.origin + "/health")).json()).activeRooms, 0);
  assert.equal((await readdir(join(f.data, "scenes"))).length, 1); // 只有协商元数据
});

test("新旧协议、两代大厅和离线更新隔离，服务重启及回切仍可打开各自原件", timeout, async t => {
  const f = await fixture(t);
  const { room } = f;
  const a = await negotiateRoom(room, envA);
  const legacy = await f.connect({
    serverUrl: f.origin.replace(/^http/, "ws") + "/ws", roomName: room.id, protocols: ["ba-sandbox", "k" + room.key],
  });
  legacy.marks.set("legacy", 1);
  const live = await f.connect(a);
  const old = await f.connect(a);
  old.marks.set("A", 2);
  await until(() => live.marks.has("A"));
  old.provider.disconnect();
  old.marks.set("backlog", 3);
  await assert.rejects(negotiateRoom(room, envB), conflict);
  await f.policy({ generation: "next", envId: envB });
  const b = await negotiateRoom(room, envB);
  assert.notEqual(a.instanceId, b.instanceId);
  assert.notEqual(a.documentId, b.documentId);
  assert.notEqual(a.cacheKey, b.cacheKey);
  await assert.rejects(negotiateRoom(room, envB, { instanceId: a.instanceId }), conflict);
  const current = await f.connect(b);
  current.marks.set("B", 4);
  const peer = await f.connect(b);
  await until(() => peer.marks.has("B"));
  // 在线者仍在原文档，不强制搬走。旧标签页实际重连携带的增量也不能投进新版。
  live.marks.set("A2", 5);
  const rejected = new Promise(resolve => old.provider.once("connection-error", resolve));
  old.provider.connect();
  await rejected;
  old.provider.disconnect();
  assert.deepEqual(peer.marks.toJSON(), { B: 4 });
  assert.deepEqual(live.marks.toJSON(), { A: 2, A2: 5 });
  assert.deepEqual(legacy.marks.toJSON(), { legacy: 1 });
  await f.stop();
  assert.deepEqual((await f.disk(a)).marks, { A: 2, A2: 5 });
  assert.deepEqual((await f.disk(b)).marks, { B: 4 });
  assert.deepEqual((await f.disk()).marks, { legacy: 1 });
  await f.start();
  assert.deepEqual(await negotiateRoom(room, envB), withPort(b, f.origin));
  assert.deepEqual((await f.connect(withPort(b, f.origin))).marks.toJSON(), { B: 4 });
  await f.policy({ generation: "initial" });
  assert.deepEqual(await negotiateRoom(room, envA), withPort(a, f.origin));
  assert.deepEqual((await f.connect(withPort(a, f.origin))).marks.toJSON(), { A: 2, A2: 5 });
});

test("切为只读后服务端拒绝已连成员、首轮同步积压、后续修改和讲解申请", timeout, async t => {
  const f = await fixture(t);
  const a = await negotiateRoom(f.room, envA);
  const writer = await f.connect(a);
  const peer = await f.connect(a);
  writer.marks.set("original", true);
  await until(() => peer.marks.has("original"));
  await f.policy({ readOnly: true });
  const read = await negotiateRoom(f.room, envA);
  assert.equal(read.permission, "read");
  assert.notEqual(read.cacheKey, a.cacheKey);
  await refused(a);
  const listener = await f.connect(read, "offline");
  assert(listener.marks.has("original"));
  listener.marks.set("denied", true);
  writer.marks.set("changed", true);
  listener.lecture = undefined;
  listener.command(1);
  await until(() => listener.lecture !== undefined);
  assert.equal(listener.lecture, -1);
  assert.deepEqual(peer.marks.toJSON(), { original: true });
  await f.stop();
  assert.deepEqual((await f.disk(a)).marks, { original: true });
});

test("同一录像两次讲解使用独立文档，身份、进度、批注、讲解和重连不污染规划", timeout, async t => {
  const f = await fixture(t);
  const { room } = f;
  const a = await negotiateRoom(room, envA);
  const plan = await f.connect(a);
  await fetch(f.origin + "/ws/lobby", { method: "POST", body: JSON.stringify({ key: room.key }) });
  const upload = await fetch(f.origin + "/ws/replays/" + room.id, {
    method: "POST", headers: headers(room), body: "PK" + "0".repeat(60),
  });
  const { fileId } = await upload.json();
  const replay = { replayId: randomUUID(), fileId, envId: envB, mapSlug: "black-coast", mapRevision: "a".repeat(16) };
  const opts = { instanceId: a.instanceId, replay };
  await assert.rejects(negotiateRoom(room, envA, opts), { status: 404 });
  const first = await negotiateRoom(room, envA, { ...opts, create: true });
  assert.deepEqual(await negotiateRoom(room, envA, opts), first);
  for (const mismatch of [{ envId: envA }, { mapSlug: "coast" }, { mapRevision: "c".repeat(16) }, { fileId: "3".repeat(32) }]) {
    await assert.rejects(negotiateRoom(room, envA, { ...opts, replay: { ...replay, ...mismatch }, create: true }), conflict);
  }
  await refused(first, a.protocols);
  const speaker = await f.connect(first), peer = await f.connect(first);
  const second = await negotiateRoom(room, envA, { ...opts, replay: { ...replay, replayId: randomUUID() }, create: true });
  const another = await f.connect(second);
  assert.notEqual(first.cacheKey, second.cacheKey);
  speaker.command(1);
  await until(() => speaker.lecture === speaker.doc.clientID && peer.lecture === speaker.lecture);
  assert.equal(plan.lecture, -1);
  assert.equal(another.lecture, -1);
  plan.marks.set("rubble", 11);
  plan.doc.getMap("invitations").set("latest", { ...replay, fileName: "room.zip" });
  speaker.doc.transact(() => {
    for (const [k, v] of Object.entries({ ...replay, baseTMs: 45678, fightId: "123" })) speaker.replay.set(k, v);
  });
  await until(() => peer.replay.get("baseTMs") === 45678);
  peer.doc.transact(() => {
    peer.replay.set("baseTMs", 22);
    peer.marks.set("note", "look");
  });
  await until(() => speaker.marks.has("note") && peer.replay.get("baseTMs") === 45678);
  const lobby = await (await fetch(f.origin + "/ws/lobby?protocol=2")).json();
  assert.equal(lobby.rooms[0].online, 1);
  assert.equal(lobby.rooms[0].replay.mapSlug, replay.mapSlug);
  assert.equal((await (await fetch(f.origin + "/ws/lobby")).json()).rooms[0].replay, null);
  peer.provider.disconnect();
  speaker.replay.set("baseTMs", 78654);
  speaker.replay.set("fileId", "b".repeat(32));
  await until(() => speaker.replay.get("fileId") === fileId);
  peer.provider.connect();
  await until(() => peer.provider.synced && peer.replay.get("baseTMs") === 78654);
  assert.equal(peer.replay.get("fileId"), fileId);
  assert.equal(another.marks.size + another.replay.size, 0);
  assert.equal(plan.replay.size, 0);
  assert.deepEqual(plan.marks.toJSON(), { rubble: 11 });
  assert.deepEqual(peer.marks.toJSON(), { note: "look" });
  await f.stop();
  assert.deepEqual((await f.disk(a)).marks, { rubble: 11 });
  const review = await f.disk(first);
  assert.deepEqual(review.marks, { note: "look" });
  assert.equal(review.replay.baseTMs, 78654);
  assert.equal(review.replay.fileId, fileId);
});

test("切换代次后保留归档，未使用的临时预留到期后分配新实例", timeout, async t => {
  const f = await fixture(t);
  const a = await negotiateRoom(f.room, envA);
  const c = await f.connect(a);
  c.marks.set("archived", true);
  const peer = await f.connect(a);
  await until(() => peer.marks.has("archived"));
  const staleKey = randomBytes(16).toString("hex");
  const stale = { key: staleKey, id: createHash("sha256").update(staleKey).digest("hex").slice(0, 32) };
  const unused = await negotiateRoom(stale, envA);
  await f.stop();
  const past = new Date(Date.now() - 40 * 86400_000);
  await utimes(join(f.data, "scenes", stale.id + ".initial.json"), past, past);
  await f.start();
  assert.notEqual((await negotiateRoom(stale, envA)).instanceId, unused.instanceId);
  await f.stop();
  const file = join(f.data, "scenes", `v2-${a.instanceId}-${a.documentId}.ydoc`);
  await utimes(file, past, past);
  await f.policy({ generation: "new", envId: envB });
  await f.start();
  assert.notEqual((await negotiateRoom(f.room, envB)).instanceId, a.instanceId);
  await f.stop();
  await f.policy({ generation: "initial", envId: envA });
  await f.start();
  const original = await negotiateRoom(f.room, envA);
  assert.equal(original.instanceId, a.instanceId);
  assert.deepEqual((await f.connect(original)).marks.toJSON(), { archived: true });
});

test("客户端核对回包，既不借用其他文档与地址，也不回退旧协议", async t => {
  const room = { key: "9".repeat(32), id: "8".repeat(32) };
  globalThis.location = { href: "https://example.test/board/#map" };
  t.after(() => { delete globalThis.location; });
  const reply = {
    protocol: 2, format: 2, roomId: room.id, permission: "write", envId: envA,
    scope: "plan", instanceId: "a".repeat(32), documentId: "b".repeat(32), ticket: "c".repeat(32),
    serverUrl: "wss://another.invalid/", cacheKey: "legacy",
  };
  const request = t.mock.method(globalThis, "fetch", async () => Response.json(reply));
  const result = await negotiateRoom(room, envA);
  assert.equal(result.serverUrl, "wss://example.test/board/ws/v2");
  assert.notEqual(result.cacheKey, reply.cacheKey);
  for (const change of [{ envId: envB }, { format: 1 }, { roomId: "e".repeat(32) }, { permission: "edit" },
    { scope: "replay" }, { instanceId: "d".repeat(32) }, { documentId: "../other" }, { ticket: "" }]) {
    request.mock.mockImplementation(async () => Response.json({ ...reply, ...change }));
    await assert.rejects(negotiateRoom(room, envA, { instanceId: reply.instanceId }), conflict);
  }
  request.mock.mockImplementation(async () => new Response(null, { status: 404 }));
  await assert.rejects(negotiateRoom(room, envA), { status: 404 });
  assert(request.mock.calls.every(c => c.arguments[0] === "https://example.test/board/ws/v2/" + room.id));
});

test("旧服务清理公共大厅与上传目录后，恢复有效复盘和公开入口，过期后释放引用", timeout, async t => {
  const f = await fixture(t);
  const { room, data } = f;
  await fetch(f.origin + "/ws/lobby", { method: "POST", body: JSON.stringify({ key: room.key, title: "公开战局" }) });
  const a = await negotiateRoom(room, envA);
  const body = "PK" + "0".repeat(60);
  const upload = await fetch(f.origin + "/ws/replays/" + room.id, { method: "POST", headers: headers(room), body });
  const { fileId } = await upload.json();
  const replay = { replayId: randomUUID(), fileId, envId: envB, mapSlug: "black-coast", mapRevision: "a".repeat(16) };
  const opts = { instanceId: a.instanceId, replay };
  const b = await negotiateRoom(room, envA, { ...opts, create: true });
  const zip = join(data, "replays", fileId + ".replay.zip");
  const pin = join(data, "scenes", "replays", fileId + ".replay.zip");
  const lobby = async () => (await (await fetch(f.origin + "/ws/lobby?protocol=2")).json()).rooms;
  await f.stop();
  await writeFile(join(data, "lobby.json"), "[]");
  await rm(zip);
  await f.start();
  assert.equal((await lobby())[0].title, "公开战局");
  assert.equal((await negotiateRoom(room, envA, opts)).documentId, b.documentId);
  const response = await fetch(f.origin + "/ws/replays/" + room.id + "/" + fileId, { headers: headers(room) });
  assert.equal(await response.text(), body);
  await f.stop();
  const past = new Date(Date.now() - 40 * 86400_000);
  for (const file of [zip, pin, join(data, "scenes", room.id + ".initial.json")]) await utimes(file, past, past);
  await f.start();
  assert.deepEqual(await lobby(), []);
  for (const file of [zip, pin]) await assert.rejects(readFile(file), { code: "ENOENT" });
});

test("归档超过保留期后撤掉配置切回默认代次，重启也保留原规划、共享批注和录像", timeout, async t => {
  const f = await fixture(t);
  const { room, data } = f;
  const a = await negotiateRoom(room, envA);
  (await f.connect(a)).marks.set("plan", "A");
  const url = "/ws/replays/" + room.id;
  const body = "PK" + "0".repeat(60);
  const upload = await fetch(f.origin + url, { method: "POST", headers: headers(room), body });
  const { fileId } = await upload.json();
  const replay = { replayId: randomUUID(), fileId, envId: envB, mapSlug: "black-coast", mapRevision: "a".repeat(16) };
  const opts = { instanceId: a.instanceId, replay };
  const b = await negotiateRoom(room, envA, { ...opts, create: true });
  (await f.connect(b)).marks.set("annotation", "A");
  assert.equal((await f.connect(a)).marks.get("plan"), "A");
  assert.equal((await f.connect(b)).marks.get("annotation"), "A");
  await f.stop();
  await f.policy({ generation: "second", envId: envB });
  await f.start();
  assert.notEqual((await negotiateRoom(room, envB)).instanceId, a.instanceId);
  await f.stop();
  const past = new Date(Date.now() - 40 * 86400_000);
  for (const doc of [a, b]) {
    const file = join(data, "scenes", `v2-${doc.instanceId}-${doc.documentId}.ydoc`);
    await utimes(file, past, past);
  }
  await utimes(join(data, "replays", fileId + ".replay.zip"), past, past);
  await rm(join(data, "room-policy.json"));
  await f.start();
  await f.stop();
  const activation = join(data, "active-generation");
  const first = await readFile(activation, "utf8");
  await f.start();
  assert.equal(await readFile(activation, "utf8"), first);
  assert.equal((await negotiateRoom(room, envA)).instanceId, a.instanceId);
  assert.equal((await negotiateRoom(room, envA, opts)).documentId, b.documentId);
  assert.equal((await f.disk(a)).marks.plan, "A");
  assert.equal((await f.disk(b)).marks.annotation, "A");
  assert.equal(await (await fetch(f.origin + url + "/" + fileId, { headers: headers(room) })).text(), body);
});

async function tableFixture(t, limits) {
  const f = await fixture(t, limits);
  globalThis.window = globalThis;
  const tables = [];
  t.after(() => {
    for (const table of tables) table.disconnect();
    delete globalThis.window;
  });
  async function member(room = f.room) {
    const binding = await negotiateRoom(room, envA);
    const client = await f.connect(binding);
    const table = new RoomTable(client.provider);
    tables.push(table);
    client.provider.on("sync", ready => ready ? table.connected() : table.disconnect());
    table.connected();
    await until(() => table.ready);
    return Object.assign(client, { table, room, binding });
  }
  return { ...f, origin: () => f.origin, member };
}

async function mapFixture(t, limits) {
  const f = await tableFixture(t, limits);
  const bytes = await readFile(new URL("fixtures/flat.synthetic.bamap", import.meta.url));
  const { id, slug } = await verifyMapPack(bytes);
  const signal = AbortSignal.timeout(timeout.timeout);
  const file = join(f.data, "scenes", "maps", id + ".bamap");
  const upload = (member, body = bytes) => uploadRoomMapPack(member, slug, body, signal);
  const select = member => member.table.change({ action: "map", map: slug, packId: id });
  const download = member => downloadRoomMapPack(member, slug, signal);
  const get = (member, ticket = member.table.mapTicket, room = member.room) =>
    fetch(f.origin() + "/ws/maps/" + room.id + "/" + id, {
      headers: { ...headers(room), "x-map-ticket": ticket, "if-none-match": '"' + id + '"' },
    });
  return { ...f, upload, download, select, get, bytes, slug, id, file };
}

test("地图要先验签并由原连接切图，密钥、讲解师、只读权限和版本均受检查", timeout, async t => {
  const f = await mapFixture(t);
  const host = await f.member(), guest = await f.member();
  await host.table.change({ action: "map", map: "black-coast" });
  await until(() => guest.table.activity.map === "black-coast");
  await assert.rejects(f.select(host), /重新上传/);
  await assert.rejects(host.table.change({ action: "map", map: f.slug }), /重新上传/);
  const bad = Buffer.from(f.bytes);
  bad[100] ^= 1;
  await assert.rejects(f.upload(host, bad), /签名/);
  await assert.rejects(readFile(f.file), { code: "ENOENT" });
  assert.equal(await f.upload(host), f.id);
  assert.equal((await f.get(guest)).status, 404);
  assert.equal(host.table.activity.map, "black-coast");
  await assert.rejects(f.select(guest), /重新上传/);
  await guest.table.change({ action: "map", map: "east" });
  await until(() => host.table.activity.map === "east");
  await assert.rejects(f.select(host), /重新上传/);
  host.command(1);
  await until(() => guest.lecture >= 0);
  await assert.rejects(f.upload(guest), /更换房间地图/);
  await f.upload(host);
  await f.select(host);
  await until(() => guest.table.activity.packId === f.id);
  assert.deepEqual(Buffer.from(await f.download(guest)), f.bytes);
  assert.equal(roomMapTransfer(guest), undefined);
  assert.equal((await f.get(guest)).status, 304);
  assert.equal((await f.get(guest, "bad")).status, 403);
  assert.equal((await f.get(guest, guest.table.mapTicket, { id: f.room.id, key: "0".repeat(32) })).status, 403);
  const key = randomBytes(16).toString("hex");
  const other = await f.member({ key, id: createHash("sha256").update(key).digest("hex").slice(0, 32) });
  assert.equal((await f.get(guest, guest.table.mapTicket, other.room)).status, 403);
  assert.equal((await f.get(other)).status, 404);
  await f.upload(other);
  await f.select(other);
  assert.deepEqual(await readdir(join(f.data, "scenes", "maps")), [f.id + ".bamap"]);
  assert.equal(Y.encodeStateAsUpdate(host.doc).length, 2);
  await f.policy({ readOnly: true });
  const reader = await f.member();
  assert.equal(reader.binding.permission, "read");
  assert.deepEqual(Buffer.from(await f.download(reader)), f.bytes);
  await assert.rejects(f.upload(reader), /更换房间地图/);
});

test("共享复盘保留规划底图，中途加入和重连后按快照取图，撤走后释放", timeout, async t => {
  const f = await mapFixture(t);
  const host = await f.member();
  await f.upload(host);
  await f.select(host);
  const replayUpload = await fetch(f.origin() + "/ws/replays/" + f.room.id, {
    method: "POST", headers: headers(f.room), body: "PK" + "0".repeat(64),
  });
  const { fileId } = await replayUpload.json();
  const replay = { replayId: randomUUID(), fileId, envId: envB, mapSlug: "black-coast", mapRevision: "a".repeat(16) };
  await f.connect(await negotiateRoom(f.room, envA, { instanceId: host.binding.instanceId, replay, create: true }));
  await host.table.change({ action: "start", replayId: replay.replayId, fileName: "room.zip" });
  const late = await f.member();
  assert.equal(late.table.activity.map, f.slug);
  assert.equal(late.table.activity.replay.mapSlug, replay.mapSlug);
  assert.deepEqual(Buffer.from(await f.download(late)), f.bytes);
  await assert.rejects(f.upload(host), /无法更换/);
  await assert.rejects(host.table.change({ action: "map", map: "east" }), /无法切换/);
  await host.table.change({ action: "end", replayId: replay.replayId });
  await until(() => !late.table.activity.replay);
  assert.equal(late.table.activity.packId, f.id);
  const old = late.table.mapTicket;
  late.provider.disconnect();
  await until(() => !late.table.ready);
  late.provider.connect();
  await until(() => late.table.ready);
  assert.notEqual(old, late.table.mapTicket);
  assert.equal((await f.get(late, old)).status, 403);
  assert.deepEqual(Buffer.from(await f.download(late)), f.bytes);
  await f.stop();
  const past = new Date(Date.now() - 3 * 86400_000);
  await utimes(f.file, past, past);
  await f.start();
  const restored = await f.member();
  assert.deepEqual(Buffer.from(await f.download(restored)), f.bytes);
  await restored.table.change({ action: "map", map: "black-coast" });
  assert.equal(restored.table.activity.packId, undefined);
  assert.equal((await f.get(restored)).status, 404);
  await f.stop();
  await f.start();
  await assert.rejects(readFile(f.file), { code: "ENOENT" });
});

test("房间地图存储满时不发布条目也不改变规划底图", timeout, async t => {
  const f = await mapFixture(t, { MAX_ROOM_MAP_STORAGE_BYTES: "100" });
  const host = await f.member();
  await assert.rejects(f.upload(host), /存储已满/);
  assert.equal(host.table.activity.revision, 0);
  assert.deepEqual(await readdir(join(f.data, "scenes", "maps")), []);
});

test("旧版成员可留在内置图，自制图拒绝不兼容的旧页面和旧连接重入", timeout, async t => {
  const f = await mapFixture(t);
  const host = await f.member();
  await host.table.change({ action: "map", map: "black-coast" });
  const old = { ...host.binding, protocols: host.binding.protocols.slice(0, 3) };
  const oldMember = await f.connect(old);
  await assert.rejects(f.upload(host), /刷新/);
  oldMember.provider.disconnect();
  await until(() => host.provider.awareness.getStates().size === 1);
  await f.upload(host);
  await f.select(host);
  await refused(old);
  const incompatible = await fetch(f.origin() + "/ws/v2/" + f.room.id, {
    method: "POST", headers: headers(f.room),
    body: JSON.stringify({ protocol: 2, format: 2, scope: "plan", envId: envA }),
  });
  assert.equal(incompatible.status, 409);
  assert.match((await incompatible.json()).error, /刷新/);
  const persisted = JSON.parse(await readFile(join(f.data, "scenes", f.room.id + ".initial.json"), "utf8"));
  assert.equal(persisted.activity.map, "black-coast");
  assert.deepEqual(persisted.activity.board, { slug: f.slug, id: f.id });
  await host.table.change({ action: "map", map: "black-coast" });
  await f.connect(old);
});

test("棋局按连接占座、拒绝抢座与过期请求，旧连接和其他房间不接收棋局", timeout, async t => {
  const f = await tableFixture(t);
  const a = await f.member(), b = await f.member();
  const key = randomBytes(16).toString("hex");
  const other = await f.member({ key, id: createHash("sha256").update(key).digest("hex").slice(0, 32) });
  const old = await f.connect(a.binding);
  const legacy = new RoomTable(old.provider);
  // 旧版 state 不声明棋局能力，返回的旧格式快照对新客户端同样可用。
  const enc = createEncoder();
  writeVarUint(enc, 6);
  writeVarString(enc, JSON.stringify({ action: "state" }));
  old.provider.ws.send(toUint8Array(enc));
  await until(() => legacy.ready);
  await assert.rejects(legacy.chess.act("white", "旧客户端"), /暂不支持/);
  const players = [a.table.chess, b.table.chess];
  const result = await Promise.allSettled(players.map(c => c.act("white", "棋手", 0)));
  assert.equal(result.filter(r => r.status === "fulfilled").length, 1);
  assert.match(result.find(r => r.status === "rejected").reason.message, /棋局已变化/);
  const w = players.find(c => c.state.you), spectator = players.find(c => !c.state.you);
  assert.equal(w.state.you, "w");
  assert.equal(spectator.state.white, "棋手");
  await assert.rejects(spectator.act("white", "棋手"), /已有棋手/);
  await assert.rejects(spectator.act("move", "e2e4"), /执白/);
  await assert.rejects(spectator.act("restart"), /执白/);
  await assert.rejects(w.act("black", "重复"), /先离座/);
  await w.act("move", "e2e4");
  await until(() => spectator.state.moves.length === 1);
  await assert.rejects(w.act("restart", undefined, 1), /棋局已变化/);
  await w.act("restart");
  assert.deepEqual(w.state.moves, []);
  await legacy.change({ action: "map", map: "north" });
  await until(() => a.table.activity.map === "north");
  assert.equal(legacy.chess.state, undefined);
  assert.deepEqual(other.table.chess.state, { revision: 0, moves: [] });
});

async function seatedPair(f) {
  const white = await f.member(), black = await f.member();
  const w = white.table.chess, b = black.table.chess;
  await w.act("white", "小白");
  await until(() => b.state.white);
  await b.act("black", "小黑");
  await until(() => w.state.black);
  const sync = () => until(() => w.state.revision === b.state.revision);
  async function play(moves) {
    for (const move of moves.split(" ")) {
      await (w.state.moves.length % 2 ? b : w).act("move", move);
      await sync();
      assert.equal(w.state.moves.at(-1), move);
    }
  }
  return { white, black, w, b, sync, play };
}

test("服务端按棋谱校验轮次、王车易位、吃过路兵、升变、将死与重复和棋", timeout, async t => {
  const f = await tableFixture(t);
  const { w, b, sync, play } = await seatedPair(f);
  await assert.rejects(b.act("move", "e7e5"), /等待对方/);
  for (const move of ["e1g1", "e2e4q", "e2e5", "e4", "0000", "e2e4 "])
    await assert.rejects(w.act("move", move), /规则|格式/);
  assert.deepEqual(w.state.moves, []);
  await play("e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1g1");
  await w.act("restart");
  await sync();
  assert.equal(b.state.restart, "w");
  assert.equal(b.state.moves.length, 7);
  await assert.rejects(w.act("restart"), /等待对方/);
  await b.act("restart");
  await sync();
  assert.equal(w.state.restart, undefined);
  assert.deepEqual(w.state.moves, []);
  await play("e2e4 a7a6 e4e5 d7d5");
  await b.act("restart");
  await sync();
  await play("e5d6");
  assert.equal(w.state.restart, undefined);
  await w.act("restart");
  await sync();
  await b.act("restart");
  await sync();
  await play("a2a4 h7h5 a4a5 h5h4 a5a6 h4h3 a6b7 h3g2");
  await assert.rejects(w.act("move", "b7a8"), /规则/);
  await play("b7a8n");
  await b.act("restart");
  await sync();
  await w.act("restart");
  await sync();
  await play("f2f3 e7e5 g2g4 d8h4");
  await assert.rejects(w.act("move", "h2h3"), /结束/);
  await b.act("restart");
  await sync();
  await play("g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8");
  await assert.rejects(w.act("move", "e2e4"), /结束/);
  await w.act("restart");
  await sync();
  assert.equal(b.state.moves.length, 0);
});

test("切图与复盘共享同一棋局，走子不动沙盘和时钟，迟到、离座、重连续下及只读", timeout, async t => {
  const f = await tableFixture(t);
  const { white, black, w, b, sync, play } = await seatedPair(f);
  await play("e2e4");
  await white.table.change({ action: "map", map: "black-coast" });
  const upload = await fetch(f.origin() + "/ws/replays/" + f.room.id, {
    method: "POST", headers: headers(f.room), body: "PK" + "0".repeat(64),
  });
  const { fileId } = await upload.json();
  const replay = { replayId: randomUUID(), fileId, envId: envB, mapSlug: "black-coast", mapRevision: "a".repeat(16) };
  const review = await f.connect(await negotiateRoom(f.room, envA, { instanceId: white.binding.instanceId, replay, create: true }));
  await white.table.change({ action: "start", replayId: replay.replayId, fileName: "review.zip" });
  await until(() => review.replay.has("updatedAt"));
  const late = await f.member(), watch = late.table.chess;
  assert.deepEqual(watch.state.moves, ["e2e4"]);
  assert.equal(watch.state.you, undefined);
  const activity = white.table.activity, undo = new Y.UndoManager(white.marks);
  const plan = Y.encodeStateAsUpdate(white.doc), timeline = Y.encodeStateAsUpdate(review.doc);
  let updates = 0, moves = 0;
  white.table.onChange = () => updates++;
  w.onChange = () => moves++;
  white.command(1);
  await until(() => black.lecture >= 0);
  await play("e7e5 g1f3");
  assert.equal(updates, 0);
  assert.equal(moves, 2);
  assert.equal(white.table.activity, activity);
  assert.equal(undo.undoStack.length, 0);
  assert.deepEqual(Y.encodeStateAsUpdate(white.doc), plan);
  assert.deepEqual(Y.encodeStateAsUpdate(review.doc), timeline);
  await white.table.change({ action: "end", replayId: replay.replayId });
  await until(() => !late.table.activity.replay);
  await w.act("restart");
  await sync();
  await b.act("leave");
  await until(() => !watch.state.black);
  assert.equal(watch.state.restart, undefined);
  await watch.act("black", "替补");
  await watch.act("move", "b8c6");
  await until(() => w.state.moves.length === 4);
  white.provider.disconnect();
  await until(() => !watch.state.white && !w.state);
  await assert.rejects(w.act("move", "f1b5"), /未连接/);
  white.provider.connect();
  await until(() => w.state?.moves.length === 4);
  assert.equal(w.state.you, undefined);
  await w.act("white", "小白");
  await play("f1b5");
  await f.policy({ readOnly: true });
  const reader = await f.member();
  assert.equal(reader.binding.permission, "read");
  assert.deepEqual(reader.table.chess.state.moves, ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"]);
  await assert.rejects(reader.table.chess.act("black", "只读"), /房间只读/);
});

// 模拟不经过 RoomBattle 的旧客户端、失效的异步帧及冒用身份的输入。
function sendTable(member, header, payload) {
  const enc = createEncoder();
  writeVarUint(enc, 6);
  writeVarString(enc, JSON.stringify(header));
  if (payload) writeUint8Array(enc, Buffer.from(payload));
  member.provider.ws.send(toUint8Array(enc));
}

test("推演自动同步全房，支持多人同侧与中途旁观，兼容旧端，不碰规划、活动、棋局及其他房间", timeout, async t => {
  const f = await tableFixture(t);
  const a = await f.member(), b = await f.member(), c = await f.member();
  const host = a.table.battle;
  assert.ok(host.supported);
  assert.equal(host.state, undefined);
  const legacy = await f.connect(a.binding);
  const old = new RoomTable(legacy.provider);
  sendTable(legacy, { action: "state", chess: 1, battle: 1 });
  await until(() => old.ready);
  assert.ok(!old.battle.supported);
  await assert.rejects(old.battle.start("旧版", "north"), /不支持/);
  const key = randomBytes(16).toString("hex");
  const other = await f.member({ key, id: createHash("sha256").update(key).digest("hex").slice(0, 32) });
  await assert.rejects(host.start("托管人", "north"), /规划/);
  await a.table.change({ action: "map", map: "north" });
  await until(() => c.table.activity.map === "north");
  await assert.rejects(host.start("托管人", "south"), /地图/);
  b.command(1);
  await until(() => a.lecture >= 0);
  await assert.rejects(host.start("托管人", "north"), /讲解/);
  b.command(2);
  await until(() => a.lecture === -1);
  const { activity, chess } = a.table;
  const previous = chess.state, plan = Y.encodeStateAsUpdate(a.doc);
  let updates = 0;
  a.table.onChange = () => updates++;
  await host.start("托管人", activity.map);
  await until(() => b.table.battle.state && c.table.battle.state);
  assert.equal(host.state.isHost, true);
  assert.equal(host.state.control, "all");
  assert.equal(host.state.hostClientId, a.provider.awareness.clientID);
  assert.equal(host.state.map, "north");
  const player = b.table.battle, teammate = c.table.battle;
  assert.equal(player.state.control, "watch");
  assert.equal(teammate.state.control, "watch");
  assert.equal(player.state.id, host.state.id);
  await assert.rejects(player.start("同名", "north"), /已在推演/);
  await Promise.all([player.setControl("B"), teammate.setControl("B")]);
  await until(() => host.state.controls[b.provider.awareness.clientID] === "B" &&
    host.state.controls[c.provider.awareness.clientID] === "B");
  assert.notEqual(player.state.sender, teammate.state.sender);
  await host.setControl("watch");
  assert.equal(host.state.isHost, true);
  const late = await f.member(), watch = late.table.battle;
  assert.equal(watch.state.control, "watch");
  assert.equal(watch.state.id, host.state.id);
  assert.equal(watch.state.hostClientId, a.provider.awareness.clientID);
  late.command(1);
  await assert.rejects(watch.leave(), /发起人/);
  assert.equal(late.lecture, -1, "托管期间不能另开讲解");
  assert.equal(other.table.battle.state, undefined);
  assert.equal(old.battle.state, undefined);

  const frames = [[], [], []], orders = [], stray = [];
  for (const battle of [host, player, teammate, watch, other.table.battle]) {
    battle.onFrame = battle.onOrder = value => stray.push(value);
  }
  host.onOrder = (...args) => orders.push(args);
  [player, teammate, watch].forEach((battle, i) => { battle.onFrame = value => frames[i].push(value); });
  const packet = { action: "relay", battleId: host.state.id, revision: activity.revision };
  const frame = { ...packet, kind: "frame" }, order = { ...packet, kind: "order" };
  sendTable(late, frame, "1");
  sendTable(b, frame, "2");
  sendTable(a, order, "3");
  sendTable(legacy, order, "4");
  sendTable(a, { ...frame, revision: 0 }, "5");
  sendTable(a, frame, JSON.stringify("x".repeat(MAX_FRAME)));
  sendTable(b, order, JSON.stringify("x".repeat(MAX_ORDER)));
  sendTable(late, { ...order, control: "all", sender: player.state.sender }, "6");
  // 中继仅重建受信任的路由头，不能把对方控制消息或伪造时钟塞进房间。
  sendTable(a, { ...frame, battle: null, activity: { revision: 90 }, pong: 1, id: 8 }, '{"tick":1}');
  await until(() => frames.every(list => list.length >= 1));
  assert.ok(host.frame("x".repeat(MAX_FRAME - 2)));
  sendTable(b, { ...order, control: "all", sender: teammate.state.sender }, '{"point":[20,50]}');
  const batch = { kind: "reinforce", request: "batch1", point: [40, 50],
    purchases: Array(72).fill({ unitId: 374, mods: { 456: 1643, 457: 2006, 458: 1655, 459: 1660, 460: 1662 } }) };
  assert.ok(Buffer.byteLength(JSON.stringify(batch)) > 4096);
  player.order(batch);
  await until(() => frames.every(list => list.length >= 2));
  await until(() => orders.length >= 2);
  for (const list of frames) {
    assert.equal(list.length, 2);
    assert.deepEqual(list[0], { tick: 1 });
    assert.equal(list[1].length, MAX_FRAME - 2);
  }
  assert.deepEqual(orders, [[{ point: [20, 50] }, "B", player.state.sender], [batch, "B", player.state.sender]]);
  assert.equal(b.table.activity.revision, activity.revision);
  assert.equal(a.table.activity, activity);
  assert.equal(chess.state, previous);
  assert.equal(updates, 0);
  assert.deepEqual(Y.encodeStateAsUpdate(a.doc), plan);
  assert.deepEqual(stray, []);
  assert.equal(watch.order({}), false);

  await player.setControl("watch");
  sendTable(b, order, "7");
  await teammate.setControl("all");
  teammate.order("双方");
  await until(() => orders.length >= 3);
  assert.deepEqual(orders[2], ["双方", "all", teammate.state.sender]);
  await host.leave();
  await until(() => !player.state && !watch.state && !teammate.state);
  assert.equal(orders.length, 3);
  assert.equal(old.battle.supported, false);
  assert.equal(a.table.activity, activity);
});

test("公开大厅仅展示本协议的推演状态，成员控制权跟随连接而非请求中的编号", timeout, async t => {
  const f = await tableFixture(t);
  const a = await f.member(), b = await f.member();
  await a.table.change({ action: "map", map: "north" });
  await until(() => b.table.activity.map === "north");
  const lobby = f.origin() + "/ws/lobby";
  const list = async (versioned = true) => (await (await fetch(lobby + (versioned ? "?protocol=2" : ""))).json()).rooms;
  await a.table.battle.start("同名", "north");
  assert.deepEqual(await list(), [], "私密房间不出现在公开大厅");
  await fetch(lobby, { method: "POST", body: JSON.stringify({ key: f.room.key, title: "公开战局" }) });
  const [room] = await list();
  assert.equal(room.battle, "drill");
  assert.deepEqual(Object.keys(room).sort(), ["battle","builtin","id","key","online","replay","title","updatedAt"]);
  assert.equal((await list(false))[0].battle, undefined);
  const host = a.table.battle;
  sendTable(b, { action: "battle", op: "control", control: "B", battleId: host.state.id,
    revision: a.table.activity.revision, clientId: a.provider.awareness.clientID });
  await until(() => host.state.controls[b.provider.awareness.clientID] === "B");
  assert.equal(host.state.controls[a.provider.awareness.clientID], "all");
  assert.equal((await list())[0].battle, "drill");
  b.provider.disconnect();
  await until(() => !host.state.controls[b.provider.awareness.clientID]);
  assert.equal((await list())[0].battle, "drill");
  await host.leave();
  assert.equal((await list())[0].battle, undefined);
});

test("托管断线、切图及复盘结束本局，成员重连自动旁观，签名地图、版本及只读权限沿用规划", timeout, async t => {
  const f = await mapFixture(t);
  const a = await f.member(), b = await f.member(), host = a.table.battle, guest = b.table.battle;
  await f.upload(a);
  await f.select(a);
  await host.start("托管", f.slug);
  await until(() => guest.state?.map === f.slug);
  await guest.setControl("B");
  const first = guest.state;
  await until(() => host.state.controls[b.provider.awareness.clientID] === "B");
  let changes = 0;
  guest.onChange = () => changes++;
  b.provider.disconnect();
  await until(() => !host.state.controls[b.provider.awareness.clientID] && !guest.supported);
  assert.equal(guest.state, undefined);
  b.provider.connect();
  await until(() => guest.state?.id === first.id);
  assert.equal(changes, 2);
  assert.equal(guest.state.control, "watch");
  const resumed = [];
  guest.onFrame = x => resumed.push(x);
  host.frame(37);
  await until(() => resumed[0] === 37);
  await guest.setControl("B");
  assert.notEqual(guest.state.sender, first.sender);
  await a.table.change({ action: "map", map: "north" });
  await until(() => b.table.activity.map === "north");
  assert.equal(host.state, undefined);
  assert.equal(guest.state, undefined);
  await host.start("托管", "north");
  assert.notEqual(host.state.id, first.id);
  const res = await fetch(f.origin() + "/ws/replays/" + f.room.id, {
    method: "POST", headers: headers(f.room), body: "PK" + "0".repeat(64),
  });
  const { fileId } = await res.json();
  const replay = { replayId: randomUUID(), fileId, envId: envB, mapSlug: "north", mapRevision: "a".repeat(16) };
  await f.connect(await negotiateRoom(f.room, envA, { instanceId: a.binding.instanceId, replay, create: true }));
  await a.table.change({ action: "start", replayId: replay.replayId, fileName: "room.zip" });
  assert.equal(host.state, undefined);
  await assert.rejects(host.start("托管", "north"), /规划/);
  await a.table.change({ action: "end", replayId: replay.replayId });
  await host.start("托管", "north");
  await until(() => guest.state && !b.table.activity.replay);
  await guest.setControl("B");
  a.provider.disconnect();
  await until(() => !guest.state);
  assert.ok(guest.supported);
  await f.policy({ readOnly: true });
  const reader = await f.member();
  await assert.rejects(reader.table.battle.start("只读", "north"), /只读/);
});

test("部署时单包限额不足以接收托管帧，客户端只开放常规桌面功能", timeout, async t => {
  const f = await tableFixture(t, { MAX_MESSAGE_BYTES: 65536 });
  const member = await f.member();
  assert.ok(!member.table.battle.supported);
  await assert.rejects(member.table.battle.start("玩家", "map"), /不支持/);
  await member.table.change({ action: "map", map: "north" });
  assert.equal(member.table.activity.map, "north");
});
