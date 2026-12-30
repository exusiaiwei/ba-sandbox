import type { Room } from "../src/room";
import type { RoomBattle, Control } from "../src/room-battle";
import type { Sandbox } from "./live";
import { createMirror } from "./drill-mirror";
import { executeDrillOrder, type Issue } from "./drill-orders";
import { speeds, type Rate } from "./time";

export interface RoomDrill {
  channel: RoomBattle;
  room: Room;
  current(): boolean;
  isHost: boolean;
  readOnly: boolean;
  onExit(fn?: () => void): void;
}

export type ClockState = { speed: Rate; opening: boolean; saved?: number; previous?: number };
type Receipt = { sender: string; id: string; error?: string };
type Clock = {
  status(): ClockState;
  action(k: string, shift: boolean): Promise<void>;
  owns(k: string): boolean;
};

function validClock(value: ClockState) {
  return value && speeds.includes(value.speed) && typeof value.opening === "boolean" &&
    [value.saved,value.previous].every(t => t === undefined || (Number.isFinite(t) && t >= 0));
}

// 托管页运行单机的那一份 Session。其他页面只发意图，收到确认所在的完整局面后才完成操作。
export function connectDrill(shared: RoomDrill, world: Sandbox, bar: Clock, signal: AbortSignal,
  refresh: () => void, notify: (message: string) => void) {
  const {channel, isHost, current} = shared;
  const mirror = createMirror(world);
  const receipts: Receipt[] = [], active = new Map<string,AbortController>();
  const pending = new Map<string, (reason?: string) => void>();
  let seq = 0, remote: ClockState | undefined, dirty = true, lastSent = -Infinity, warned = false;
  const valid = () => !signal.aborted && current();
  const control = (): Control => valid() && !shared.readOnly && (isHost || remote) ?
    channel.state?.control ?? "watch" : "watch";
  function send() {
    if (!isHost || !valid()) return;
    const age = performance.now() - lastSent;
    if (age < 99 || (!dirty && !world.session.running && age < 800)) return;
    lastSent = performance.now();
    const sent = channel.frame({seq: ++seq, clock: bar.status(), scene: mirror.encode(), receipts});
    dirty = !sent;
    if (!sent && !warned) notify("推演暂未同步，请检查连接或减少场上单位");
    warned = !sent;
  }
  async function receive(value: unknown, role: Control, sender: string) {
    if (!isHost || !valid() || role === "watch" || !value || typeof value !== "object") return;
    const {id, order, key, shift, cancel} = value as Record<string,unknown>;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) return;
    const token = sender + "/" + id;
    if (cancel === true) { active.get(token)?.abort(); return; }
    if (active.has(token) || receipts.some(r=>r.id===id && r.sender===sender)) return;
    const job = new AbortController();
    active.set(token,job);
    const result: Receipt = { sender, id };
    try {
      if (key !== undefined) {
        if (typeof key !== "string" || key.length > 24 || !bar.owns(key) || key === "menu" || key === "Escape")
          throw Error("无效的时间操作");
        await bar.action(key, shift === true);
      } else await executeDrillOrder(world, order, role, job.signal);
    } catch (e) {
      result.error = (e instanceof Error && e.message || "指令未执行").slice(0,120);
    } finally { active.delete(token); }
    if (!valid()) return;
    receipts.push(result);
    if (receipts.length > 48) receipts.shift();
    dirty = true;
    refresh();
    send();
  }
  function accept(value: unknown) {
    if (isHost || !valid() || !value || typeof value !== "object") return false;
    const packet = value as {seq: number; clock: ClockState; scene: unknown; receipts: Receipt[]};
    if (!Number.isSafeInteger(packet.seq) || packet.seq <= seq || !validClock(packet.clock) ||
        !Array.isArray(packet.receipts) || !mirror.accept(packet.scene)) return false;
    seq = packet.seq;
    remote = packet.clock;
    for (const r of packet.receipts) {
      if (r?.sender === channel.state?.sender && typeof r?.id === "string")
        pending.get(r.id)?.(typeof r.error === "string" ? r.error : undefined);
    }
    refresh();
    return true;
  }
  function request(body: object, job?: AbortSignal) {
    return new Promise<void>((resolve,reject) => {
      if (!valid() || control() === "watch" || job?.aborted) return reject(Error("当前无法操作"));
      const id = crypto.randomUUID();
      const timer = setTimeout(()=>finish("尚未收到托管端确认，请检查当前局面"),15000);
      const cancel = () => {
        if (valid()) channel.order({id,cancel:true});
        finish("已取消");
      };
      function finish(reason?: string) {
        clearTimeout(timer);
        pending.delete(id);
        job?.removeEventListener("abort",cancel);
        if (reason) reject(Error(reason)); else resolve();
      }
      pending.set(id, finish);
      job?.addEventListener("abort",cancel,{once:true});
      if (!channel.order({ id, ...body })) finish("指令未送达，请稍后重试");
    });
  }
  const issue: Issue = async (order,job) => {
    if (!isHost) return request({order},job);
    await executeDrillOrder(world,order,control(),job ?? signal,notify);
    dirty = true;
    refresh();
    send();
  };
  async function time(key: string, shift: boolean) {
    if (control() === "watch") return;
    if (!isHost) return request({key,shift});
    await bar.action(key,shift);
    dirty = true;
    send();
  }
  function bind() {
    const timer = isHost ? window.setInterval(send,105) : undefined;
    const off = channel.subscribe(()=>{ if (valid()) { dirty = true; refresh(); send(); } });
    signal.addEventListener("abort",()=>{
      off();
      clearInterval(timer);
      if (channel.onOrder === receive) channel.onOrder = undefined;
      if (channel.onFrame === accept) channel.onFrame = undefined;
      for (const job of active.values()) job.abort();
      for (const finish of pending.values()) finish("推演已结束");
    });
    if (isHost) { channel.onOrder = receive; send(); }
    else channel.onFrame = accept;
  }
  return { bind, issue, time, control, get remote(){ return remote; } };
}
