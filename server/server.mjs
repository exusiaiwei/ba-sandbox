// 断箭沙盘的房间同步服务：y-websocket 协议（文档同步 + 在线状态），房间数据存盘。
//
// 房间认证：房间链接里带一个随机密钥 key（只在网址 # 后面，不会发到服务器日志）。
//   客户端连接 ws://…/ws/<roomId>，roomId = sha256(key) 的前 32 个十六进制字符；
//   key 放在 WebSocket 子协议里（Sec-WebSocket-Protocol: ba-sandbox, k<key>），服务器校验 sha256(key) 是否等于 roomId。
//   所以访问日志里只有 roomId，拿到它也进不了房间。
// 限额（环境变量可调）：房间总数、单房间连接数、总连接数、单条消息大小、单房间数据大小（超过后只读）。
// 存盘：DATA_DIR/<roomId>.ydoc，改动后 2 秒写一次，人走光 60 秒后从内存卸载；超过 ROOM_TTL_DAYS 天没人用的房间删除。
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";

const env = (k, d) => (process.env[k] !== undefined ? Number(process.env[k]) : d);
const PORT = env("PORT", 1234);
const DATA_DIR = process.env.DATA_DIR || "./data";
const MAX_ROOMS = env("MAX_ROOMS", 500);
const MAX_CONN_PER_ROOM = env("MAX_CONN_PER_ROOM", 20);
const MAX_CONN_TOTAL = env("MAX_CONN_TOTAL", 300);
const MAX_MESSAGE_BYTES = env("MAX_MESSAGE_BYTES", 1 << 20);
const MAX_ROOM_BYTES = env("MAX_ROOM_BYTES", 4 << 20);
const ROOM_TTL_DAYS = env("ROOM_TTL_DAYS", 30);

const MSG_SYNC = 0, MSG_AWARENESS = 1;
const ROOM_RE = /^\/ws\/([0-9a-f]{32})$/;

fs.mkdirSync(DATA_DIR, { recursive: true });
const log = (...a) => console.log(new Date().toISOString(), ...a);

/** @type {Map<string, Room>} */
const rooms = new Map();
let connections = 0;

const roomFile = (id) => path.join(DATA_DIR, `${id}.ydoc`);
const storedRooms = () => fs.readdirSync(DATA_DIR).filter((f) => f.endsWith(".ydoc")).length;

class Room {
  constructor(id) {
    this.id = id;
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);
    /** @type {Map<import("ws").WebSocket, Set<number>>} */
    this.conns = new Map();
    this.readonly = false;
    this.saveTimer = null;
    this.unloadTimer = null;
    const f = roomFile(id);
    if (fs.existsSync(f)) {
      Y.applyUpdate(this.doc, fs.readFileSync(f));
      fs.utimesSync(f, new Date(), new Date());
    }
    this.checkSize();
    this.doc.on("update", (update) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.broadcast(encoding.toUint8Array(enc));
      this.scheduleSave();
    });
    this.awareness.on("update", ({ added, updated, removed }, origin) => {
      const changed = added.concat(updated, removed);
      const ids = this.conns.get(origin);
      if (ids) {
        for (const c of added) ids.add(c);
        for (const c of removed) ids.delete(c);
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
      this.broadcast(encoding.toUint8Array(enc));
    });
  }

  checkSize() {
    const n = Y.encodeStateAsUpdate(this.doc).length;
    if (n > MAX_ROOM_BYTES && !this.readonly) {
      this.readonly = true;
      log(`房间 ${this.id} 超过 ${MAX_ROOM_BYTES} 字节（${n}），转为只读`);
    }
    return n;
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 2000);
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const f = roomFile(this.id);
    fs.writeFileSync(`${f}.tmp`, Y.encodeStateAsUpdate(this.doc));
    fs.renameSync(`${f}.tmp`, f);
    this.checkSize();
  }

  broadcast(msg) {
    for (const ws of this.conns.keys()) send(ws, msg);
  }

  join(ws) {
    clearTimeout(this.unloadTimer);
    this.conns.set(ws, new Set());
    // 同步第 1 步 + 当前在线状态
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, this.doc);
    send(ws, encoding.toUint8Array(enc));
    const states = [...this.awareness.getStates().keys()];
    if (states.length) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MSG_AWARENESS);
      encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(this.awareness, states));
      send(ws, encoding.toUint8Array(a));
    }
  }

  message(ws, data) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      // 只读房间：只回应对方的同步请求（第 1 步），不接受写入（第 2 步 / 更新）
      if (this.readonly && decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.readSyncMessage(dec, enc, this.doc, ws);
      if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), ws);
    }
  }

  leave(ws) {
    const ids = this.conns.get(ws);
    this.conns.delete(ws);
    if (ids?.size) awarenessProtocol.removeAwarenessStates(this.awareness, [...ids], null);
    if (this.conns.size === 0) {
      this.unloadTimer = setTimeout(() => {
        if (this.conns.size) return;
        if (this.saveTimer) this.save();
        this.doc.destroy();
        rooms.delete(this.id);
      }, 60_000);
    }
  }
}

function send(ws, msg) {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(msg, (err) => err && ws.close());
}

function cleanup() {
  const cutoff = Date.now() - ROOM_TTL_DAYS * 86400_000;
  let n = 0;
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!f.endsWith(".ydoc")) continue;
    const id = f.slice(0, -5);
    if (rooms.has(id)) continue;
    const p = path.join(DATA_DIR, f);
    if (fs.statSync(p).mtimeMs < cutoff) {
      fs.unlinkSync(p);
      n++;
    }
  }
  if (n) log(`清理了 ${n} 个超过 ${ROOM_TTL_DAYS} 天没用的房间`);
}

const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/ws/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, activeRooms: rooms.size, storedRooms: storedRooms(), connections }));
    return;
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_MESSAGE_BYTES,
  // 回选我们的子协议名（密钥那一项只用来校验，不回显）
  handleProtocols: (protocols) => (protocols.has("ba-sandbox") ? "ba-sandbox" : false),
});

server.on("upgrade", (req, socket, head) => {
  const m = ROOM_RE.exec((req.url || "").split("?")[0]);
  const reject = (code, why) => {
    socket.write(`HTTP/1.1 ${code} ${why}\r\n\r\n`);
    socket.destroy();
  };
  if (!m) return reject(404, "Not Found");
  const id = m[1];
  const protos = String(req.headers["sec-websocket-protocol"] || "").split(",").map((s) => s.trim());
  const key = protos.find((p) => p.startsWith("k"))?.slice(1) || "";
  if (!/^[0-9a-f]{32,64}$/.test(key) || crypto.createHash("sha256").update(key).digest("hex").slice(0, 32) !== id)
    return reject(403, "Forbidden");
  if (connections >= MAX_CONN_TOTAL) return reject(503, "Too Many Connections");
  let room = rooms.get(id);
  if (!room) {
    if (!fs.existsSync(roomFile(id)) && storedRooms() >= MAX_ROOMS) return reject(503, "Too Many Rooms");
    room = new Room(id);
    rooms.set(id, room);
  }
  if (room.conns.size >= MAX_CONN_PER_ROOM) return reject(503, "Room Full");
  wss.handleUpgrade(req, socket, head, (ws) => {
    connections++;
    ws.binaryType = "arraybuffer";
    let alive = true;
    ws.on("pong", () => (alive = true));
    const ping = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 30_000);
    ws.on("message", (data) => {
      try {
        room.message(ws, new Uint8Array(data));
      } catch (e) {
        log(`房间 ${id} 消息处理出错`, e.message);
        ws.close();
      }
    });
    ws.on("close", () => {
      clearInterval(ping);
      connections--;
      room.leave(ws);
    });
    room.join(ws);
  });
});

cleanup();
setInterval(cleanup, 86400_000);
const shutdown = () => {
  for (const r of rooms.values()) if (r.saveTimer) r.save();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
server.listen(PORT, () => log(`同步服务已启动：端口 ${PORT}，数据目录 ${path.resolve(DATA_DIR)}`));
