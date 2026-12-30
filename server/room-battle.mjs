import { randomBytes } from "node:crypto";

export const MAX_FRAME = 512 * 1024;
export const MAX_ORDER = 32 * 1024;
const token = () => randomBytes(16).toString("hex");

// 传输限额按连接计，换边或重开不重置。过载时丢弃，绝不积压到下一局。
function allow(ws, key, rate, burst, cost = 1) {
  const now = performance.now();
  const bucket = ws[key] ??= { at: now, tokens: burst };
  bucket.tokens = Math.min(burst, bucket.tokens + (now - bucket.at) * rate / 1000);
  bucket.at = now;
  if (bucket.tokens < cost) return false;
  bucket.tokens -= cost;
  return true;
}

// 全房始终在同一张桌上。只有主动接管的连接才需登记，旁观者随到随看。
export class RoomBattle {
  match;

  state(ws) {
    const m = this.match;
    if (!m) return null;
    const controls = {};
    for (const { clientId, control } of m.members.values()) {
      if (clientId !== undefined) controls[clientId] = control;
    }
    return { id: m.id, map: m.map, host: m.host.name, hostClientId: m.host.clientId,
      isHost: m.host.ws === ws, control: m.members.get(ws)?.control ?? "watch",
      sender: ws.battleSender ??= token(), controls };
  }

  leave(ws) {
    const m = this.match;
    if (!m) return false;
    if (m.host.ws !== ws) return m.members.delete(ws);
    this.match = undefined;
    return true;
  }

  act(ws, { op, name, battleId, control, map, revision }, activity, lecturer, clientId) {
    if (revision !== activity.revision) return "沙盘已切换，请重试";
    const m = this.match;
    if (op !== "start" && (!m || m.id !== battleId)) return "推演已结束或已切换";
    if (op === "leave") {
      if (m.host.ws !== ws) return "只有发起人可以结束推演";
      this.leave(ws);
      return;
    }
    if (!allow(ws, "battleActions", 2, 6)) return "操作过快，请稍后重试";
    if (activity.replay || !activity.map) return "请先回到房间规划";
    if (lecturer) return "请先结束讲解";
    if (op === "start") {
      if (m) return "房间已在推演";
      if (map !== activity.map) return "请等待房间地图同步";
      if (typeof name !== "string" || !name.trim()) return "请填写昵称";
      const host = { ws, clientId, name: Array.from(name.trim()).slice(0, 16).join("") };
      this.match = { id: token(), host, map, revision, members: new Map([[ws, { clientId, control: "all" }]]) };
    } else if (op === "control") {
      if (control === "watch") m.members.delete(ws);
      else if (control === "A" || control === "B" || control === "all") m.members.set(ws, { clientId, control });
      else return "请选择要操控的一方";
    } else return "未知的推演操作";
  }

  // 只重建路由头。控制方、发送者由房间按连接确定，绝不转发自报身份。
  route(ws, { kind, battleId, revision }, size) {
    const m = this.match;
    if (!m || m.id !== battleId || revision !== m.revision || !Number.isSafeInteger(size) || size <= 0) return;
    if (kind === "frame" && ws === m.host.ws && size <= MAX_FRAME && allow(ws, "battleFrames", 12, 3))
      return { kind, battleId };
    const control = m.members.get(ws)?.control;
    if (kind === "order" && ws !== m.host.ws && control && size <= MAX_ORDER &&
        allow(ws, "battleOrders", 30, 10, Math.ceil(size / 4096)))
      return { kind, battleId, control, sender: ws.battleSender ??= token() };
  }
}
