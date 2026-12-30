import { randomBytes } from "node:crypto";

export const MAX_FRAME = 128 * 1024;
export const MAX_ORDER = 32 * 1024;
const token = () => randomBytes(16).toString("hex");

// 传输限额按连接计，换座或重开不重置。过载时丢弃，绝不积压到下一局。
function allow(ws, key, rate, burst, cost = 1) {
  const now = performance.now();
  const bucket = ws[key] ??= { at: now, tokens: burst };
  bucket.tokens = Math.min(burst, bucket.tokens + (now - bucket.at) * rate / 1000);
  bucket.at = now;
  if (bucket.tokens < cost) return false;
  bucket.tokens -= cost;
  return true;
}

// 这里只认识连接、席位和版本号。地图、模拟和战况均由玩家客户端处理。
export class RoomBattle {
  match;

  state(ws) {
    const m = this.match;
    if (!m) return null;
    return { id: m.id, map: m.map, host: m.host.name, guest: m.guest?.name, guestId: m.guest?.id,
      hostClientId: m.host.clientId, guestClientId: m.guest?.clientId,
      seat: m.host.ws === ws ? "A" : m.guest?.ws === ws ? "B" : undefined };
  }

  leave(ws) {
    const m = this.match;
    if (!m) return false;
    if (m.host.ws === ws) this.match = undefined;
    else if (m.guest?.ws === ws) m.guest = undefined;
    else return false;
    return true;
  }

  act(ws, { op, name, battleId, guestId, map, revision }, activity, lecturer, clientId) {
    if (revision !== activity.revision) return "沙盘已切换，请重试";
    const m = this.match;
    if (op !== "start" && (!m || m.id !== battleId)) return "对战已结束或已切换";
    if (op === "leave") {
      if (m.guest?.ws === ws && guestId !== m.guest.id) return "席位已变化";
      if (!this.leave(ws)) return "你没有入座";
      return;
    }
    if (!allow(ws, "battleActions", 2, 6)) return "操作过快，请稍后重试";
    if (activity.replay || !activity.map) return "请先回到房间规划";
    if (lecturer) return "请先结束讲解";
    if (typeof name !== "string" || !name.trim()) return "请填写昵称";
    const player = { ws, clientId, name: Array.from(name.trim()).slice(0, 16).join("") };
    if (op === "start") {
      if (m) return "房间里已有对战";
      if (map !== activity.map) return "请等待房间地图同步";
      this.match = { id: token(), host: player, map, revision };
    } else if (op === "join") {
      if (m.host.ws === ws) return "你已在托管对战";
      if (m.guest) return "席位已满";
      m.guest = { ...player, id: token() };
    } else return "未知的对战操作";
  }

  recipient(ws, { kind, battleId, guestId, revision }, size) {
    const m = this.match;
    if (!m?.guest || m.id !== battleId || m.guest.id !== guestId || revision !== m.revision || !Number.isSafeInteger(size) || size <= 0) return;
    const frame = kind === "frame" && ws === m.host.ws;
    const order = kind === "order" && ws === m.guest.ws;
    if (!frame && !order) return;
    const peer = frame ? m.guest.ws : m.host.ws;
    if (peer.bufferedAmount > 256 * 1024) return;
    // 多辆车的改装和乘员可能超过 4 KiB。整批转发，按原指令大小扣额度，不扩大总吞吐。
    if (frame ? size <= MAX_FRAME && allow(ws, "battleFrames", 12, 3) :
        size <= MAX_ORDER && allow(ws, "battleOrders", 30, 10, Math.ceil(size / 4096))) return peer;
  }
}
