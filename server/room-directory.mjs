// 先校验密钥再访问本目录。每个常驻入口的每一代只绑定一个规划环境，
// 同一代的文档 ID、权限凭据和复盘身份持久化到磁盘，独立于可编辑的 Y.Doc。
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const id = () => randomBytes(16).toString("hex");
const isId = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const isEnv = value => typeof value === "string" && /^ba-[0-9a-f]{16}$/.test(value);
const validGeneration = name => typeof name === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(name);
const makeDoc = replay => ({ documentId: id(), write: id(), read: id(), replay });
const keyOf = (roomId, generation) => roomId + "." + generation;
export const storageId = (record, doc) => "v2-" + record.instanceId + "-" + doc.documentId;

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

// 不复制邀请里的文件名等展示信息，比较时只认固定的五个字段。
function scope(value) {
  const { replayId, envId, fileId, mapSlug, mapRevision } = value ?? {};
  if (typeof replayId !== "string" || !/^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.test(replayId)
    || !isEnv(envId) || !isId(fileId) || typeof mapSlug !== "string" || !/^[a-z0-9_-]{1,96}$/.test(mapSlug)
    || typeof mapRevision !== "string" || !/^[0-9a-f]{16}$/.test(mapRevision)) {
    reject(400, "复盘环境、地图或录像标识无效");
  }
  return { replayId, envId, fileId, mapSlug, mapRevision };
}

export class RoomDirectory {
  records = new Map();
  count = 0;

  constructor(dataDir, canCreate, isFull) {
    this.dir = path.join(dataDir, "scenes");
    this.policyPath = path.join(dataDir, "room-policy.json");
    this.replays = path.join(dataDir, "replays");
    // 旧服务只认识 replays/。被复盘引用的不可变录像在 scenes/ 下保留第二个名字。
    this.pins = path.join(this.dir, "replays");
    this.canCreate = canCreate;
    this.isFull = isFull;
    fs.mkdirSync(this.dir, { recursive: true });
    for (const file of fs.readdirSync(this.dir)) {
      if (!file.endsWith(".json")) continue;
      const record = JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8"));
      const key = keyOf(record.roomId, record.generation);
      // 文件损坏时禁止用空实例覆盖。
      if (record.protocol !== 2 || record.format !== 2 || !validGeneration(record.generation) ||
          !isId(record.roomId) || !isId(record.instanceId) || !isEnv(record.envId) ||
          !Array.isArray(record.docs) || !record.docs.length || file !== key + ".json" ||
          !record.docs.every((d, i) => isId(d.documentId) && isId(d.write) && isId(d.read) &&
            (i ? !!scope(d.replay) : d.replay === undefined))) throw Error("房间元数据无效 " + file);
      this.records.set(key, record);
      this.count += record.docs.length;
    }
    this.activationFile = path.join(dataDir, "active-generation");
    if (fs.existsSync(this.activationFile)) {
      const active = JSON.parse(fs.readFileSync(this.activationFile, "utf8"));
      if (!validGeneration(active.generation) || !Number.isSafeInteger(active.since) || active.since < 0) {
        throw Error("房间代次记录无效");
      }
      this.active = active;
    }
  }

  // 撤掉配置也可能是一次回切。记住实际启用的代次，让宽限期跨重启且不随重启延长。
  activate(policy) {
    if (this.active?.generation !== policy.generation) {
      const since = this.active || this.records.size ? Date.now() : 0;
      const next = { generation: policy.generation, since };
      fs.writeFileSync(this.activationFile + ".tmp", JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(this.activationFile + ".tmp", this.activationFile);
      this.active = next;
    }
    return policy;
  }

  // 运维可原子替换 DATA_DIR/room-policy.json，无需修改客户端的大厅链接。
  // 例 {"generation":"release-B","envId":"ba-0123456789abcdef","readOnly":false}
  // 切换 generation 不迁移原件。未配置 envId 的新一代由持密钥的首个规划者锁定环境。
  policy() {
    try {
      const file = fs.statSync(this.policyPath, { throwIfNoEntry: false });
      if (!file) {
        this.cached = undefined;
        return this.activate({ generation: "initial", readOnly: false });
      }
      if (this.cached?.ino === file.ino && this.cached?.ctime === file.ctimeMs) return this.cached.value;
      const { generation = "initial", envId, readOnly = false } = JSON.parse(fs.readFileSync(this.policyPath, "utf8"));
      if (!validGeneration(generation) || (envId !== undefined && !isEnv(envId)) || typeof readOnly !== "boolean") {
        throw Error();
      }
      const value = this.activate({ generation, envId, readOnly });
      this.cached = { ino: file.ino, ctime: file.ctimeMs, value };
      return value;
    } catch {
      reject(503, "同步服务的房间配置无效");
    }
  }

  save(record) {
    const key = keyOf(record.roomId, record.generation);
    const file = path.join(this.dir, key + ".json");
    fs.writeFileSync(file + ".tmp", JSON.stringify(record), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
    this.count += record.docs.length - (this.records.get(key)?.docs.length ?? 0);
    this.records.set(key, record);
  }

  current(roomId, policy = this.policy()) {
    const record = this.records.get(keyOf(roomId, policy.generation));
    if (record && policy.envId && policy.envId !== record.envId) {
      reject(409, "已绑定其他环境，请配置新的房间代次");
    }
    return record;
  }

  // 与旧服务交替运行时，任一路径都可能首先存在。跨文件系统只能复制。
  retainReplay(fileId) {
    const name = fileId + ".replay.zip";
    const upload = path.join(this.replays, name);
    const pin = path.join(this.pins, name);
    const available = fs.existsSync(upload), retained = fs.existsSync(pin);
    if (available === retained) return available;
    if (!retained) fs.mkdirSync(this.pins, { recursive: true });
    const [source, dest] = available ? [upload, pin] : [pin, upload];
    try { fs.linkSync(source, dest); }
    catch (e) {
      if (!["EXDEV", "EPERM", "ENOTSUP", "EMLINK"].includes(e.code)) throw e;
      fs.copyFileSync(source, dest + ".tmp");
      fs.renameSync(dest + ".tmp", dest);
    }
    return true;
  }

  negotiate(roomId, request) {
    const { protocol, format, envId, scope: type, instanceId, replay, create = false } = request ?? {};
    if (protocol !== 2 || format !== 2) reject(409, "房间协议或文档格式不匹配");
    if (!isEnv(envId) || (type !== "plan" && type !== "replay") || typeof create !== "boolean" ||
        (type === "plan" && (replay !== undefined || create)) || (type === "replay" && !isId(instanceId))) {
      reject(400, "房间请求无效");
    }
    const policy = this.policy();
    let record = this.current(roomId, policy);
    if (instanceId !== undefined && instanceId !== record?.instanceId) reject(409, "房间实例已切换，请重新加入");
    if ((record?.envId ?? policy.envId ?? envId) !== envId) reject(409, "房间与本机的游戏环境不同，未同步");
    if (record?.activity?.board && request.mapPacks !== 1) reject(409, "房间正在使用自制地图，请刷新沙盘后再加入");
    const reserve = () => {
      if (policy.readOnly) reject(403, "服务端已暂停新写入");
      if (!this.canCreate()) reject(503, "房间文档数已达上限");
    };
    if (!record) {
      reserve();
      record = { protocol, format, roomId, generation: policy.generation, instanceId: id(), envId, docs: [makeDoc()] };
      this.save(record);
    }

    let doc = record.docs[0];
    if (type === "replay") {
      const target = scope(replay);
      const existing = record.docs.find(d => d.replay?.replayId === target.replayId);
      if (existing && JSON.stringify(existing.replay) !== JSON.stringify(target)) {
        reject(409, "复盘的录像、使用环境或地图修订不匹配");
      }
      if (!existing && !create) reject(404, "复盘不存在");
      if (!existing) {
        reserve();
        if (this.isFull(storageId(record, doc))) reject(403, "规划文档只读");
      }
      if (!this.retainReplay(target.fileId)) reject(404, "回放文件不存在或已过期");
      if (existing) doc = existing;
      else {
        doc = makeDoc(target);
        this.save({ ...record, docs: [...record.docs, doc] });
      }
    }
    const permission = policy.readOnly || this.isFull(storageId(record, doc)) ? "read" : "write";
    return {
      protocol, format, roomId, envId, instanceId: record.instanceId, documentId: doc.documentId,
      scope: type, replay: doc.replay, permission, ticket: doc[permission],
    };
  }

  // 每个 WebSocket（含自动重连）都必须在 Room.join 和 Yjs 首帧前重查实例、文档及权限。
  // 两类凭据只在密钥验证后下发，绝不经 URL、公开大厅或 Yjs 元数据传输。
  authorize(roomId, instanceId, documentId, ticket, mapPacks) {
    const policy = this.policy();
    const record = this.current(roomId, policy);
    if (!record || record.instanceId !== instanceId) reject(409, "房间实例已切换");
    if (record.activity?.board && !mapPacks) reject(409, "房间正在使用自制地图，请刷新沙盘后再加入");
    const doc = record.docs.find(d => d.documentId === documentId);
    if (!doc || (ticket !== doc.read && ticket !== doc.write)) reject(403, "缺少匹配的协商凭据");
    const key = storageId(record, doc);
    const readOnly = ticket === doc.read;
    if (!readOnly && (policy.readOnly || this.isFull(key))) reject(403, "请重新以只读身份加入");
    return { key, readOnly, replay: doc.replay };
  }

  // 沿用房间 TTL，但绝不因升级而删除归档代次或常驻规划。未写过 Yjs 的预留文档也有期限。
  expire(cutoff, rooms, builtin) {
    let active;
    try { active = this.policy(); }
    catch { active = { readOnly: true }; } // 配置暂不可用时暂停清理
    const retainedFiles = new Set(), retainedRooms = new Set();
    for (const [key, record] of this.records) {
      const index = path.join(this.dir, key + ".json");
      const reservedAt = fs.statSync(index).mtimeMs;
      // 刚回切到旧代次时给予完整保留期，避免服务重启即清掉归档。
      const frozen = active.readOnly || record.generation !== active.generation || this.active?.since >= cutoff || this.cached?.ctime >= cutoff;
      const file = d => path.join(this.dir, storageId(record, d) + ".ydoc");
      const keep = d => frozen || rooms.has(storageId(record, d)) ||
        (fs.statSync(file(d), { throwIfNoEntry: false })?.mtimeMs ?? reservedAt) >= cutoff;
      const [plan, ...reviews] = record.docs;
      const docs = reviews.filter(keep);
      for (const d of docs) retainedFiles.add(d.replay.fileId);
      if (docs.length || builtin.has(record.roomId) || keep(plan)) {
        docs.unshift(plan);
        retainedRooms.add(record.roomId);
        if (docs.length !== record.docs.length) {
          let activity = record.activity;
          if (activity?.replay && !docs.some(d => d.replay?.replayId === activity.replay.replayId)) {
            activity = { revision: activity.revision + 1, map: activity.map, board: activity.board };
          }
          this.save({ ...record, docs, activity });
        }
      } else {
        fs.unlinkSync(index);
        this.count -= record.docs.length;
        this.records.delete(key);
      }
      for (const d of record.docs) if (!docs.includes(d)) fs.rmSync(file(d), { force: true });
    }
    // 先按所有代次、房间和复盘汇总，最后一份引用过期才释放。升级时也补齐早期版本缺少的链接。
    for (const id of retainedFiles) this.retainReplay(id);
    for (const file of fs.existsSync(this.pins) ? fs.readdirSync(this.pins) : []) {
      if (/^[0-9a-f]{32}\.replay\.zip$/.test(file) && !retainedFiles.has(file.slice(0, 32))) {
        fs.unlinkSync(path.join(this.pins, file));
      }
    }
    return { retainedFiles, retainedRooms };
  }

  // 大厅只读当前实例的在线信息，绝不透出 WS 凭据。
  overview(roomId, rooms) {
    const record = this.current(roomId);
    if (!record) return {};
    const planId = storageId(record, record.docs[0]);
    const plan = rooms.get(planId);
    const invitation = record.activity ? record.activity.replay : plan?.doc.getMap("invitations").get("latest");
    const doc = invitation && record.docs.find(d => d.replay && d.replay.replayId === invitation.replayId);
    return { planId, plan, replay: doc && rooms.get(storageId(record, doc)) };
  }
}
