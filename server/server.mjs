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
const MAX_REPLAY_BYTES = env("MAX_REPLAY_BYTES", 64 << 20);
const MAX_PUBLIC_ROOMS = env("MAX_PUBLIC_ROOMS", 50);
const ROOM_TTL_DAYS = env("ROOM_TTL_DAYS", 30);
const DEFAULT_ROOM_TITLES = (process.env.DEFAULT_ROOMS ?? "战术复盘室 1,战术复盘室 2,开黑大厅")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// y-websocket 扩展帧 4。客户端请求 0 查询、1 开始、2 结束。服务端返回 0 或讲解师 clientID + 1。
const MSG_SYNC = 0, MSG_AWARENESS = 1, MSG_LECTURE = 4, MSG_CHAT = 5;

function chatFrame(event) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_CHAT);
  encoding.writeVarString(enc, JSON.stringify(event));
  return encoding.toUint8Array(enc);
}
const ROOM_RE = /^\/ws\/([0-9a-f]{32})$/;
const REPLAY_POST_RE = /^\/ws\/replays\/([0-9a-f]{32})$/;
const REPLAY_GET_RE = /^\/ws\/replays\/([0-9a-f]{32})\/([0-9a-f]{32})$/;
const REPLAY_DIR = path.join(DATA_DIR, "replays");
const LOBBY_FILE = path.join(DATA_DIR, "lobby.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(REPLAY_DIR, { recursive: true });
const log = (...a) => console.log(new Date().toISOString(), ...a);

const sha256Hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const verifyRoomKey = (id, key) => /^[0-9a-f]{32,64}$/.test(key) && sha256Hex(key).slice(0, 32) === id;

// 默认常驻房间（重启后密钥稳定，不会被 TTL 清理）
const BUILTIN_ROOMS = DEFAULT_ROOM_TITLES.map((title) => {
  const key = sha256Hex(`ba-sandbox:default-room:${title}`).slice(0, 32);
  const id = sha256Hex(key).slice(0, 32);
  return { id, key, title, builtin: true };
});
const BUILTIN_IDS = new Set(BUILTIN_ROOMS.map((r) => r.id));

/** @type {Map<string, { id: string; key: string; title: string; createdAt: number; updatedAt: number }>} */
const publicLobby = new Map();
function loadLobby() {
  try {
    if (!fs.existsSync(LOBBY_FILE)) return;
    const arr = JSON.parse(fs.readFileSync(LOBBY_FILE, "utf8"));
    if (!Array.isArray(arr)) return;
    for (const r of arr) {
      if (r && typeof r.id === "string" && typeof r.key === "string" && typeof r.title === "string" && verifyRoomKey(r.id, r.key) && !BUILTIN_IDS.has(r.id)) {
        publicLobby.set(r.id, {
          id: r.id,
          key: r.key,
          title: r.title.slice(0, 28),
          createdAt: Number(r.createdAt) || Date.now(),
          updatedAt: Number(r.updatedAt) || Date.now(),
        });
      }
    }
  } catch (e) {
    log("读取 lobby.json 失败:", e.message);
  }
}
function saveLobby() {
  const arr = [...publicLobby.values()];
  fs.writeFileSync(`${LOBBY_FILE}.tmp`, JSON.stringify(arr, null, 2));
  fs.renameSync(`${LOBBY_FILE}.tmp`, LOBBY_FILE);
}
loadLobby();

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
    // 讲解席位只跟随当前连接，不写进 ydoc 或 IndexedDB。
    this.lecturer = null;
    // 临时聊天独立于标绘和回放。只在内存保留最近 50 条，最后一人离开即清空。
    this.chat = [];
    this.chatSequence = 0;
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
        // 重连的成员有旧时钟，awareness 会报告 updated 而非 added。
        for (const c of updated) {
          if (!ids.has(c) && ![...this.conns.values()].some(other => other.has(c))) ids.add(c);
        }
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

  sendLectureState() {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_LECTURE);
    encoding.writeVarUint(enc, this.lecturer ? this.lecturer.id + 1 : 0);
    const msg = encoding.toUint8Array(enc);
    for (const ws of this.conns.keys()) if (ws.lectureClient) send(ws, msg);
  }

  receiveChat(ws, dec, size) {
    // 0 订阅，1 发言。旧客户端不会收到不认识的扩展帧。
    const action = decoding.readVarUint(dec);
    if (action === 0 && !ws.chatTimes) {
      ws.chatTimes = [];
      send(ws, chatFrame({ history: this.chat }));
      return;
    }
    if (action !== 1 || !ws.chatTimes) return;
    const reject = (error) => send(ws, chatFrame({ error }));
    if (size > 1024) return reject("消息太长了，最多 200 字");
    const second = decoding.readVarUint(dec);
    const text = decoding.readVarString(dec).trim();
    if (!text || text.length > 200) return reject("请输入 1 到 200 字");
    const id = this.conns.get(ws)?.values().next().value;
    const user = this.awareness.getStates().get(id)?.user;
    if (!user || typeof user.name !== "string") return reject("正在同步成员信息，请稍后再发");
    const now = Date.now();
    ws.chatTimes = ws.chatTimes.filter(t => now - t < 4000);
    if (ws.chatTimes.length >= 5) return reject("发得太快了，稍等几秒再发");
    ws.chatTimes.push(now);
    const message = {
      seq: ++this.chatSequence, id, text, at: now,
      name: user.name.trim().slice(0, 16) || "队员",
      color: typeof user.color === "string" && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#d7d9d3",
      lecturer: this.lecturer?.ws === ws,
      replay: second > 0 && second <= 86401 && this.doc.getMap("replay").get("fileId") ? second - 1 : null,
    };
    this.chat.push(message);
    if (this.chat.length > 50) this.chat.shift();
    const frame = chatFrame({ message });
    for (const peer of this.conns.keys()) if (peer.chatTimes) send(peer, frame);
  }

  message(ws, data) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      // 只读房间：只回应对方的同步请求（第 1 步），不接受写入（第 2 步 / 更新）
      if (this.readonly && decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      const read = () => syncProtocol.readSyncMessage(dec, enc, this.doc, ws);
      if (this.lecturer && this.lecturer.ws !== ws && decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1) {
        // 兼容旧客户端及重连时积压的更新。标绘照常合并，时间轴在同一事务内恢复，避免广播中间状态。
        const replay = this.doc.getMap("replay");
        const before = new Map(replay);
        this.doc.transact(() => {
          read();
          for (const key of replay.keys()) if (!before.has(key)) replay.delete(key);
          for (const [key, value] of before) {
            if (!replay.has(key) || replay.get(key) !== value) replay.set(key, value);
          }
        }, ws);
      } else read();
      if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc));
    } else if (type === MSG_CHAT) {
      this.receiveChat(ws, dec, data.length);
    } else if (type === MSG_LECTURE) {
      ws.lectureClient = true;
      const action = decoding.readVarUint(dec);
      if (action === 1 && !this.lecturer && !this.readonly) {
        const id = this.conns.get(ws)?.values().next().value;
        if (id !== undefined) this.lecturer = { ws, id };
      } else if (action === 2 && this.lecturer?.ws === ws) {
        this.lecturer = null;
      }
      this.sendLectureState();
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), ws);
    }
  }

  leave(ws) {
    const ids = this.conns.get(ws);
    this.conns.delete(ws);
    if (this.lecturer?.ws === ws) {
      this.lecturer = null;
      this.sendLectureState();
    }
    if (ids?.size) awarenessProtocol.removeAwarenessStates(this.awareness, [...ids], null);
    if (this.conns.size === 0) {
      this.chat.length = 0;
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
    if (rooms.has(id) || BUILTIN_IDS.has(id)) continue;
    const p = path.join(DATA_DIR, f);
    if (fs.statSync(p).mtimeMs < cutoff) {
      fs.unlinkSync(p);
      if (publicLobby.delete(id)) saveLobby();
      n++;
    }
  }
  let rn = 0;
  for (const f of fs.readdirSync(REPLAY_DIR)) {
    if (!f.endsWith(".replay.zip")) continue;
    const p = path.join(REPLAY_DIR, f);
    if (fs.statSync(p).mtimeMs < cutoff) {
      fs.unlinkSync(p);
      rn++;
    }
  }
  if (n || rn) log(`清理了 ${n} 个过期房间、${rn} 个过期回放`);
}

function sendJson(res, code, body) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function roomSummary(meta) {
  const active = rooms.get(meta.id);
  const online = active ? active.conns.size : 0;
  let replay = null;
  if (active) {
    const rm = active.doc.getMap("replay");
    const fid = rm.get("fileId");
    if (typeof fid === "string" && fid) {
      replay = {
        fightId: rm.get("fightId") || "",
        mapSlug: rm.get("mapSlug") || "",
        fileName: rm.get("fileName") || "",
        playing: Boolean(rm.get("playing")),
      };
    }
  }
  let updatedAt = meta.updatedAt || 0;
  const f = roomFile(meta.id);
  if (fs.existsSync(f)) {
    try { updatedAt = Math.max(updatedAt, fs.statSync(f).mtimeMs); } catch { /* ignore */ }
  }
  return { id: meta.id, key: meta.key, title: meta.title, builtin: !!meta.builtin, online, replay, updatedAt };
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "").split("?")[0];
  if (urlPath === "/health" || urlPath === "/ws/health") {
    return sendJson(res, 200, { ok: true, activeRooms: rooms.size, storedRooms: storedRooms(), connections });
  }

  // 公开房间大厅列表
  if (urlPath === "/ws/lobby" && req.method === "GET") {
    const list = [
      ...BUILTIN_ROOMS.map((r) => roomSummary(r)),
      ...[...publicLobby.values()]
        .map((r) => roomSummary(r))
        .sort((a, b) => b.online - a.online || b.updatedAt - a.updatedAt),
    ];
    return sendJson(res, 200, { rooms: list });
  }

  // 创建/登记公开房间到大厅
  if (urlPath === "/ws/lobby" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const title = String(body.title ?? "").trim().slice(0, 28) || `公开房间 ${publicLobby.size + 1}`;
      let key = typeof body.key === "string" ? body.key.trim().toLowerCase() : "";
      if (!/^[0-9a-f]{32}$/.test(key)) key = crypto.randomBytes(16).toString("hex");
      const id = sha256Hex(key).slice(0, 32);
      if (!BUILTIN_IDS.has(id)) {
        if (!publicLobby.has(id) && publicLobby.size >= MAX_PUBLIC_ROOMS) {
          // 淘汰最久不活跃且无人的公开房
          const victim = [...publicLobby.values()]
            .filter((r) => !(rooms.get(r.id)?.conns.size))
            .sort((a, b) => a.updatedAt - b.updatedAt)[0];
          if (victim) publicLobby.delete(victim.id);
          else return sendJson(res, 503, { error: "公开房间数量已达上限" });
        }
        const now = Date.now();
        const prev = publicLobby.get(id);
        publicLobby.set(id, { id, key, title, createdAt: prev?.createdAt ?? now, updatedAt: now });
        saveLobby();
      }
      return sendJson(res, 200, { id, key, title });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // 上传房间共享回放 .replay.zip（校验 X-Room-Key，按内容哈希去重存盘）
  const pm = REPLAY_POST_RE.exec(urlPath);
  if (pm && req.method === "POST") {
    const id = pm[1];
    const key = String(req.headers["x-room-key"] || "").trim().toLowerCase();
    if (!verifyRoomKey(id, key)) return sendJson(res, 403, { error: "Forbidden" });
    const tmp = path.join(REPLAY_DIR, `upload-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.tmp`);
    const ws = fs.createWriteStream(tmp);
    const hash = crypto.createHash("sha256");
    let size = 0;
    let first4 = Buffer.alloc(0);
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_REPLAY_BYTES) {
        aborted = true;
        ws.destroy();
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        sendJson(res, 413, { error: `回放文件超过上限（${Math.round(MAX_REPLAY_BYTES / 1048576)} MB）` });
        req.destroy();
        return;
      }
      if (first4.length < 4) first4 = Buffer.concat([first4, chunk]).subarray(0, 4);
      hash.update(chunk);
      if (!ws.write(chunk)) req.pause();
    });
    ws.on("drain", () => { if (!aborted) req.resume(); });
    req.on("end", () => {
      if (aborted) return;
      ws.end(() => {
        if (size < 30 || first4[0] !== 0x50 || first4[1] !== 0x4b) {
          try { fs.unlinkSync(tmp); } catch { /* ignore */ }
          return sendJson(res, 400, { error: "不是有效的 .replay.zip 压缩文件" });
        }
        const fileId = hash.digest("hex").slice(0, 32);
        const dest = path.join(REPLAY_DIR, `${fileId}.replay.zip`);
        if (fs.existsSync(dest)) {
          try { fs.unlinkSync(tmp); } catch { /* ignore */ }
          try { fs.utimesSync(dest, new Date(), new Date()); } catch { /* ignore */ }
        } else {
          fs.renameSync(tmp, dest);
        }
        const pub = publicLobby.get(id);
        if (pub) { pub.updatedAt = Date.now(); saveLobby(); }
        log(`房间 ${id} 上传回放 ${fileId}（${(size / 1048576).toFixed(1)} MB）`);
        sendJson(res, 200, { fileId, size });
      });
    });
    req.on("error", () => {
      aborted = true;
      ws.destroy();
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    });
    return;
  }

  // 下载房间共享回放 .replay.zip
  const gm = REPLAY_GET_RE.exec(urlPath);
  if (gm && req.method === "GET") {
    const [, id, fileId] = gm;
    const key = String(req.headers["x-room-key"] || "").trim().toLowerCase();
    if (!verifyRoomKey(id, key)) return sendJson(res, 403, { error: "Forbidden" });
    const fp = path.join(REPLAY_DIR, `${fileId}.replay.zip`);
    if (!fs.existsSync(fp)) return sendJson(res, 404, { error: "回放文件不存在或已过期" });
    try { fs.utimesSync(fp, new Date(), new Date()); } catch { /* ignore */ }
    // 每次先校验房间密钥和文件是否还在，再按内容哈希复用浏览器中的 ZIP。
    const etag = `"${fileId}"`;
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader("ETag", etag);
    if (req.headers["if-none-match"] === etag) return res.writeHead(304).end();
    const st = fs.statSync(fp);
    res.writeHead(200, {
      "content-type": "application/zip",
      "content-length": String(st.size),
    });
    fs.createReadStream(fp).pipe(res);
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
  if (!verifyRoomKey(id, key))
    return reject(403, "Forbidden");
  const pub = publicLobby.get(id);
  if (pub) { pub.updatedAt = Date.now(); saveLobby(); }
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
server.listen(PORT, process.env.SYNC_HOST, () => log(`同步服务已启动：端口 ${server.address().port}，数据目录 ${path.resolve(DATA_DIR)}`));
