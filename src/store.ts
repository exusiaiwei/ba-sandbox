// 标注存储（本地方案 / 房间），见 Store 注释。
import type { RoutePlan } from "./route";
import * as Y from "yjs";
import type { WebsocketProvider } from "y-websocket";
import type { Environment } from "./environment.ts";
import { RoomSession, readInvitation, type ReplayInvitation } from "./room-session.ts";
import { LocalPlans, type LocalPlan } from "./local-plans.ts";
import { assertPlanCompatible, makePlan, parsePlan, serializePlan, type PlanDocument } from "./plan-document.ts";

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

export type SyncStatus = "local" | "connecting" | "connected" | "disconnected" | "obsolete";

export async function roomId(key: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

export function newRoomKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function target(doc: Y.Doc, connection?: RoomSession) {
  const marks = doc.getMap<Mark>("marks");
  // Yjs 默认只追踪当前标签页发起的编辑。切去复盘时规划撤销栈保留在原对象上。
  const undo = new Y.UndoManager(marks, { captureTimeout: 300 });
  return { doc, marks, undo, connection };
}
type Target = ReturnType<typeof target>;

/** 本地方案、房间规划、共享复盘各自有独立的文档和撤销栈。私看只在 EditorSession 中写批注。 */
export class Store {
  private local = target(new Y.Doc());
  private plan = this.local;
  private active = this.plan;
  private current?: LocalPlan;
  private site!: Environment;
  plans!: LocalPlans;
  private joining?: AbortController;
  private changing = false;
  doc = this.active.doc;
  marks = this.active.marks;
  undo = this.active.undo;
  replayState = this.doc.getMap<unknown>("replay");
  provider: WebsocketProvider | null = null;
  status: SyncStatus = "local";
  lecturer: number | null = null;
  lectureReady = false;
  private lectureListeners: (() => void)[] = [];
  private listeners: (() => void)[] = [];
  private docListeners: (() => void)[] = [];
  private statusListeners: ((s: SyncStatus) => void)[] = [];
  private inviteListeners: (() => void)[] = [];
  beforePlanChange?: () => void;

  constructor() {
    this.marks.observe(this.fire);
    this.undo.on("stack-item-added", this.fire);
    this.undo.on("stack-item-popped", this.fire);
  }

  get room() { return this.plan.connection?.room ?? null; }
  get localPlan() { return this.current?.plan; }
  get shared() { return this.active.connection?.binding.replay; }
  get readOnly() { return this.active?.connection?.binding.permission === "read" || this.status === "obsolete"; }
  get invitation() { return readInvitation(this.plan.connection?.invitations.get("latest")); }
  get isLecturer() { return this.lecturer !== null && this.lecturer === this.provider?.awareness.clientID; }
  get watchingLecture() { return this.lecturer !== null && !this.isLecturer; }

  onLecture(fn: () => void) { this.lectureListeners.push(fn); }
  onInvitation(fn: () => void) { this.inviteListeners.push(fn); }
  private inviteChanged = () => { for (const fn of this.inviteListeners) fn(); };
  private fire = () => { for (const fn of this.listeners) fn(); };

  toggleLecture() {
    if (this.readOnly || !this.lectureReady || this.watchingLecture || !this.provider?.synced) return;
    this.provider.ws?.send(new Uint8Array([4, this.isLecturer ? 2 : 1]));
  }

  private state = (changed = false) => {
    const link = this.active.connection;
    const status = link?.status ?? "local";
    const lecturer = link?.lecturer ?? null;
    const ready = !!link?.lectureReady;
    const notify = changed || this.status !== status;
    const lecture = changed || this.lecturer !== lecturer || this.lectureReady !== ready;
    this.status = status;
    this.lecturer = lecturer;
    this.lectureReady = ready;
    if (notify) for (const f of this.statusListeners) f(status);
    if (lecture) for (const f of this.lectureListeners) f();
  };

  private show(next: Target) {
    if (this.active === next) return;
    if (this.active.connection) this.active.connection.onState = undefined;
    this.marks.unobserve(this.fire);
    this.undo.off("stack-item-added", this.fire);
    this.undo.off("stack-item-popped", this.fire);
    this.active = next;
    this.doc = next.doc;
    this.marks = next.marks;
    this.undo = next.undo;
    this.replayState = next.doc.getMap("replay");
    this.provider = next.connection?.provider ?? null;
    if (next.connection) next.connection.onState = this.state;
    this.marks.observe(this.fire);
    this.undo.on("stack-item-added", this.fire);
    this.undo.on("stack-item-popped", this.fire);
    for (const f of this.docListeners) f();
    this.state(true);
    this.inviteChanged();
    this.fire();
  }

  async initialize(site: Environment) {
    this.site = site;
    this.plans = new LocalPlans(site);
    this.activateLocal(await this.plans.restore());
  }

  private activateLocal(plan: LocalPlan) {
    const previous = this.current;
    const last = this.local;
    this.beforePlanChange?.();
    this.current = plan;
    this.local = this.plan = target(plan.doc);
    this.show(this.local);
    last.undo.destroy();
    if (previous) void previous.close();
    else last.doc.destroy();
  }

  async changeLocal(open: () => Promise<LocalPlan>) {
    if (this.room || this.joining || this.changing) throw new Error("请先完成当前的方案切换或退出房间");
    this.changing = true;
    try { this.activateLocal(await open()); }
    finally { this.changing = false; }
  }

  async joinRoom(key: string, carry: Mark[] = []) {
    if (this.changing) throw new Error("正在打开本机方案");
    this.joining?.abort();
    const request = this.joining = new AbortController();
    try {
      const room = { key, id: await roomId(key) };
      const link = await RoomSession.connect(room, this.site.envId, request.signal);
      if (request.signal.aborted) { link.close(); request.signal.throwIfAborted(); }
      this.replacePlan(target(link.doc, link));
      if (carry.length && !this.readOnly) {
        this.doc.transact(() => carry.forEach(m => { if (!this.marks.has(m.id)) this.marks.set(m.id, m); }));
      }
    } finally { if (this.joining === request) this.joining = undefined; }
  }

  leaveRoom() {
    this.joining?.abort();
    if (this.plan !== this.local) this.replacePlan(this.local);
  }

  private replacePlan(next: Target) {
    this.beforePlanChange?.();
    this.leaveShared();
    const old = this.plan;
    old.connection?.invitations.unobserve(this.inviteChanged);
    this.plan = next;
    next.connection?.invitations.observe(this.inviteChanged);
    this.show(next);
    if (old !== this.local) {
      old.undo.destroy();
      old.connection?.close();
    }
  }

  async prepareShared(invite: ReplayInvitation, create: boolean, signal: AbortSignal, env: Environment) {
    const link = this.plan.connection;
    if (!link?.provider.synced) throw new Error("等待规划房间连接");
    if (create && (link.binding.permission !== "write" || this.readOnly)) throw new Error("当前房间只读");
    if (invite.envId !== env.envId || invite.mapRevision !== env.mapRevisions[invite.mapSlug] ||
        (invite.unitsRevision && invite.unitsRevision !== env.unitsRevision)) {
      throw new Error("缺少该复盘的单位、地图或规则版本，已保留当前场景");
    }
    const { replayId, envId, mapSlug, mapRevision, fileId } = invite;
    const session = await RoomSession.connect(link.room, this.site.envId, signal, {
      instanceId: link.binding.instanceId, replay: { replayId, envId, mapSlug, mapRevision, fileId }, create,
    });
    if (this.plan.connection !== link || !link.provider.synced || (!create && this.invitation?.replayId !== replayId)) {
      session.close();
      throw new Error("房间或复盘邀请已变更，请重试");
    }
    return session;
  }

  enterShared(session: RoomSession) {
    const link = this.plan.connection!;
    if (link.lecturer === link.provider.awareness.clientID) link.provider.ws?.send(new Uint8Array([4, 2]));
    link.provider.awareness.setLocalState(null);
    this.show(target(session.doc, session));
  }

  announce(invite: ReplayInvitation) {
    if (this.shared?.replayId !== invite.replayId || this.readOnly) return;
    this.plan.connection?.invitations.set("latest", invite);
  }

  leaveShared() {
    const old = this.active;
    if (old === this.plan) return;
    this.show(this.plan);
    old.undo.destroy();
    old.connection?.close();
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
    if (this.readOnly) return;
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
    if (this.readOnly) return;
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
    if (this.shared) throw new Error("请先退出共享复盘");
    if (!this.room && this.current) return serializePlan(this.current.snapshot());
    return serializePlan(makePlan(this.site, Array.from(this.marks.values()), this.plan.connection?.binding.documentId));
  }

  importJSON(text: string) { return this.mergePlan(parsePlan(text)); }

  mergePlan(plan: PlanDocument) {
    if (this.readOnly || this.shared) throw new Error("当前文档不能合并规划");
    assertPlanCompatible(plan, this.site);
    if (plan.unresolved?.length) throw new Error("此档仍含未确认条目，请另存副本");
    this.discrete(() => this.doc.transact(() => {
      for (const m of plan.marks) this.marks.set(m.id, m);
    }));
    return plan.marks.length;
  }
}
