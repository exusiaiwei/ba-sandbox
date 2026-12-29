import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MAX_MAP_PACK_BYTES, verifyMapPack } from "./map-pack.mjs";
import { storageId } from "./room-directory.mjs";

// 调用前必须确认房间和资源绑定。条件请求也不能绕过鉴权。
export function sendRoomFile(req, res, file, fileId, mime) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return false;
  const etag = '"' + fileId + '"';
  res.setHeader("Cache-Control", "private, no-cache");
  res.setHeader("ETag", etag);
  if (req.headers["if-none-match"] === etag) res.writeHead(304).end();
  else {
    res.writeHead(200, { "content-type": mime, "content-length": String(stat.size) });
    const stream = fs.createReadStream(file);
    stream.on("error", () => res.destroy()).pipe(res);
    res.on("close", () => stream.destroy());
  }
  return true;
}

const mapFile = /^([a-f0-9]{64})\.bamap$/;
const mapSlug = /^pack-[a-f0-9]{24}$/;
const ttl = 10 * 60_000;
const fail = (status, error) => { throw Object.assign(new Error(error), { status }); };

async function readUpload(req) {
  if (Number(req.headers["content-length"]) > MAX_MAP_PACK_BYTES) fail(413, "地图超过上传上限");
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_MAP_PACK_BYTES) fail(413, "地图超过上传上限");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

// 二进制只存一份。选图必须来自同一规划连接刚刚验签的上传，不能凭别的房间的文件名引用地图。
export class RoomMaps {
  constructor(directory, rooms, maxBytes) {
    this.directory = directory;
    this.rooms = rooms;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error("地图存储上限无效");
    this.maxBytes = maxBytes;
    this.dir = path.join(directory.dir, "maps");
    this.pending = 0;
    this.used = 0;
    for (const name of fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : []) {
      if (mapFile.test(name)) this.used += fs.statSync(path.join(this.dir, name)).size;
      else if (/^upload-[0-9a-f]{32}\.tmp$/.test(name)) fs.unlinkSync(path.join(this.dir, name));
    }
  }

  file(id) { return path.join(this.dir, id + ".bamap"); }

  // 房间切代或关闭连接时，旧请求立刻失效。读权限允许取当前底图，不允许上传或换图。
  session(req, roomId, writing) {
    const record = this.directory.current(roomId);
    const plan = record && this.rooms.get(storageId(record, record.docs[0]));
    const ticket = req.headers["x-map-ticket"];
    const peer = ticket && plan && [...plan.conns.keys()].find(ws => ws.mapTicket === ticket);
    if (!peer?.mapPacks || peer.readyState !== peer.OPEN) fail(403, "请重新连接房间");
    const activity = record.activity ?? { revision: 0 };
    if (writing) {
      if ([...plan.conns.keys()].some(ws => !ws.mapPacks)) fail(409, "请让房间内的队友刷新沙盘后再换图");
      if (!plan.writable(peer) || (plan.lecturer && plan.lecturer.ws !== peer)) fail(403, "当前无法更换房间地图");
      if (activity.replay || req.headers["x-map-revision"] !== String(activity.revision)) fail(409, "房间已切换，请重试");
    }
    return { peer, activity };
  }

  async upload(req, roomId) {
    const { peer, activity } = this.session(req, roomId, true);
    if (peer.uploading || this.pending >= 2) fail(429, "正在处理其他地图，请稍后重试");
    peer.uploading = true;
    this.pending++;
    try {
      const bytes = await readUpload(req);
      const { id, slug } = await verifyMapPack(bytes).catch(() => fail(400, "地图签名或格式无效"));
      // 上传和验签期间可能断开、撤销权限、开复盘或切图。
      this.session(req, roomId, true);
      const file = this.file(id);
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = path.join(this.dir, "upload-" + randomBytes(16).toString("hex") + ".tmp");
      try {
        await fs.promises.writeFile(tmp, bytes, { mode: 0o600, flag: "wx" });
        // 写大文件时继续服务房间。只有最后一步检查权限、计算配额并原子替换不能被另一请求打断。
        this.session(req, roomId, true);
        const added = bytes.length - (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0);
        if (added > 0 && this.used + added > this.maxBytes) fail(507, "房间地图存储已满");
        fs.renameSync(tmp, file);
        this.used += added;
      } finally { fs.rmSync(tmp, { force: true }); }
      peer.mapUpload = { id, slug, revision: activity.revision, expires: Date.now() + ttl };
      return { slug, packId: id };
    } finally {
      peer.uploading = false;
      this.pending--;
    }
  }

  canSelect(ws, map, packId, revision) {
    if (!map.startsWith("pack-")) return packId === undefined;
    const upload = ws.mapUpload;
    return mapSlug.test(map) && upload?.slug === map && upload.id === packId &&
      upload.revision === revision && Date.now() < upload.expires && fs.existsSync(this.file(packId));
  }

  download(req, res, roomId, packId) {
    const { activity } = this.session(req, roomId, false);
    if (activity.board?.id !== packId || !sendRoomFile(req, res, this.file(packId), packId, "application/octet-stream")) {
      fail(404, "房间地图已失效，请重新共享");
    }
  }

  // 清理过期房间后再汇总所有代次。被复盘遮住的规划底图仍然在用。
  expire() {
    const cutoff = Date.now() - 86400_000;
    const retained = new Set();
    for (const record of this.directory.records.values()) {
      if (record.activity?.board) retained.add(record.activity.board.id);
    }
    for (const name of fs.existsSync(this.dir) ? fs.readdirSync(this.dir) : []) {
      const id = mapFile.exec(name)?.[1];
      if (!id || retained.has(id)) continue;
      const file = this.file(id);
      const stat = fs.statSync(file);
      if (stat.mtimeMs >= cutoff) continue;
      fs.unlinkSync(file);
      this.used -= stat.size;
    }
  }
}
