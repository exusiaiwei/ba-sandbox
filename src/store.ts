// 标注存储（本地方案 / 房间），见 Store 注释。
import * as Y from "yjs";
import { packRevision } from "./map-pack-id.ts";
import type { WebsocketProvider } from "y-websocket";
import type { Environment } from "./environment.ts";
import { matchesReplayVersion } from "./room-protocol.ts";
import { RoomSession } from "./room-session.ts";
import type { RoomRecording } from "./room-table.ts";
import { LocalPlans, type LocalPlan } from "./local-plans.ts";
import { assertPlanCompatible, makePlan, parsePlanImport, serializePlan, type PlanDocument } from "./plan-document.ts";

import type { Mark, SceneStorage } from "./scene-contract.ts";
import { YjsSceneStorage } from "./yjs-storage.ts";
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
  return { storage: new YjsSceneStorage(doc), connection };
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
  private sceneFrozen = false;
  get doc() { return this.active.storage.doc; }
  get marks() { return this.active.storage.marks; }
  get undo() { return this.active.storage.history; }
  get sceneStorage(): SceneStorage { return this.active.storage; }
  get sceneId(): string {
    return this.active.connection?.binding.documentId ?? this.current?.plan.documentId ?? this.doc.guid;
  }
  replayState = this.doc.getMap<unknown>("replay");
  provider: WebsocketProvider | null = null;
  status: SyncStatus = "local";
  lecturer: number | null = null;
  lectureReady = false;
  private lectureListeners: (() => void)[] = [];
  private listeners: (() => void)[] = [];
  private docListeners: (() => void)[] = [];
  private statusListeners: ((s: SyncStatus) => void)[] = [];
  private roomListeners: (() => void)[] = [];
  private activityListeners: (() => void)[] = [];
  beforePlanChange?: () => boolean;

  constructor() {
    this.active.storage.attach(this.canWrite, this.fire);
  }

  // 尚在下载、或新录像打开失败时，保留旧画面供查看，但不能往上一个场景落笔。
  get switchingReplay() {
    return !!this.table?.activity && this.table.activity.replay?.replayId !== this.shared?.replayId;
  }
  get replayVersionMismatch() {
    const recording = this.table?.activity?.replay;
    return !!recording && !matchesReplayVersion(recording, this.site);
  }
  // 从收到房间推演通知起冻结规划，覆盖按需载入推演界面和首帧的间隙。
  private canWrite = () => !this.sceneFrozen && !this.readOnly && !this.switchingReplay && !this.table?.battle?.state;

  /** 私看期间只编辑 EditorSession 的临时批注，规划本身保持同步。 */
  setSceneFrozen(frozen: boolean) {
    if (this.sceneFrozen === frozen) return;
    this.sceneFrozen = frozen;
    this.active.storage.endDrag();
  }

  get room() { return this.plan.connection?.room ?? null; }
  get localPlan() { return this.current?.plan; }
  get shared() { return this.active.connection?.binding.replay; }
  get readOnly() { return this.active.connection?.binding.permission === "read" || this.status === "obsolete"; }
  get roomProvider() { return this.plan.connection?.provider ?? null; }
  get table() { return this.plan.connection?.table; }
  get isLecturer() { return this.lecturer !== null && this.lecturer === this.roomProvider?.awareness.clientID; }
  get watchingLecture() { return this.lecturer !== null && !this.isLecturer; }

  onLecture(fn: () => void) { this.lectureListeners.push(fn); }
  onRoomChange(fn: () => void) { this.roomListeners.push(fn); }
  onActivity(fn: () => void) { this.activityListeners.push(fn); }
  private activityChanged = () => { for (const fn of this.activityListeners) fn(); };
  private fire = () => { for (const fn of this.listeners) fn(); };

  toggleLecture() {
    if (this.readOnly || !this.lectureReady || this.watchingLecture || !this.roomProvider?.synced) return;
    this.roomProvider.ws?.send(new Uint8Array([4, this.isLecturer ? 2 : 1]));
  }

  private state = (changed = false) => {
    const link = this.active.connection;
    const plan = this.plan.connection;
    const status = link?.status === "obsolete" || plan?.status === "obsolete" ? "obsolete"
      : plan && plan.status !== "connected" ? plan.status : link?.status ?? "local";
    const lecturer = plan?.lecturer ?? null;
    const ready = !!plan?.lectureReady;
    const notify = changed || this.status !== status;
    const lecture = changed || (notify && status === "obsolete") || this.lecturer !== lecturer || this.lectureReady !== ready;
    this.status = status;
    this.lecturer = lecturer;
    this.lectureReady = ready;
    if (notify) for (const f of this.statusListeners) f(status);
    if (lecture) for (const f of this.lectureListeners) f();
  };

  // 断开同步时保留纯批注快照。退出/换片不销毁唯一副本，不落盘也不回灌房间。
  readonly interruptedNotes: string[] = [];

  private show(next: Target) {
    if (this.active === next) return;
    if (this.shared && this.status === "obsolete" && this.marks.size) {
      this.interruptedNotes.push(this.exportAnnotations());
    }
    if (this.active !== this.plan && this.active.connection) this.active.connection.onState = undefined;
    this.active.storage.detach();
    this.active = next;
    this.status = next.connection?.status ?? "local";
    this.replayState = this.doc.getMap("replay");
    this.provider = next.connection?.provider ?? null;
    if (next.connection) next.connection.onState = this.state;
    this.active.storage.attach(this.canWrite, this.fire);
    for (const f of this.docListeners) f();
    this.state(true);
    this.fire();
  }

  async initialize(site: Environment, autoRecover = true) {
    this.site = site;
    this.plans = new LocalPlans(site);
    this.activateLocal(await this.plans.restore(autoRecover));
  }

  private activateLocal(plan: LocalPlan) {
    const previous = this.current;
    const last = this.local;
    if (this.beforePlanChange?.() === false) {
      void plan.close();
      throw new DOMException("保留当前复盘", "AbortError");
    }
    this.current = plan;
    this.local = this.plan = target(plan.doc);
    this.show(this.local);
    if (previous) void previous.close();
    else last.storage.doc.destroy();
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
      const next = target(link.doc, link);
      if (!this.replacePlan(next)) {
        link.close();
        throw new DOMException("保留当前复盘", "AbortError");
      }
      // 加入房间不表示同意分享本机地图或其上的标注。
      const seed = carry.filter(mark => !packRevision(mark.map));
      if (seed.length) next.storage.merge(seed, false);
    } finally { if (this.joining === request) this.joining = undefined; }
  }

  leaveRoom() {
    this.joining?.abort();
    return this.plan === this.local || this.replacePlan(this.local);
  }

  private replacePlan(next: Target) {
    if (this.beforePlanChange?.() === false) return false;
    this.leaveShared();
    const old = this.plan;
    if (old.connection?.table) old.connection.table.onChange = undefined;
    this.plan = next;
    if (next.connection?.table) next.connection.table.onChange = this.activityChanged;
    this.show(next);
    for (const fn of this.roomListeners) fn();
    this.activityChanged();
    old.connection?.close();
    return true;
  }

  async prepareShared(invite: RoomRecording, create: boolean, signal: AbortSignal, env: Environment) {
    const link = this.plan.connection;
    if (!link?.provider.synced) throw new Error("等待规划房间连接");
    if (create && (link.binding.permission !== "write" || this.readOnly)) throw new Error("当前房间只读");
    if (!matchesReplayVersion(invite, env)) {
      throw new Error("沙盘版本不同。请等大家结束复盘，全员刷新后再打开录像。");
    }
    const { replayId, envId, mapSlug, mapRevision, fileId } = invite;
    const session = await RoomSession.connect(link.room, this.site.envId, signal, {
      instanceId: link.binding.instanceId, replay: { replayId, envId, mapSlug, mapRevision, fileId }, create,
    });
    if (this.plan.connection !== link || !link.provider.synced || (!create && this.table?.activity?.replay?.replayId !== replayId)) {
      session.close();
      throw new Error("房间或录像已变更，请重试");
    }
    return session;
  }

  enterShared(session: RoomSession) {
    const old = this.active;
    if (old.connection === session) return;
    this.show(target(session.doc, session));
    if (old !== this.plan) old.connection?.close();
  }

  leaveShared() {
    const old = this.active;
    if (old === this.plan) return;
    this.show(this.plan);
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
    return this.active.storage.list(slug);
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

  /** 导出批注和手摆单位，按站点同版底图恢复，并保留复盘来源。 */
  exportAnnotations() {
    const replay = this.shared;
    if (!replay || this.status !== "obsolete") throw new Error("当前没有待导出的失效复盘");
    const plan = makePlan(this.site, this.forMap(replay.mapSlug));
    plan.source = { documentId: this.sceneId, envId: replay.envId, mapRevisions: { [replay.mapSlug]: replay.mapRevision } };
    plan.title = "共享复盘批注";
    return serializePlan(plan);
  }

  importJSON(text: string) {
    const { plan, skipped } = parsePlanImport(text);
    return this.mergePlan(plan, skipped);
  }

  mergePlan(plan: PlanDocument, skipped = 0) {
    if (!this.sceneStorage.writable || this.shared) throw new Error("当前文档不能合并规划");
    assertPlanCompatible(plan, this.site);
    if (plan.unresolved?.length) throw new Error("此档仍含未确认条目，请另存副本");
    // 以确认后、同步事务写入前的实际文档为准，跨地图按相同 ID 覆盖。
    const overwritten = plan.marks.filter(mark => this.marks.has(mark.id)).length;
    if (plan.marks.length) this.active.storage.merge(plan.marks, true);
    return { added: plan.marks.length - overwritten, overwritten, skipped };
  }
}
