import { readTailAsUint8Array, readVarString } from "lib0/decoding";
import { createEncoder, toUint8Array, writeUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import type { WebsocketProvider } from "y-websocket";
import { RoomBattle } from "./room-battle.ts";
import { RoomChess } from "./room-chess.ts";
import type { ReplayScope } from "./room-protocol.ts";
import type { ReplayProgress } from "./replay-controller.ts";

export type RoomRecording = ReplayScope & { fileName: string };
export type Activity = { revision: number; map?: string; packId?: string; replay?: RoomRecording };
type Action = { action: "map"; map: string; packId?: string } | { action: "end"; replayId: string }
  | { action: "start"; replayId: string; fileName: string; fightId?: number }
  | ({ action: "progress" } & ReplayProgress);

const MSG_TABLE = 6;

// 状态仅从服务器快照恢复，避免 IndexedDB 的旧录像在重连时重新上桌。
export class RoomTable {
  private provider: WebsocketProvider;
  private seq = 0;
  private pending = new Map<number, (error?: string) => void>();
  private timer?: number;
  private ping?: { id: number; at: number };
  readonly chess = new RoomChess((op, value, revision) => this.request({ action: "chess", op, value, revision }));
  readonly battle = new RoomBattle(
    data => this.request({ ...data, action: "battle", revision: this.activity?.revision }),
    (packet, payload) => {
      const ws = this.provider.ws;
      if (!this.ready || !this.provider.synced || !this.provider.wsconnected ||
          !ws || ws.readyState !== 1 || ws.bufferedAmount > 256 * 1024) return false;
      this.send({ ...packet, action: "relay", revision: this.activity?.revision }, payload);
      return true;
    },
  );
  activity?: Activity;
  // 仅本次规划连接有效，断线即失效。不能写入 Y.Doc、缓存或成员状态。
  mapTicket?: string;
  ready = false;
  latency?: number;
  readonly samples: number[] = [];
  offset = 0;
  onChange?: () => void;

  constructor(provider: WebsocketProvider) {
    this.provider = provider;
    provider.messageHandlers[MSG_TABLE] = (_, decoder) => {
      const { id, pong, activity, error, mapTicket, chess, battle, relay } = JSON.parse(readVarString(decoder));
      if (relay) return this.battle.packet(relay, readTailAsUint8Array(decoder));
      if (pong && this.ping && this.ping.id === id) {
        this.latency = Math.round(performance.now() - this.ping.at);
        this.samples.push(this.latency);
        if (this.samples.length > 10) this.samples.shift();
        this.offset = pong + this.latency / 2 - Date.now();
        this.ping = undefined;
        return;
      }
      let changed = false;
      if (activity) {
        if (typeof mapTicket === "string") this.mapTicket = mapTicket;
        changed = !this.ready || this.activity?.revision !== activity.revision;
        this.activity = activity;
        this.ready = true;
      }
      if (chess) this.chess.receive(chess);
      if (battle !== undefined) this.battle.receive(battle);
      if (changed) this.onChange?.();
      this.pending.get(id)?.(error);
    };
  }

  private send(data: object, payload?: Uint8Array) {
    const enc = createEncoder();
    writeVarUint(enc, MSG_TABLE);
    writeVarString(enc, JSON.stringify(data));
    if (payload) writeUint8Array(enc, payload);
    this.provider.ws?.send(toUint8Array(enc));
  }

  connected() {
    this.send({ action: "state", chess: 1, battle: 2 });
    const check = () => {
      const id = ++this.seq;
      this.ping = { id, at: performance.now() };
      this.send({ action: "ping", id });
    };
    check();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(check, 3000);
  }

  disconnect() {
    const notify = this.ready;
    this.ready = false;
    this.chess.receive();
    this.battle.receive();
    this.mapTicket = undefined;
    this.samples.length = 0;
    this.latency = this.ping = undefined;
    window.clearInterval(this.timer);
    for (const finish of this.pending.values()) finish("房间连接已断开");
    if (notify) this.onChange?.();
  }

  change(action: Action, revision = this.activity?.revision) {
    return this.request({ ...action, revision });
  }

  private async request(action: object) {
    if (!this.ready || !this.provider.synced || !this.provider.wsconnected) throw new Error("正在连接房间");
    const id = ++this.seq;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.get(id)?.("房间未响应，请重试");
        if (this.provider.wsconnected) this.send({ action: "state", chess: 1, battle: 2 });
      }, 8000);
      this.pending.set(id, error => {
        window.clearTimeout(timer);
        this.pending.delete(id);
        if (error) reject(new Error(error));
        else resolve();
      });
      this.send({ ...action, id });
    });
  }
}
