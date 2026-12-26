// 一个连接只对应一次服务端确认的文档。重连永远沿用原目标，不把离线编辑搬到新实例。
import { readVarUint } from "lib0/decoding";
import { openDB } from "lib0/indexeddb";
import { IndexeddbPersistence } from "y-indexeddb";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { negotiateRoom, RoomProtocolError, type RoomBinding, type ReplayScope } from "./room-protocol.ts";
import type { RoomInfo, SyncStatus } from "./store.ts";

export type ReplayInvitation = ReplayScope & { fileName: string; unitsRevision?: string };

export function readInvitation(value: unknown): ReplayInvitation | undefined {
  const invite = value as ReplayInvitation;
  if (!invite || typeof invite !== "object" || typeof invite.fileName !== "string") return;
  for (const key of ["envId", "mapSlug", "replayId", "fileId", "mapRevision"] as const) {
    if (typeof invite[key] !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(invite[key])) return;
  }
  if (!/^[a-f0-9]{32}$/.test(invite.fileId)) return;
  const { replayId, envId, fileId, mapSlug, mapRevision, fileName } = invite;
  const unitsRevision = invite.unitsRevision;
  if (unitsRevision !== undefined && (typeof unitsRevision !== "string" || !/^[a-f0-9]{16}$/.test(unitsRevision))) return;
  return { replayId, envId, fileId, mapSlug, mapRevision, unitsRevision, fileName: fileName.slice(0, 256) };
}

// 后缀只在已协商的写缓存名之下生效。多标签页同时收到拒绝时，只轮换各自正在使用的那一版。
async function planCache(key: string, retire?: string): Promise<string> {
  const db = await openDB("ba-sandbox:room-cache:v2", db => db.createObjectStore("versions"));
  const tx = db.transaction("versions", retire ? "readwrite" : "readonly");
  db.close();
  return new Promise((resolve, reject) => {
    const versions = tx.objectStore("versions");
    const request = versions.get(key);
    let name = key;
    request.onsuccess = () => {
      const suffix = request.result;
      if (suffix !== undefined) {
        if (typeof suffix !== "string" || !/^[0-9a-f]{32}$/.test(suffix)) return tx.abort();
        name += ":" + suffix;
      }
      if (retire === name) versions.put(crypto.randomUUID().replaceAll("-", ""), key);
    };
    tx.oncomplete = () => resolve(name);
    tx.onabort = () => reject(tx.error ?? new Error("房间缓存版本不可用"));
  });
}

export class RoomSession {
  readonly doc = new Y.Doc();
  readonly provider: WebsocketProvider;
  readonly invitations = this.doc.getMap<ReplayInvitation>("invitations");
  status: SyncStatus = "connecting";
  lecturer: number | null = null;
  lectureReady = false;
  onState?: () => void;
  private persistence?: IndexeddbPersistence;
  private checking = false;
  private closed = false;

  readonly room: RoomInfo;
  readonly binding: RoomBinding;
  private readonly planEnvId: string;

  private constructor(room: RoomInfo, binding: RoomBinding, planEnvId: string) {
    this.room = room;
    this.binding = binding;
    this.planEnvId = planEnvId;
    const p = this.provider = new WebsocketProvider(binding.serverUrl, binding.roomName, this.doc,
      { protocols: binding.protocols, disableBc: true, connect: false });
    p.messageHandlers[4] = (_, decoder) => {
      const id = readVarUint(decoder);
      this.lecturer = id ? id - 1 : null;
      this.lectureReady = true;
      this.onState?.();
    };
    // 进后台的规划连接仍能收到旧的聊天订阅帧，不能把它们送进复盘。
    p.messageHandlers[5] = () => {};
    p.on("status", ({ status }) => {
      if (this.closed || this.status === "obsolete") {
        if (status === "connecting") p.disconnect();
        return;
      }
      this.status = status;
      if (status === "connected") p.ws?.send(new Uint8Array([4, 0]));
      else {
        this.lecturer = null;
        this.lectureReady = false;
      }
      this.onState?.();
    });
    p.on("closed", ({ code }) => this.obsolete(code === 4403));
    p.on("connection-error", () => void this.checkTarget());
  }

  private async restoreCache() {
    // 只读会话不取本机待发编辑。复盘时间轴以服务端为准，断线期间仅在原会话内保留批注。
    if (this.binding.scope !== "plan" || this.binding.permission !== "write") return;
    const name = await planCache(this.binding.cacheKey);
    if (this.closed) return;
    this.persistence = new IndexeddbPersistence(name, this.doc);
    await this.persistence.whenSynced;
  }

  static async connect(room: RoomInfo, planEnvId: string, signal: AbortSignal,
    options: {instanceId?: string; replay?: ReplayScope; create?: boolean} = {}) {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    const binding = await negotiateRoom(room, planEnvId, { ...options, signal: timeout });
    timeout.throwIfAborted();
    const session = new RoomSession(room, binding, planEnvId);
    const p = session.provider;
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          timeout.removeEventListener("abort", cancel);
          p.off("sync", synced);
          p.off("connection-error", failed);
          p.off("closed", failed);
          error ? reject(error) : resolve();
        };
        const cancel = () => finish(timeout.reason);
        const failed = () => finish(new Error("房间连接未通过校验或服务不可用"));
        const synced = (ok: boolean) => { if (ok) finish(); };
        timeout.addEventListener("abort", cancel, { once: true });
        p.on("sync", synced);
        p.on("connection-error", failed);
        p.on("closed", failed);
        void session.restoreCache().then(() => {
          if (!session.closed && !timeout.aborted) p.connect();
        }, failed);
      });
      signal.throwIfAborted();
      return session;
    } catch (e) {
      session.close();
      throw e;
    }
  }

  private async checkTarget() {
    if (this.closed || this.checking || this.status === "obsolete") return;
    this.checking = true;
    const { instanceId, documentId, permission, replay } = this.binding;
    let revoked = false;
    try {
      const next = await negotiateRoom(this.room, this.planEnvId,
        { instanceId, replay, signal: AbortSignal.timeout(6000) });
      if (next.instanceId === instanceId && next.documentId === documentId && next.permission === permission) return;
      revoked = next.permission === "read";
    } catch (e) {
      if (!(e instanceof RoomProtocolError) || ![403, 404, 409].includes(e.status)) return;
      revoked = e.status === 403;
    } finally { this.checking = false; }
    if (!this.provider.synced) this.obsolete(revoked);
  }

  private obsolete(revoked: boolean) {
    if (this.closed || this.status === "obsolete") return;
    this.status = "obsolete";
    this.lecturer = null;
    this.lectureReady = false;
    this.provider.disconnect();
    // 失去写权限后保留原件供导出。重新加入即使恢复为可写，也不能自动提交被拒绝的增量。
    // 仅发生代次切换时不动缓存，将来回切仍可接上原代次。
    if (revoked && this.persistence) {
      void planCache(this.binding.cacheKey, this.persistence.name).catch(error => {
        console.error("无法隔离失效房间缓存", error);
      });
    }
    this.onState?.();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.onState = undefined;
    this.provider.destroy();
    void this.persistence?.destroy();
    this.doc.destroy();
  }
}
