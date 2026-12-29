// 工具事件转换为场景命令。编辑器不拥有标记、事务或撤销栈。
import { createPlanningSession, validateUnit } from "./planning-session.ts";
import { createScenario } from "./scenario.ts";
import { matchesReplayVersion } from "./room-protocol.ts";
import type { HeightField } from "./heightfield.ts";
import type { Environment } from "./environment.ts";
import type { MapData } from "./maps.ts";
import type { Mark, MarkPatch, MarkUpdate, PlanningSession, Scenario, ScenarioCommand, SceneStorage } from "./scene-contract.ts";
import type { Store } from "./store.ts";
import type { UnitCatalog } from "./units.ts";

type Documents = Pick<Store, "sceneId" | "sceneStorage" | "shared" | "onChange" | "onDocChange" | "setSceneFrozen">;

export class EditorSession {
  private readonly documents: Documents;
  private readonly replayCatalog?: () => UnitCatalog;
  private site?: { map: MapData; environment: Environment; buildingData?: ArrayBuffer; terrain?: HeightField };
  private plan?: PlanningSession;
  private privateNotes?: Scenario;
  private sharedNotes?: Scenario;
  private listeners: (() => void)[] = [];
  private targetListeners: (() => void)[] = [];
  private lifetime = new AbortController();
  private byId = new Map<string, Mark>();
  private previous?: readonly Mark[];

  constructor(documents: Documents, replayCatalog?: () => UnitCatalog) {
    this.replayCatalog = replayCatalog;
    this.documents = documents;
    documents.onDocChange(() => this.invalidate());
    documents.onChange(() => {
      if (!this.privateNotes) this.changed();
    });
  }

  bindMap(map: MapData, environment: Environment, buildingData?: ArrayBuffer, terrain?: HeightField) {
    this.site = { map, environment, buildingData, terrain };
    this.invalidate();
  }

  get privateReplay() { return !!this.privateNotes; }
  private get matchesSharedMap() {
    const scope = this.documents.shared;
    return !!scope && !!this.site && scope.mapSlug === this.site.map.info.slug
      && matchesReplayVersion(scope, this.site.environment);
  }
  get unitToolsEnabled() {
    return !this.inReplay || (this.privateReplay ? !!this.replayCatalog : this.writable);
  }
  get writable() {
    return this.privateReplay || ((!this.documents.shared || this.matchesSharedMap) && this.documents.sceneStorage.writable);
  }
  get inReplay() { return this.privateReplay || !!this.documents.shared; }

  /** 和 Node 规划入口使用同一实现。fork 返回与编辑器生命周期无关的内存副本。 */
  get planning(): PlanningSession {
    if (!this.site || this.inReplay) throw new Error("当前没有可编辑的规划地图");
    if (!this.plan) {
      const { map, environment } = this.site;
      this.plan = createPlanningSession({
        ...this.site, id: this.documents.sceneId, storage: this.documents.sceneStorage,
        mapRevision: environment.mapRevisions[map.info.slug], signal: this.lifetime.signal,
      });
    }
    return this.plan;
  }

  private target(): Scenario | undefined {
    if (this.privateNotes) return this.privateNotes;
    if (!this.site) return;
    if (this.documents.shared) {
      // 共享文档与场景可能分两步切换。底图、录像环境都匹配才显示和编辑。
      if (!this.matchesSharedMap) return;
      const { map, environment } = this.site;
      return this.sharedNotes ??= this.notes(this.documents.sceneId, map.info.slug,
        () => environment.catalog, this.documents.sceneStorage);
    }
    return this.planning;
  }

  // 手摆棋子只进批注。私看允许换表，共享固定使用房间协商的站点目录。
  private notes(id: string, map: string, catalog?: () => UnitCatalog, storage?: SceneStorage) {
    return createScenario({
      id, map, storage, annotations: !catalog,
      validate: catalog ? (mark, placing) => {
        if (mark.route || mark.type === "rubble") throw new Error("回放批注不能改变地形或规划机动路线");
        if (mark.type !== "unit") return;
        validateUnit(mark, catalog());
        if (placing && this.site) {
          const [w, h] = this.site.map.info.size;
          if (mark.pts.some(([x, y]) => x < 0 || y < 0 || x > w || y > h)) throw new Error("标记坐标超出地图范围");
        }
      } : undefined,
    });
  }

  enterReplay(map: string, id: string = crypto.randomUUID()) {
    this.privateNotes = this.notes(id, map, this.replayCatalog);
    this.documents.setSceneFrozen(true);
    this.invalidate();
    this.changed();
  }

  leaveReplay() {
    if (!this.privateNotes) return;
    this.privateNotes = undefined;
    this.documents.setSceneFrozen(false);
    this.invalidate();
    this.changed();
  }

  invalidate() {
    this.lifetime.abort(new Error("规划场景已切换，请重新获取会话"));
    this.lifetime = new AbortController();
    this.plan = this.sharedNotes = this.previous = undefined;
    this.byId.clear();
    for (const fn of this.targetListeners) fn();
  }

  capture() {
    const { signal } = this.lifetime;
    return () => !signal.aborted;
  }

  onTargetChange(fn: () => void) { this.targetListeners.push(fn); }
  onChange(fn: () => void) { this.listeners.push(fn); }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  private apply(command: ScenarioCommand) {
    const target = this.target();
    if (!target || !target.execute(command)) return false;
    // 协作文档自行通知本地和远端变化；内存批注只通知本机。
    if (target === this.privateNotes) this.changed();
    return true;
  }

  forMap(map: string): Mark[] {
    const snapshot = this.target()?.observe();
    return snapshot?.map === map ? snapshot.marks.slice() : [];
  }

  get(id: string) {
    const marks = this.target()?.observe().marks;
    if (this.previous !== marks) {
      this.previous = marks;
      this.byId.clear();
      if (marks) for (const m of marks) this.byId.set(m.id, m);
    }
    return this.byId.get(id);
  }

  add(m: Omit<Mark, "id" | "at">): Mark {
    const mark: Mark = { ...m, id: crypto.randomUUID(), at: Date.now() };
    if (!this.apply({ type: "put", mark })) throw new Error("当前场景无法新增标记");
    return mark;
  }

  addMany(entries: readonly Omit<Mark, "id" | "at">[]) {
    const at = Date.now();
    const marks = entries.map(m => ({ ...m, id: crypto.randomUUID(), at }));
    return this.apply({ type: "putMany", marks }) ? marks : [];
  }

  updateMany(updates: readonly MarkUpdate[], dragId?: string) {
    return this.apply({ type: "updateMany", updates, dragId });
  }

  update(id: string, patch: MarkPatch, dragId?: string) { return this.apply({ type: "update", id, patch, dragId }); }
  remove(ids: string[]) { return this.apply({ type: "remove", ids }); }
  clearMap(map: string) {
    if (this.target()?.observe().map === map) this.apply({ type: "clear" });
  }

  readonly undo = {
    canUndo: () => this.target()?.observe().canUndo ?? false,
    canRedo: () => this.target()?.observe().canRedo ?? false,
    undo: () => this.apply({ type: "undo" }),
    redo: () => this.apply({ type: "redo" }),
  };
}
