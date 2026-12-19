// 标注存储（本地方案 / 房间），见 Store 注释。
import type { RoutePlan } from "./route";
import * as Y from "yjs";
import { readVarUint } from "lib0/decoding";
import { IndexeddbPersistence } from "y-indexeddb";
import { WebsocketProvider } from "y-websocket";

export type MarkType = "pen" | "arrow" | "area" | "ring" | "mark" | "unit" | "smoke" | "supply" | "rubble";
export type MarkColor = "own" | "enemy" | "warn" | "route" | "neutral";

export interface Mark {
  id: string;
  map: string;
  type: MarkType;
  color: MarkColor;
  /** 米，原点地图左上，y 向南 */
  pts: [number, number][];
  /** area / ring / smoke 的半径（米） */
  r?: number;
  label?: string;
  /** 机动路线沿用箭头，保存采样结果与速度，旧客户端仍可显示折线。 */
  route?: RoutePlan;
  /** type = unit 时的单位 id（对应 public/units.json） */
  unitId?: number;
  /** 单位武器/装备改装（modId -> optionId，仅存非默认覆盖项，Yjs 房间同步） */
  mods?: Record<number, number>;
  /** 单位朝向（弧度，0 = 面朝北，顺时针为负——与 three.js 绕 +Y 一致） */
  yaw?: number;
  /** 直升机/飞机的飞行高度档 */
  alt?: "low" | "high";
  /** 步兵在建筑上时是否站楼顶观察（默认是） */
  garrison?: boolean;
  /** 步兵吸附进楼时记录的楼顶离地高度（米）；没在楼里则没有 */
  roof?: number;
  /** type = rubble 时的建筑实例序号（对应 buildings.bin） */
  bldIdx?: number;
  by?: string;
  at: number;
}

export const COLORS: Record<MarkColor, { hex: string; name: string }> = {
  own: { hex: "#3b8bf6", name: "我方" },
  enemy: { hex: "#ef4444", name: "敌方" },
  warn: { hex: "#f5c518", name: "警示" },
  route: { hex: "#22c55e", name: "路线" },
  neutral: { hex: "#f1f1f1", name: "中性" },
};

/** 房间：key 是分享链接里的密钥（32 位十六进制），id = sha256(key) 前 32 位，服务器只认 id + 校验 key */
export interface RoomInfo {
  key: string;
  id: string;
}

export type SyncStatus = "local" | "connecting" | "connected" | "disconnected";

export async function roomId(key: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export function newRoomKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * 标注存储：一个 Yjs 文档 = 一份方案。
 * 本地方案只存在本机 IndexedDB；进房间时换成房间文档：接到同步服务（y-websocket），同时在本机缓存一份。
 * 切换文档后 doc / marks / undo 都会换成新的，界面代码统一通过 Store 访问，onChange 照常触发。
 */
export class Store {
  doc!: Y.Doc;
  marks!: Y.Map<Mark>;
  /** 房间共享回放状态（fileId / playing / baseTMs / speed / updatedAt / by） */
  replayState!: Y.Map<unknown>;
  undo!: Y.UndoManager;
  ready: Promise<void> = Promise.resolve();
  room: RoomInfo | null = null;
  provider: WebsocketProvider | null = null;
  status: SyncStatus = "local";
  lecturer: number | null = null;
  lectureReady = false;
  private lectureListeners: (() => void)[] = [];
  private idb: IndexeddbPersistence | null = null;
  private listeners: (() => void)[] = [];
  private docListeners: (() => void)[] = [];
  private statusListeners: ((s: SyncStatus) => void)[] = [];

  constructor() {
    this.open("local-default", null);
  }

  private fire = () => {
    for (const f of this.listeners) f();
  };

  get isLecturer() {
    return this.lecturer !== null && this.lecturer === this.provider?.awareness.clientID;
  }

  get watchingLecture() {
    return this.lecturer !== null && !this.isLecturer;
  }

  onLecture(fn: () => void) {
    this.lectureListeners.push(fn);
  }

  toggleLecture() {
    if (!this.lectureReady || this.watchingLecture || !this.provider?.synced) return;
    this.provider.ws?.send(new Uint8Array([4, this.isLecturer ? 2 : 1]));
  }

  private setLecture(id: number | null, ready: boolean) {
    if (this.lecturer === id && this.lectureReady === ready) return;
    this.lecturer = id;
    this.lectureReady = ready;
    for (const fn of this.lectureListeners) fn();
  }

  private open(name: string, room: RoomInfo | null) {
    this.provider?.destroy();
    this.idb?.destroy();
    this.undo?.destroy();
    this.marks?.unobserve(this.fire);
    this.doc?.destroy();
    this.doc = new Y.Doc();
    this.marks = this.doc.getMap<Mark>("marks");
    this.replayState = this.doc.getMap<unknown>("replay");
    // 只追踪本地改动：远端同步来的更新不会进撤销栈
    this.undo = new Y.UndoManager(this.marks, { captureTimeout: 300 });
    this.marks.observe(this.fire);
    this.undo.on("stack-item-added", this.fire);
    this.undo.on("stack-item-popped", this.fire);
    this.idb = new IndexeddbPersistence(`ba-sandbox:${name}`, this.doc);
    this.ready = this.idb.whenSynced.then(() => undefined);
    this.room = room;
    this.provider = null;
    this.setLecture(null, false);
    if (room) {
      const url = new URL("ws", location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      // 密钥放在子协议里，不进网址（访问日志里只有 room id）
      // 同一浏览器的其他标签页也经服务器同步，遵循同一个讲解席位。
      const p = this.provider = new WebsocketProvider(url.href.replace(/\/$/, ""), room.id, this.doc, {
        protocols: ["ba-sandbox", `k${room.key}`], disableBc: true,
      });
      p.messageHandlers[4] = (_, decoder) => {
        if (this.provider !== p) return;
        const id = readVarUint(decoder);
        this.setLecture(id === 0 ? null : id - 1, true);
      };
      this.setStatus("connecting");
      p.on("status", ({ status }) => {
        if (this.provider !== p) return;
        if (status === "connected") p.ws?.send(new Uint8Array([4, 0]));
        else this.setLecture(null, false);
        this.setStatus(status);
      });
    } else this.setStatus("local");
    for (const f of this.docListeners) f();
    this.fire();
  }

  private setStatus(s: SyncStatus) {
    this.status = s;
    for (const f of this.statusListeners) f(s);
  }

  /** 进入房间；carry = 带进房间的标注（新建房间时把当前地图的标注带进去） */
  async joinRoom(key: string, carry: Mark[] = []) {
    const room = { key, id: await roomId(key) };
    this.open(`room:${room.id}`, room);
    if (carry.length) {
      const p = this.provider!;
      const put = () => this.doc.transact(() => carry.forEach((m) => this.marks.has(m.id) || this.marks.set(m.id, m)));
      if (p.synced) put();
      else p.once("sync", put);
    }
  }

  leaveRoom() {
    this.open("local-default", null);
  }

  /** 文档切换（进出房间）后回调，用来重新挂在线状态等 */
  onDocChange(fn: () => void) {
    this.docListeners.push(fn);
  }

  onStatus(fn: (s: SyncStatus) => void) {
    this.statusListeners.push(fn);
  }

  forMap(slug: string): Mark[] {
    const out: Mark[] = [];
    this.marks.forEach((m) => m.map === slug && out.push(m));
    return out.sort((a, b) => a.at - b.at);
  }

  /** 新增、删除这类一次性操作各自成为单独的撤销步骤；只有 update（拖动单位）在 300 ms 内连续时会合并 */
  private discrete(fn: () => void) {
    this.undo.stopCapturing();
    fn();
    this.undo.stopCapturing();
  }

  add(m: Omit<Mark, "id" | "at">): Mark {
    const mark: Mark = { ...m, id: crypto.randomUUID(), at: Date.now() };
    this.discrete(() => this.marks.set(mark.id, mark));
    return mark;
  }

  update(id: string, patch: Partial<Mark>) {
    const m = this.marks.get(id);
    if (m) this.marks.set(id, { ...m, ...patch });
  }

  remove(ids: string[]) {
    this.discrete(() => this.doc.transact(() => ids.forEach((id) => this.marks.delete(id))));
  }

  clearMap(slug: string) {
    this.remove(this.forMap(slug).map((m) => m.id));
  }

  /** 每次变化回调一次（含远端同步、撤销，以及进出房间） */
  onChange(fn: () => void) {
    this.listeners.push(fn);
  }

  exportJSON(): string {
    const marks: Mark[] = [];
    this.marks.forEach((m) => marks.push(m));
    return JSON.stringify({ format: "ba-sandbox", version: 1, exportedAt: new Date().toISOString(), marks }, null, 1);
  }

  /** 合并导入：同 id 覆盖，返回导入条数 */
  importJSON(text: string): number {
    const d = JSON.parse(text);
    const list: Mark[] = Array.isArray(d) ? d : d.marks;
    if (!Array.isArray(list)) throw new Error("不是沙盘方案文件");
    this.doc.transact(() => {
      for (const m of list) {
        if (!m || typeof m.map !== "string" || !Array.isArray(m.pts)) continue;
        const id = typeof m.id === "string" ? m.id : crypto.randomUUID();
        this.marks.set(id, { ...m, id, at: m.at ?? Date.now() });
      }
    });
    return list.length;
  }
}
