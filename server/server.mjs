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
import { RoomDirectory, storageId } from "./room-directory.mjs";
import { RoomMaps, sendRoomFile } from "./room-files.mjs";
import { MAX_FRAME, RoomBattle } from "./room-battle.mjs";
import { RoomChess } from "./room-chess.mjs";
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
const MSG_SYNC = 0, MSG_AWARENESS = 1, MSG_LECTURE = 4, MSG_CHAT = 5, MSG_TABLE = 6;

// 存盘保留上一张内置底图，旧服务回滚时仍能打开规划。仅向支持签名包的会话投影新底图。
function tableState({ board, ...activity }) {
  return board ? { ...activity, map: board.slug, packId: board.id } : activity;
}

function jsonFrame(event, type = MSG_CHAT, payload) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, type);
  encoding.writeVarString(enc, JSON.stringify(event));
  if (payload) encoding.writeUint8Array(enc, payload);
  return encoding.toUint8Array(enc);
}
const ROOM_RE = /^\/ws\/([0-9a-f]{32})$/;
const NEGOTIATE_RE = /^\/ws\/v2\/([0-9a-f]{32})$/;
const SCENE_RE = /^\/ws\/v2\/([0-9a-f]{32})\/([0-9a-f]{32})\/([0-9a-f]{32})$/;
const MAP_RE = /^\/ws\/maps\/([0-9a-f]{32})(?:\/([0-9a-f]{64}))?$/;
const REPLAY_POST_RE = /^\/ws\/replays\/([0-9a-f]{32})$/;
const REPLAY_GET_RE = /^\/ws\/replays\/([0-9a-f]{32})\/([0-9a-f]{32})$/;
const REPLAY_DIR = path.join(DATA_DIR, "replays");
const LOBBY_FILE = path.join(DATA_DIR, "lobby.json");
const LOBBY_SNAPSHOT = path.join(DATA_DIR, "scenes", "public-lobby");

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
function loadLobby(file, retained) {
  try {
    if (!fs.existsSync(file)) return;
    const arr = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(arr)) return;
    for (const r of arr) {
      if (r && typeof r.id === "string" && typeof r.key === "string" && typeof r.title === "string" && verifyRoomKey(r.id, r.key) && !BUILTIN_IDS.has(r.id)) {
        // 旧服务可能按过期的旧文档移除公开入口。只补回仍有新版记录的公开房，不覆盖新登记。
        if (retained && (!retained.has(r.id) || publicLobby.has(r.id) || publicLobby.size >= MAX_PUBLIC_ROOMS)) continue;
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
function writeLobby(file) {
  fs.writeFileSync(file + ".tmp", JSON.stringify([...publicLobby.values()], null, 2), { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}
function saveLobby() {
  writeLobby(LOBBY_FILE);
  writeLobby(LOBBY_SNAPSHOT);
}
loadLobby(LOBBY_FILE);

/** @type {Map<string, Room>} */
const rooms = new Map();
let connections = 0;

const roomFile = (id) => path.join(DATA_DIR, id.startsWith("v2-") ? "scenes" : "", `${id}.ydoc`);
const storedRooms = () => directory.count + fs.readdirSync(DATA_DIR).filter((f) => f.endsWith(".ydoc")).length;
const directory = new RoomDirectory(DATA_DIR, () => storedRooms() < MAX_ROOMS, (id) =>
  rooms.get(id)?.readonly ?? (fs.statSync(roomFile(id), { throwIfNoEntry: false })?.size > MAX_ROOM_BYTES));

const roomMaps = new RoomMaps(directory, rooms, env("MAX_ROOM_MAP_STORAGE_BYTES", 2 * 1024 ** 3));

class Room {
  constructor(id, replay, roomId) {
    this.roomId = roomId;
    this.managed = !!replay && directory.current(roomId)?.activity?.replay?.replayId === replay.replayId;
    this.id = id;
    this.scoped = id.startsWith("v2-");
    this.replay = replay;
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
      // 连续编辑会一直推迟存盘，不能等 save 才限流。接近上限时才重新编码整份文档。
      this.sizeEstimate += update.byteLength;
      if (this.sizeEstimate > MAX_ROOM_BYTES && !this.readonly) this.checkSize();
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
    const n = this.sizeEstimate = Y.encodeStateAsUpdate(this.doc).length;
    if (n > MAX_ROOM_BYTES && !this.readonly) {
      this.readonly = true;
      this.closeWriters();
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
    if (action === 0) {
      // 重复订阅保留这条连接的发言限频记录。
      ws.chatTimes ??= [];
      send(ws, jsonFrame({ history: this.chat }));
      return;
    }
    if (action !== 1 || !ws.chatTimes) return;
    const reject = (error) => send(ws, jsonFrame({ error }));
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
      replay: second > 0 && second <= 86401 && (this.doc.getMap("replay").get("fileId") || (this.scoped && directory.current(this.roomId)?.activity?.replay)) ? second - 1 : null,
    };
    this.chat.push(message);
    if (this.chat.length > 50) this.chat.shift();
    const frame = jsonFrame({ message });
    for (const peer of this.conns.keys()) if (peer.chatTimes) send(peer, frame);
  }

  sendBattle(sender, id) {
    for (const peer of this.conns.keys()) {
      if (peer.battleClient) send(peer, jsonFrame({
        battle: this.battle.state(peer), id: peer === sender ? id : undefined,
      }, MSG_TABLE));
    }
  }

  sendChess(sender, id) {
    for (const peer of this.conns.keys()) {
      if (peer.chessClient) send(peer, jsonFrame({
        chess: this.chess.state(peer), id: peer === sender ? id : undefined,
      }, MSG_TABLE));
    }
  }

  // 桌面变更走常驻的规划连接。不能让旧缓存、迟到的上传或批注文档抢走当前桌面。
  receiveTable(ws, request, payload) {
    const { action, id, revision, replayId, map } = request;
    const reply = data => send(ws, jsonFrame({ id, ...data }, MSG_TABLE));
    if (action === "ping") return reply({ pong: Date.now() });
    const record = directory.current(this.roomId);
    if (!record || storageId(record, record.docs[0]) !== this.id) return ws.close(4403);
    const current = record.activity ?? { revision: 0 };
    if (action === "relay") {
      if (!ws.battleClient || current.replay || revision !== current.revision || !this.writable(ws)) return;
      const relay = this.battle.route(ws, request, payload.length);
      if (!relay) return;
      const frame = jsonFrame({ relay }, MSG_TABLE, payload);
      // 慢连接只跳过本次快照，不让它拖住同房其他人。每个快照都能独立还原。
      const forward = peer => {
        if (peer.bufferedAmount <= 256 * 1024) send(peer, frame);
      };
      if (relay.kind === "order") return forward(this.battle.match.host.ws);
      for (const peer of this.conns.keys()) if (peer !== ws && peer.battleClient) forward(peer);
      return;
    }
    if (action === "state") {
      ws.tableClient = true;
      ws.mapTicket ??= crypto.randomBytes(16).toString("hex");
      // 只向主动订阅的规划客户端发送棋局。旧服务会忽略 state 请求里的新字段。
      if (request.chess === 1) {
        this.chess ??= new RoomChess();
        ws.chessClient = true;
      }
      if (request.battle === 2 && MAX_MESSAGE_BYTES >= MAX_FRAME + 4096) {
        this.battle ??= new RoomBattle();
        ws.battleClient = true;
      }
      return reply({ activity: tableState(current), mapTicket: ws.mapTicket,
        battle: ws.battleClient ? this.battle.state(ws) : undefined,
        chess: ws.chessClient ? this.chess.state(ws) : undefined });
    }
    if (action === "battle") {
      if (!ws.battleClient) return reply({ error: "当前连接不支持联机推演" });
      // 成员标记只取自本连接的在线状态，绝不依据昵称或请求中的编号授权。
      const ids = this.conns.get(ws);
      const clientId = ids?.size === 1 ? ids.values().next().value : undefined;
      const error = this.writable(ws)
        ? this.battle.act(ws, request, tableState(current), this.lecturer, clientId) : "房间只读";
      if (error) return reply({ error, battle: this.battle.state(ws) });
      return this.sendBattle(ws, id);
    }
    if (action === "chess") {
      if (!ws.chessClient) return reply({ error: "请先连接棋局" });
      const error = this.writable(ws) ? this.chess.act(ws, request) : "房间只读";
      if (error) return reply({ error, chess: this.chess.state(ws) });
      return this.sendChess(ws, id);
    }
    const reject = error => reply({ error, activity: tableState(current) });
    if (!ws.tableClient || !this.writable(ws)) return reject("房间只读");
    if (this.lecturer && this.lecturer.ws !== ws) return reject("讲解师正在控制沙盘");
    if (revision !== current.revision) return reject("房间已切换，已跟随最新进度");
    const activity = { revision: revision + 1, map: current.map, board: current.board };
    if (action === "map") {
      if (current.replay || typeof map !== "string" || !/^[a-z0-9_-]{1,96}$/.test(map)) return reject("无法切换地图");
      if (!roomMaps.canSelect(ws, map, request.packId, revision)) return reject("请重新上传所选地图");
      if (request.packId) {
        if ([...this.conns.keys()].some(peer => !peer.mapPacks)) return reject("请让房间内的队友刷新沙盘后再换图");
        activity.board = { slug: map, id: request.packId };
      } else {
        activity.map = map;
        delete activity.board;
      }
    } else if (action === "end") {
      if (!current.replay || replayId !== current.replay.replayId) return reject("复盘已结束");
    } else if (action === "start" || action === "progress") {
      const doc = record.docs.find(d => d.replay && d.replay.replayId === replayId);
      const review = doc && rooms.get(storageId(record, doc));
      if (!review?.conns.size || review.readonly) return reject("复盘连接不可用");
      const starting = action === "start";
      if (starting && ((!current.map && !current.board) || review.managed || typeof request.fileName !== "string")) return reject("无法打开录像");
      if (!starting && replayId !== current.replay?.replayId) return reject("录像已切换");
      const { playing, baseTMs, speed } = starting ? { playing: false, baseTMs: 0, speed: 1 } : request;
      if (typeof playing !== "boolean" || !Number.isFinite(baseTMs) || baseTMs < 0 ||
          !Number.isFinite(speed) || speed <= 0 || speed > 64) return reject("播放进度无效");
      const client = this.conns.get(ws)?.values().next().value;
      const by = this.awareness.getStates().get(client)?.user?.name;
      const timeline = review.doc.getMap("replay");
      review.managed = true;
      review.doc.transact(() => {
        if (starting) {
          timeline.set("fileName", request.fileName.slice(0, 256));
          if (Number.isSafeInteger(request.fightId)) timeline.set("fightId", request.fightId);
        }
        for (const [k,v] of Object.entries({ ...doc.replay, playing, baseTMs, speed, updatedAt: Date.now(),
          by: typeof by === "string" ? by.slice(0, 16) : "队员" })) {
          if (timeline.get(k) !== v) timeline.set(k, v);
        }
      });
      if (!starting) return reply({});
      activity.replay = { ...doc.replay, fileName: request.fileName.slice(0, 256) };
      review.save();
    } else return reject("未知的房间操作");
    directory.save({ ...record, activity });
    if (this.battle?.match) {
      this.battle.match = undefined;
      this.sendBattle();
    }
    for (const peer of this.conns.keys()) {
      if (peer.tableClient) send(peer, jsonFrame({ activity: tableState(activity), id: peer === ws ? id : undefined }, MSG_TABLE));
    }
  }

  closeWriters() {
    // v2 只读凭据仍要完成 Yjs 握手，并可继续接收广播。原写连接必须重新协商。
    if (!this.scoped) return;
    for (const ws of this.conns.keys()) {
      if (ws.readOnly) continue;
      ws.readOnly = true; // close 握手完成前也不能处理排队的写入
      ws.close(4403, "Room is read-only");
    }
  }

  writable(ws) {
    if (ws.readOnly) return false;
    if (this.scoped && (this.readonly || directory.policy().readOnly)) this.closeWriters();
    return !this.readonly && !ws.readOnly;
  }

  message(ws, data) {
    const dec = decoding.createDecoder(data);
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      // 只读房间：只回应对方的同步请求（第 1 步），不接受写入（第 2 步 / 更新）
      const writing = decoding.peekVarUint(dec) !== syncProtocol.messageYjsSyncStep1;
      if (writing && !this.writable(ws)) return;
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      const read = () => syncProtocol.readSyncMessage(dec, enc, this.doc, ws);
      const lock = this.managed || (this.scoped && !this.replay) || (this.lecturer && this.lecturer.ws !== ws);
      if (writing && (lock || this.replay)) {
        // 听众仍可标绘。规划没有回放时间轴，复盘的文件和底图不能通过 Yjs 重新指定。
        const timeline = this.doc.getMap("replay");
        const before = lock ? new Map(timeline) : null;
        const published = timeline.has("fileId");
        this.doc.transact(() => {
          read();
          if (before) {
            for (const key of timeline.keys()) if (!before.has(key)) timeline.delete(key);
            for (const [key, value] of before) {
              if (!timeline.has(key) || timeline.get(key) !== value) timeline.set(key, value);
            }
          } else {
            for (const key of Object.keys(this.replay)) {
              if ((published || timeline.has(key)) && timeline.get(key) !== this.replay[key]) timeline.set(key, this.replay[key]);
            }
          }
        }, ws);
      } else read();
      if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc));
    } else if (type === MSG_TABLE) {
      if (!this.scoped || this.replay || data.length > MAX_FRAME + 4096 || decoding.peekVarUint(dec) > 4096) return;
      const request = JSON.parse(decoding.readVarString(dec));
      if (request?.action !== "relay" && (data.length > 4096 || decoding.hasContent(dec))) return;
      this.receiveTable(ws, request, decoding.readTailAsUint8Array(dec));
    } else if (type === MSG_CHAT) {
      this.receiveChat(ws, dec, data.length);
    } else if (type === MSG_LECTURE) {
      ws.lectureClient = true;
      const action = decoding.readVarUint(dec);
      if (action === 1 && !this.lecturer && !this.battle?.match && this.writable(ws)) {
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
    if (this.battle?.leave(ws)) this.sendBattle();
    if (this.chess?.leave(ws)) this.sendChess();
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

function cleanup(starting = false) {
  const cutoff = Date.now() - ROOM_TTL_DAYS * 86400_000;
  const { retainedFiles, retainedRooms } = directory.expire(cutoff, rooms, BUILTIN_IDS);
  roomMaps.expire();
  if (starting) {
    loadLobby(LOBBY_SNAPSHOT, retainedRooms);
    if (publicLobby.size || fs.existsSync(LOBBY_SNAPSHOT)) writeLobby(LOBBY_SNAPSHOT);
  }
  let n = 0;
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!f.endsWith(".ydoc")) continue;
    const id = f.slice(0, -5);
    if (rooms.has(id) || BUILTIN_IDS.has(id)) continue;
    const p = path.join(DATA_DIR, f);
    if (fs.statSync(p).mtimeMs < cutoff) {
      fs.unlinkSync(p);
      if (!retainedRooms.has(id) && publicLobby.delete(id)) saveLobby();
      n++;
    }
  }
  let rn = 0;
  for (const f of fs.readdirSync(REPLAY_DIR)) {
    if (!f.endsWith(".replay.zip") || retainedFiles.has(f.slice(0, -".replay.zip".length))) continue;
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

function roomSummary(meta, scoped = false) {
  const current = scoped ? directory.overview(meta.id, rooms) : null;
  const active = current ? current.plan : rooms.get(meta.id);
  const review = current ? current.replay : active;
  const online = active ? active.conns.size : 0;
  let replay = null;
  if (review?.conns.size) {
    const rm = review.doc.getMap("replay");
    const fid = rm.get("fileId");
    if (typeof fid === "string" && fid) {
      replay = {
        fightId: /^\d+$/.test(String(rm.get("fightId"))) ? String(rm.get("fightId")) : "",
        mapSlug: rm.get("mapSlug") || "",
        fileName: rm.get("fileName") || "",
        playing: Boolean(rm.get("playing")),
      };
    }
  }
  let updatedAt = meta.updatedAt || 0;
  const id = current ? current.planId : meta.id;
  const f = id && roomFile(id);
  if (f && fs.existsSync(f)) {
    try { updatedAt = Math.max(updatedAt, fs.statSync(f).mtimeMs); } catch { /* ignore */ }
  }
  // 大厅只展示是否正在推演。成员身份和推演标识只在房间内同步。
  const match = scoped && active?.battle?.match;
  const battle = match ? "drill" : undefined;
  return { id: meta.id, key: meta.key, title: meta.title, builtin: !!meta.builtin, online, replay, battle, updatedAt };
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "").split("?")[0];
  if (urlPath === "/health" || urlPath === "/ws/health") {
    return sendJson(res, 200, { ok: true, activeRooms: rooms.size, storedRooms: storedRooms(), connections });
  }

  // 新客户端先协商。协商失败绝不创建 Room、读取 Y.Doc 或回退到旧的同步路径。
  const planning = NEGOTIATE_RE.exec(urlPath);
  if (planning && req.method === "POST") {
    const key = String(req.headers["x-room-key"] || "");
    if (!verifyRoomKey(planning[1], key)) return sendJson(res, 403, { error: "房间密钥无效" });
    try {
      return sendJson(res, 200, directory.negotiate(planning[1], await readJsonBody(req)));
    } catch (e) {
      return sendJson(res, e.status ?? 400, { error: e.status ? e.message : "无法确认房间绑定" });
    }
  }

  // 大厅链接稳定，不向旧客户端混报新文档中的会话。
  if (urlPath === "/ws/lobby" && req.method === "GET") {
    const scoped = new URLSearchParams(req.url.split("?")[1]).get("protocol") === "2";
    try {
      const summary = r => roomSummary(r, scoped);
      const list = [
        ...BUILTIN_ROOMS.map(summary),
        ...[...publicLobby.values()].map(summary).sort((a, b) => b.online - a.online || b.updatedAt - a.updatedAt),
      ];
      return sendJson(res, 200, { rooms: list });
    } catch {
      return sendJson(res, 503, { error: "无法读取大厅绑定" });
    }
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
            .filter((r) => !rooms.get(r.id)?.conns.size && !directory.overview(r.id, rooms).plan?.conns.size)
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

  const map = MAP_RE.exec(urlPath);
  if (map && (req.method === "GET" ? map[2] : req.method === "POST" && !map[2])) {
    const [, roomId, packId] = map;
    if (!verifyRoomKey(roomId, req.headers["x-room-key"])) return sendJson(res, 403, { error: "房间密钥无效" });
    try {
      if (packId) return roomMaps.download(req, res, roomId, packId);
      return sendJson(res, 200, await roomMaps.upload(req, roomId));
    } catch (error) {
      req.resume();
      if (res.headersSent) return res.destroy();
      return sendJson(res, error.status ?? 500, { error: error.status ? error.message : "房间地图处理失败" });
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
    if (!sendRoomFile(req, res, fp, fileId, "application/zip")) {
      return sendJson(res, 404, { error: "回放文件不存在或已过期" });
    }
    try { fs.utimesSync(fp, new Date(), new Date()); } catch { /* ignore */ }
    return;
  }

  res.writeHead(404).end();
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_MESSAGE_BYTES,
  // 回选我们的子协议名（密钥那一项只用来校验，不回显）
  handleProtocols: (_, req) => req.sandboxProtocol,
});

server.on("upgrade", (req, socket, head) => {
  const urlPath = (req.url || "").split("?")[0];
  const scoped = SCENE_RE.exec(urlPath);
  const m = scoped ?? ROOM_RE.exec(urlPath);
  const reject = (code, why) => {
    socket.write(`HTTP/1.1 ${code} ${why}\r\n\r\n`);
    socket.destroy();
  };
  if (!m) return reject(404, "Not Found");
  const roomId = m[1];
  const protos = String(req.headers["sec-websocket-protocol"] || "").split(",").map((s) => s.trim());
  const key = protos.find((p) => p.startsWith("k"))?.slice(1) || "";
  req.sandboxProtocol = scoped ? "ba-sandbox-v2" : "ba-sandbox";
  if (!verifyRoomKey(roomId, key) || !protos.includes(req.sandboxProtocol)) return reject(403, "Forbidden");
  const mapPacks = protos.includes("map-pack-v1");
  let grant;
  if (scoped) {
    try {
      const ticket = protos.find(p => /^b[0-9a-f]{32}$/.test(p))?.slice(1);
      grant = directory.authorize(roomId, scoped[2], scoped[3], ticket, mapPacks);
    } catch (e) {
      return reject(e.status ?? 503, "Binding Rejected");
    }
  }
  if (connections >= MAX_CONN_TOTAL) return reject(503, "Too Many Connections");
  const id = grant?.key ?? roomId;
  let room = rooms.get(id);
  if (!room) {
    if (!scoped && !fs.existsSync(roomFile(id)) && storedRooms() >= MAX_ROOMS) return reject(503, "Too Many Rooms");
    room = new Room(id, grant?.replay, roomId);
    rooms.set(id, room);
  }
  if (room.conns.size >= MAX_CONN_PER_ROOM) return reject(503, "Room Full");
  wss.handleUpgrade(req, socket, head, (ws) => {
    const pub = publicLobby.get(roomId);
    if (pub) { pub.updatedAt = Date.now(); saveLobby(); }
    connections++;
    ws.mapPacks = mapPacks;
    ws.readOnly = grant?.readOnly ?? false;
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

cleanup(true);
// 即使无人编辑，也及时通知在线写者。单独切换代次仍允许原会话留在各自文档。
setInterval(() => {
  if (!connections) return;
  try {
    if (directory.policy().readOnly) for (const room of rooms.values()) room.closeWriters();
  } catch { /* 配置无效时写路径仍会拒绝，等待运维修复 */ }
}, 500).unref();
setInterval(cleanup, 86400_000);
const shutdown = () => {
  for (const r of rooms.values()) if (r.saveTimer) r.save();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
server.listen(PORT, process.env.SYNC_HOST, () => log(`同步服务已启动：端口 ${server.address().port}，数据目录 ${path.resolve(DATA_DIR)}`));
