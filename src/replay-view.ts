// 回放视图协调地图切换、帧取样、军标、选区和战报。时钟、进度同步与实例绘制独立管理。
import { renderOverviewCard } from "./shell/overview";
import { SkullLayer } from "./effects/skull.ts";
import { ReplayMeshes } from "./replay-meshes";
import { FOREST, type HeightField, type RubbleFootprint, type SmokePuff } from "./heightfield";
import { helicopterEye } from "./helicopter";
import { activityBins } from "./replay-activity";
import { downloadReplay, observeReplayProgress } from "./replay-sync";
import { ReplayController } from "./replay-controller";
import { ReplayColors, type Team } from "./replay-colors";
import { getFieldPalette } from "./appearance";
import { iconTint, unitIcon } from "./icons";
import type { EnamelFinish } from "./board/enamel.ts";
import type { MapInfo } from "./maps";
import type { Environment } from "./environment";
import { bindReplayScene, rebindReplayUnits, replayMap, type ReplayBinding } from "./replay-binding";
import { catalogLab, ReplayCatalogUI, readUnitTable } from "./replay-catalog-ui";
import { impactTrack, type VisualFrame } from "./replay-impacts.ts";
import { createReplayTimeline, type ReplayTimeline } from "./replay-timeline";
import { formatDist, sightPresets, type Overlay, type ViewshedPreset } from "./overlay";
import { describeCrit } from "./plate-hud";
import { BoardLayer } from "./board/layer.ts";
import { createPiece, type Piece } from "./board/renderer.ts";
import "./plate-hud.css";
import {
  computeLiveKD,
  computeSorties,
  decodeReplayRaw,
  isReplayObserver,
  trackBaseDef,
  peekReplayZip,
  samplePlayerEcon,
  squadAliveMen,
  trackUnitDef,
  type ParsedReplay,
  type ReplayUnitTrack,
  type SampledUnit,
} from "./replay";
import type { BuildingHit, Scenery } from "./scenery";
import type { Store } from "./store";
import type { RoomRecording } from "./room-table";
import type { RoomSession } from "./room-session";
import { UI_ICONS } from "./ui-icons";
import { statIconSvg } from "./game-icons";
import { CAT_ORDER, CAT_ZH, unitModSummary, type UnitDef } from "./units";
import type { View } from "./view";
import { TeamFog, type GroundObserver } from "./team-fog";

// 实时统计会反复命中同一结果，别让未变的文字和计分条也重新排版。
function liveText(el: HTMLElement | null, text: string) {
  if (el && el.textContent !== text) el.textContent = text;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fmtPts(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
  return String(Math.round(v));
}

function phaseLabel(tMs: number): string {
  const s = tMs / 1000;
  if (s < 60) return "部署阶段";
  if (s <= 960) return "Phase 1";
  if (s <= 1860) return "Phase 2";
  return "Phase 3";
}

function fmtKdRatio(killPts: number, lossPts: number): { text: string; short: string; cls: "good" | "mid" | "bad" | "zero" } {
  if (killPts <= 0 && lossPts <= 0) return { text: "KD —", short: "—", cls: "zero" };
  if (lossPts <= 0) return { text: "KD ∞", short: "∞", cls: "good" };
  const v = killPts / lossPts;
  const cls = v >= 1.15 ? "good" : v <= 0.85 ? "bad" : "mid";
  return { text: `KD ${v.toFixed(2)}`, short: v.toFixed(2), cls };
}

const SUPPLY_ICON_SVG = `<svg class="ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8l8-4 8 4v8l-8 4-8-4V8z"/><path d="M4 8l8 4 8-4"/><path d="M12 12v8"/></svg>`;

export interface ReplayHost {
  siteEnvironment(): Environment;
  currentSlug(): string;
  onLocalCamera(): void;
  onInspectUnit?(): void;
  onOpenDrawer?(): void;
  prepareMap(slug: string, env: Environment, signal: AbortSignal): Promise<{
    info: MapInfo;
    activate(privateOnly: boolean): void;
    release(): void;
  }>;
  enterReplay(): void;
  /** 先安装原规划图。返回的回调在播放器释放后切回规划文档与操作。 */
  restorePlanningMap(): () => void;
  onCatalogChange(env: Environment): void;
  setLoading(text: string | null): void;
}

export class ReplayPlayer {
  /** 仅本机的回放剪影试样。未指定时沿用外观包。 */
  enamelFinish?: EnamelFinish;
  private readonly meshes: ReplayMeshes;
  private fog: TeamFog;
  private readonly board: BoardLayer<number>;
  private labelPool = new Map<number, {
    id: number;
    el: HTMLElement;
    piece: Piece;
    baseTitle: string;
    statusSig: string;
  }>();
  private supplyPool = new Map<number, HTMLElement>();
  private labelRoot: HTMLElement;
  private skulls: SkullLayer;

  private replay: ParsedReplay | null = null;
  private frame: VisualFrame | null = null;
  private present: ReturnType<typeof impactTrack> | null = null;
  private timeline: ReplayTimeline | null = null;
  private binding: ReplayBinding | null = null;
  private readonly table: ReplayCatalogUI;
  private readonly playback: ReplayController;
  private showTracers = true;
  private showSmokes = true;
  private showSupplies = true;
  private showUnitNames = true;
  private catFilter: "all" | UnitDef["cat"] = "all";
  private killCatRole: "any" | "killer" | "victim" = "any";
  private colors = new ReplayColors([], 0);
  private selfByTeam: [number?, number?] = [];
  private colorPrefKey = "";
  private teamView: "all" | 0 | 1 = "all";
  private showTeamFog = true;
  private hideUnspotted = true;
  private spottedMissiles: ReadonlyMap<number, number> = new Map();
  private spottedUnits: ReadonlySet<number> = new Set();
  private spottedSupplies: ReadonlySet<number> = new Set();
  private lastFogSync = 0;
  private drawerOpen = true;
  private activeTab: "overview" | "kills" | "sorties" = "overview";
  private kdScope: "live" | "full" = "live";
  private killHighOnly = false;
  private killFollowPlayer = true;
  private filterPlayerId: number | null = null;
  private selectedNetId: number | null = null;
  private hoveredNetId: number | null = null;
  private followSelected = false;
  private inspectOpts: { rings: boolean; viewshed: boolean; preset: ViewshedPreset } = {
    rings: true,
    viewshed: true,
    preset: "dual",
  };
  private lastUiSync = 0;
  private lastKdSync = 0;
  private lastSelSync = 0;
  private scrubPending = false;

  // 房间共享回放状态
  private pending: { controller: AbortController; fileId: string | null; privateOnly: boolean } | null = null;
  transfer?: { step: "upload" | "download" | "decode" | "error"; percent?: number };
  private loadingRecording?: string;
  private detachRoomSync?: () => void;

  constructor(
    private view: View,
    private overlay: Overlay,
    private scenery: Scenery,
    private store: Store,
    private host: ReplayHost,
  ) {
    this.playback = new ReplayController(store, {
      frame: () => performance.now(), wall: () => Date.now() + (store.table?.offset ?? 0),
    });
    this.playback.onPublish = progress => {
      void store.table?.change({ action: "progress", ...progress }).catch(() => this.applyRoomState());
      this.updateSyncTag();
    };
    this.meshes = new ReplayMeshes(view);
    this.fog = new TeamFog(view, this.meshes.group);
    this.table = new ReplayCatalogUI(() => host.siteEnvironment(), next => this.rebind(next));

    this.labelRoot = $("replayLabels");
    this.skulls = new SkullLayer(this.labelRoot);
    this.board = new BoardLayer(this.labelRoot, () => this.placeLabels());
    this.bindUI();
    store.beforePlanChange = () => {
      this.cancelLoad();
      return !this.active || this.exit();
    };
    store.onDocChange(() => {
      this.detachRoomSync?.();
      this.detachRoomSync = observeReplayProgress(store, () => this.applyRoomState(), () => this.updateSyncTag());
    });
    store.onLecture(() => this.updatePermissions());
    store.onActivity(() => this.updatePermissions());
    view.onFrameStart(now => {
      if (this.scrubPending) this.previewScrub(now);
      else if (this.playing && this.playback.tick(now)) this.renderTick(now);
    });
    view.onFrame(() => this.placeLabels());
  }

  get loading() { return this.pending !== null; }

  get active(): boolean {
    return this.replay !== null;
  }

  get isPrivate() { return this.playback.isPrivate; }
  get locked() {
    return this.playback.locked || (!!this.store.room && (!this.store.table?.ready || this.store.readOnly ||
      this.store.switchingReplay));
  }
  get sharedSecond() { return this.playback.sharedSecond; }
  get playing() { return this.playback.playing; }
  get tMs() { return this.playback.tMs; }
  get speed() { return this.playback.speed; }

  /** 隐藏烟幕只关绘制，录像通视始终使用实录烟幕。 */
  activeSmokes(): SmokePuff[] {
    if (!this.replay || !this.frame) return [];
    return this.frame.smokes.map((s) => ({ x: s.x, y: s.y, r: s.r }));
  }

  activeDestroyedBuildings(): number[] {
    return [...this.frame?.destroyedBuildings ?? []];
  }

  private displayed(track: ReplayUnitTrack) {
    return this.frame?.displayUnits.find(u => u.track === track);
  }

  private sampleFrame() {
    this.frame = this.present!(this.timeline!.sample(this.tMs));
    if (this.frame.rubbleChanged) this.view.invalidateShadows();
    if (this.frame.environmentChanged) this.overlay.refreshManualSight();
  }

  /** 用户手动拖动地图时自动解除回放单位视角跟随 */
  stopFollow() {
    if (!this.followSelected) return;
    this.followSelected = false;
    const btn = $("replayCard").querySelector<HTMLButtonElement>('[data-act="follow"]');
    if (btn) {
      btn.classList.remove("on");
      btn.textContent = "跟随视角";
    }
  }

  nudge(deltaMs: number) {
    if (this.playback.nudge(deltaMs)) this.renderSeek(true);
  }

  stepSpeed(dir: -1 | 1) {
    if (this.playback.stepSpeed(dir)) this.syncSpeedBtns();
  }

  private matchesCat(track: ReplayUnitTrack): boolean {
    if (this.catFilter === "all") return true;
    const def = trackUnitDef(track);
    return def?.cat === this.catFilter;
  }

  private enemyVis(netId: number, team: 0 | 1): "show" | "ghost" | "hide" {
    if (this.teamView === "all" || team === this.teamView) return "show";
    if (this.spottedUnits.has(netId)) return "show";
    return this.hideUnspotted ? "hide" : "ghost";
  }

  private enemySupplyVis(netId: number, team: 0 | 1): "show" | "ghost" | "hide" {
    if (this.teamView === "all" || team === this.teamView) return "show";
    if (this.spottedSupplies.has(netId)) return "show";
    return this.hideUnspotted ? "hide" : "ghost";
  }

  private syncTeamVision(force = false) {
    const hf = this.view.hf;
    if (!this.replay || !this.frame || !hf || this.teamView === "all") {
      if (this.spottedMissiles.size) this.spottedMissiles = new Map();
      if (this.spottedUnits.size) this.spottedUnits = new Set();
      if (this.spottedSupplies.size) this.spottedSupplies = new Set();
      this.fog.hide();
      return;
    }
    // 点亮按当前帧查询，只有迷雾贴图限频。切换表和阵营不会沿用上一帧的集合。
    const sp = this.timeline!.spotted(this.frame.tMs, this.teamView);
    this.spottedMissiles = sp.spottedMissiles;
    this.spottedUnits = sp.spottedUnits;
    this.spottedSupplies = sp.spottedSupplies;

    const now = performance.now();
    if (!force && now - this.lastFogSync < 240) return;
    this.lastFogSync = now;
    if (!this.showTeamFog) {
      this.fog.hide();
      return;
    }

    const observers: GroundObserver[] = [];
    for (const u of this.frame.units) {
      if (!isReplayObserver(u, this.teamView, this.frame.tMs)) continue;
      if (!hf.inside(u.x, u.y)) continue;
      const def = trackUnitDef(u.track);
      if (!def || def.vision[0] <= 0) continue;
      const { eye, inBuilding, footprints } = this.resolveUnitEye(u);
      observers.push({ x: u.x, y: u.y, eye, inBuilding, footprints, optics: def.vision[0] });
    }
    this.fog.paint(observers);
  }

  private initColors(replay: ParsedReplay) {
    const { fightId, mapId, savedUtc, durationMs } = replay.header;
    this.colorPrefKey = "ba:colors:" + (fightId || [mapId, savedUtc, durationMs].join("-"));
    this.selfByTeam = [];
    let own: Team = 0;
    try {
      const saved = JSON.parse(localStorage.getItem(this.colorPrefKey) ?? "null");
      if (saved?.own === 1) own = 1;
      for (const team of [0, 1] as const) {
        const id = saved?.self?.[team];
        if (typeof id === "number" && replay.players.get(id)?.team === team) this.selfByTeam[team] = id;
      }
    } catch { /* 隐私模式或旧设置不可读时使用默认值 */ }
    this.applyColors(own, false);
  }

  private applyColors(own: Team, refresh = true) {
    if (!this.replay) return;
    this.colors = new ReplayColors(this.replay.players.values(), own, this.selfByTeam[own], getFieldPalette().labels);
    const self = this.colors.self;
    const select = $<HTMLSelectElement>("rpSelf");
    const players = [...this.replay.players.values()].filter(p => p.team === own)
      .sort((a, b) => a.slotIdx - b.slotIdx || a.id - b.id);
    select.replaceChildren(...players.map(p => new Option(p.name, String(p.id))));
    select.disabled = self === null;
    if (self !== null) select.value = String(self);
    for (const b of $("rpColors").querySelectorAll<HTMLButtonElement>("[data-own]")) {
      b.setAttribute("aria-pressed", String(b.dataset.own === String(own)));
    }
    for (const team of [0, 1] as const) {
      document.documentElement.style.setProperty(`--team-${team}`, this.colors.team(team));
      $("rpPovBar").querySelector(`[data-pov="${team}"]`)!.textContent = this.colors.name(team);
    }
    this.overlay.setOwnTeam(own);
    if (!refresh) return;
    try {
      localStorage.setItem(this.colorPrefKey, JSON.stringify({ own, self: this.selfByTeam }));
    } catch { /* 禁用存储时仍然可以切换本次配色 */ }
    this.redrawColors();
  }

  /** 只换视觉色板，保留本人、阵营、时间轴与观察视角。 */
  refreshPalette() {
    if (!this.replay) return;
    this.applyColors(this.colors.own, false);
    this.redrawColors();
  }

  private redrawColors() {
    this.refreshIcons();
    this.syncSelectionOverlay();
    this.syncLifeBar();
    if (this.activeTab !== "sorties") this.renderDrawer();
    this.view.requestRender();
  }

  private syncPovBtns() {
    const val = String(this.teamView);
    for (const b of $("rpPovBar").querySelectorAll<HTMLButtonElement>("button[data-pov]")) {
      b.classList.toggle("on", b.dataset.pov === val);
    }
    $("rpFowBar").hidden = this.teamView === "all";
  }

  /** 收起/展开左侧战报抽屉（例如打开单位库时临时让位） */
  setDrawerOpen(open: boolean) {
    if (open && !this.drawerOpen && this.replay) {
      if (this.activeTab === "overview") this.updateLiveStatsUI(true);
      else if (this.activeTab === "sorties" && this.kdScope === "live") this.renderDrawer();
    }
    this.drawerOpen = open;
    if (this.replay) $("replayDrawer").hidden = !open;
    $("rpDrawerBtn").classList.toggle("on", open);
  }

  private clearPieces() {
    this.hoveredNetId = null;
    this.board.beginFrame();
    for (const item of this.labelPool.values()) {
      item.piece.dispose();
      item.el.remove();
    }
    this.labelPool.clear();
  }

  refreshEffects() {
    if (!this.replay || !this.frame || !this.view.hf) return;
    // 悬停、选中或换肤只重画当前帧，不重新计算点亮和迷雾。
    this.drawMeshes(this.view.hf, this.frame, this.replay);
    this.view.requestRender();
  }

  refreshAppearance() {
    this.clearPieces();
    this.refreshEffects();
    this.placeLabels();
  }

  private clearLabels() {
    this.skulls.clear();
    this.clearPieces();
    this.board.clear();
    for (const el of this.supplyPool.values()) el.remove();
    this.supplyPool.clear();
  }

  /** 刷新图标样式（如用户切换了游戏标牌 / 北约军标） */
  refreshIcons() {
    if (!this.replay) return;
    this.refreshAppearance();
    if (this.selectedNetId !== null) this.renderUnitCard();
    if (this.activeTab === "sorties") this.renderDrawer();
  }

  /** 地形高差夸张或视角变更后刷新回放 3D 对象高度 */
  refresh3D() {
    if (!this.replay || !this.frame) return;
    this.fog.refresh3D();
    this.sync3D(true);
    this.syncSelectionOverlay();
    this.placeLabels();
    this.view.requestRender();
  }

  // ---------- 房间共享回放同步 ----------

  private updatePermissions() {
    const locked = this.locked;
    for (const el of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("#rpPlay, #rpScrub, #rpSpeed button, #rpExitBtn")) {
      el.disabled = locked;
    }
    const end = $("rpExitBtn");
    end.title = this.store.room ? "结束复盘，全房返回规划" : "退出回放，返回战术沙盘";
    end.setAttribute("aria-label", end.title);
    $("rpScrub").title = locked ? this.store.readOnly ? "房间只读" : "讲解式下只有讲解师可以调整进度" : "";
    if (locked) {
      // 处理讲解开始时仍在拖动进度条、上传或解码本机文件的情况。
      if (this.pending?.fileId === null && !this.pending.privateOnly && this.store.watchingLecture) this.cancelLoad();
      this.scrubPending = false;
      this.playback.cancelScrub();
      this.stopFollow();
      this.applyRoomState();
    }
    this.syncPlayBtn();
    this.updateSyncTag();
  }

  cancelLoad() {
    this.table.cancel();
    this.pending?.controller.abort();
    if (this.pending) this.host.setLoading(null);
    this.pending = null;
    this.transfer = this.loadingRecording = undefined;
    $("rpSyncError").hidden = true;
  }

  private beginLoad(fileId: string | null, privateOnly = false) {
    this.cancelLoad();
    const controller = new AbortController();
    this.pending = { controller, fileId, privateOnly };
    return controller.signal;
  }

  // 桌面变更以房间快照为准。重试仅重新下载本机副本，不重新发布或重置进度。
  async followRoom(retry = false) {
    const room = this.store.room;
    const table = this.store.table;
    if (!room || !table?.ready) return;
    const invite = table.activity?.replay;
    if (!invite) {
      this.cancelLoad();
      if (this.store.shared) this.exit();
      return;
    }
    if (!retry && (this.loadingRecording === invite.replayId || this.store.shared?.replayId === invite.replayId)) {
      this.applyRoomState();
      return;
    }
    const signal = this.beginLoad(invite.fileId);
    this.loadingRecording = invite.replayId;
    this.transfer = { step: "download" };
    this.host.setLoading("正在连接复盘…");
    let session: RoomSession | undefined;
    try {
      const env = this.host.siteEnvironment();
      session = await this.store.prepareShared(invite, false, signal, env);
      signal.throwIfAborted();
      const ab = await downloadReplay(this.replayApiUrl(room.id + "/" + invite.fileId), room.key, signal,
        () => this.host.setLoading("下载中断，正在重试…"), retry, percent => {
          if (signal.aborted) return;
          this.transfer = { step: "download", percent };
          this.host.setLoading(percent === undefined ? "正在下载录像…" : "下载录像 " + percent + "%");
        });
      signal.throwIfAborted();
      this.transfer = { step: "decode" };
      await this.loadArrayBuffer(ab, invite.fileName, signal, undefined, { invite, session });
    } catch (error) {
      if (!signal.aborted) {
        this.transfer = { step: "error" };
        this.roomError("复盘未同步 · " + (error as Error).message, !this.store.replayVersionMismatch);
      }
    } finally {
      if (session && session.provider !== this.store.provider) session.close();
      this.finishLoad(signal);
    }
  }

  private replayApiUrl(suffix: string): string {
    const u = new URL(`ws/replays/${suffix}`, location.href);
    return u.href;
  }

  private async uploadToRoom(ab: ArrayBuffer, signal: AbortSignal): Promise<string> {
    const room = this.store.room;
    if (!room) return "";
    const r = await fetch(this.replayApiUrl(room.id), {
      method: "POST",
      headers: { "x-room-key": room.key, "content-type": "application/zip" },
      body: ab,
      signal,
    });
    if (r.status === 413) throw new Error("文件超过上传上限");
    if (!r.ok) throw new Error(`上传失败（HTTP ${r.status}）`);
    const j = (await r.json()) as { fileId?: string };
    if (!j.fileId) throw new Error("服务器未返回回放编号");
    return j.fileId;
  }

  roomError(text: string, retry = false) {
    $("rpSyncError").querySelector("span")!.textContent = text;
    $("rpRetry").hidden = !retry;
    $("rpSyncError").hidden = false;
  }

  async endRoomReplay() {
    const table = this.store.table;
    const replayId = table?.activity?.replay?.replayId;
    if (!table || !replayId || this.store.watchingLecture || this.store.readOnly) return;
    try { await table.change({ action: "end", replayId }); }
    catch (e) { this.roomError((e as Error).message); }
  }

  private applyRoomState() {
    if (this.pending || !this.playback.connected) return;
    const change = this.playback.receive(this.store.replayState);
    if (!change) return;
    this.syncSpeedBtns();
    this.syncPlayBtn();
    if (change === "seek") this.renderSeek(!this.playing);
    if (!this.playing) this.syncSelectionOverlay();
    this.updateSyncTag();
  }

  private updateSyncTag() {
    const el = document.getElementById("rpSyncTag");
    if (!el) return;
    if (this.isPrivate) {
      el.hidden = false;
      el.classList.remove("ok");
      el.textContent = "本机复盘 · 退出清除批注";
      return;
    }
    if (!this.store.room || !this.replay) {
      el.hidden = true;
      return;
    }
    const by = String(this.store.replayState.get("by") ?? "");
    const synced = this.playback.connected;
    el.hidden = false;
    el.classList.toggle("ok", synced);
    if (this.store.status === "obsolete") { el.textContent = "同步已停止 · 批注可在方案中导出"; return; }
    if (this.store.readOnly) { el.textContent = "共享复盘 · 只读"; return; }
    if (synced && this.store.lecturer !== null) {
      el.textContent = this.store.isLecturer ? "讲解式 · 你控制时间轴" : "讲解式 · 时间轴由讲解师控制";
      return;
    }
    el.textContent = synced
      ? by
        ? `房间同步 · ${by}${this.playing ? " 播放" : " 暂停"}`
        : "房间同步"
      : "等待房间重连…";
  }

  // ---------- 加载回放 ----------

  async loadFile(file: File, unitFile?: File) {
    if (this.store.room && (this.locked || unitFile)) return;
    const signal = this.beginLoad(null, !this.store.room);
    if (this.store.room) this.transfer = { step: "decode" };
    const revision = this.store.table?.activity?.revision;
    this.host.setLoading("正在读取录像…");
    try {
      const ab = await file.arrayBuffer();
      signal.throwIfAborted();
      await this.loadArrayBuffer(ab, file.name, signal, unitFile, undefined, revision);
    } catch (err) {
      if (!signal.aborted) this.roomError("未打开录像 · " + (err as Error).message);
    } finally {
      this.finishLoad(signal);
    }
  }

  private finishLoad(signal: AbortSignal) {
    if (signal.aborted || this.pending?.controller.signal !== signal) return;
    this.pending = null;
    this.loadingRecording = undefined;
    if (this.transfer?.step !== "error") this.transfer = undefined;
    this.host.setLoading(null);
    // 读取文件时暂停接收进度。加载失败时原共享复盘仍在，需补读这段时间的远端跳转。
    this.applyRoomState();
  }

  private async loadArrayBuffer(ab: ArrayBuffer, fileName: string, signal: AbortSignal, source?: File,
    joining?: { invite: RoomRecording; session: RoomSession }, revision?: number) {
    let fileId = joining?.invite.fileId;
    if (fileId) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", ab));
      const actual = Array.from(digest.subarray(0, 16), n => n.toString(16).padStart(2, "0")).join("");
      if (actual !== fileId) throw new Error("下载的录像与房间文件不一致");
    }
    const { zip, header } = await peekReplayZip(ab);
    signal.throwIfAborted();
    const site = this.host.siteEnvironment();
    const env = source ? await readUnitTable(source, site, signal) : site;
    const matched = replayMap(header, env);
    this.host.setLoading(`解码战局时间轴（${Math.round(header.durationMs / 60000)} 分钟）…`);
    const raw = await decodeReplayRaw(zip, header);
    signal.throwIfAborted();
    if (joining && joining.invite.mapSlug !== matched.slug) throw new Error("共享复盘的地图与录像不符");
    const stage = await this.host.prepareMap(matched.slug, env, signal);
    let session = joining?.session;
    try {
      signal.throwIfAborted();
      const table = this.store.table;
      if (!joining && this.store.room) {
        if (!table?.ready || revision === undefined || !table.activity?.map) throw new Error("请等待房间连接");
        this.transfer = { step: "upload" };
        this.host.setLoading("正在向房间上传录像…");
        fileId = await this.uploadToRoom(ab, signal);
        signal.throwIfAborted();
      }
      const invite = joining?.invite ?? (fileId ? {
        replayId: crypto.randomUUID(), fileId, fileName, envId: env.replayEnvId,
        mapSlug: matched.slug, mapRevision: env.mapRevisions[matched.slug],
      } : undefined);
      if (invite && !session) session = await this.store.prepareShared(invite, true, signal, env);
      signal.throwIfAborted();
      if (session && (!session.provider.synced || (joining && table?.activity?.replay?.replayId !== invite?.replayId))) {
        throw new Error("房间录像已变更或连接已中断");
      }
      const binding = bindReplayScene(raw, env, stage.info, !fileId, session?.binding.replay);
      if (!joining && invite && table) {
        this.loadingRecording = invite.replayId;
        await table.change({ action: "start", replayId: invite.replayId, fileName, fightId: header.fightId }, revision);
        signal.throwIfAborted();
      }
      stage.activate(!fileId);
      try {
        // 普通复盘只保留已绑定的轨迹。仅开发工具的换表操作需要原始坐标。
        this.enterReplay(catalogLab || !binding.raw ? binding : { ...binding, raw: null }, session);
      } catch (error) {
        this.exit();
        throw error;
      }
    } finally {
      if (session && session.provider !== this.store.provider) session.close();
      stage.release();
    }
  }

  /** 复用已解码的记录，保留时刻、选区、镜头、阵营和本机批注。 */
  private rebind(next: Environment) {
    const previous = this.binding;
    if (this.pending || !this.isPrivate || !previous) throw new Error("正在切换录像，请稍后重试");
    if (next.replayEnvId === previous.environment.replayEnvId) return;
    const binding = rebindReplayUnits(previous, next);
    try {
      this.applyBinding(binding);
    } catch (error) {
      this.applyBinding(previous);
      throw error;
    }
  }

  private applyBinding(binding: ReplayBinding) {
    this.host.onCatalogChange(binding.environment);
    this.binding = binding;
    this.replay = binding.parsed;
    this.timeline = createReplayTimeline(this.replay, this.view.hf!, this.scenery);
    this.present = impactTrack(this.replay, this.view.hf!);
    this.fog.build();
    this.lastFogSync = 0;
    this.lastKdSync = 0;
    this.seek(this.tMs, true, true);
    this.refreshIcons();
    this.renderActivity();
    this.renderDrawer();
    this.syncLifeBar();
    this.table.show(binding);
    this.view.requestRender();
  }

  private enterReplay(binding: ReplayBinding, session?: RoomSession) {
    this.exit(true);
    const { parsed } = binding;
    this.binding = binding;
    this.replay = parsed;
    this.initColors(parsed);
    const { durationMs, fightId } = parsed.header;
    this.playback.open({ durationMs, fightId, scope: session?.binding.replay }, !!session);
    if (session) {
      this.playback.seek(0, { fromRemote: true });
      this.store.enterShared(session);
    } else this.store.leaveShared();
    this.host.enterReplay();
    this.updatePermissions();
    this.filterPlayerId = null;
    this.selectedNetId = null;
    this.followSelected = false;
    this.catFilter = "all";
    this.killCatRole = "any";
    this.teamView = "all";
    this.showTeamFog = true;
    this.hideUnspotted = true;
    this.spottedMissiles = new Map();
    this.spottedUnits = new Set();
    this.spottedSupplies = new Set();
    this.lastFogSync = 0;
    this.activeTab = "overview";
    this.kdScope = "live";
    this.killHighOnly = false;
    this.killFollowPlayer = true;
    this.lastKdSync = 0;
    this.lastSelSync = 0;
    this.drawerOpen = true;
    $<HTMLInputElement>("rpFowMesh").checked = true;
    $<HTMLInputElement>("rpFowHide").checked = true;
    this.fog.build();

    this.timeline = createReplayTimeline(parsed, this.view.hf!, this.scenery);
    this.present = impactTrack(parsed, this.view.hf!);
    this.table.show(binding);

    this.meshes.group.visible = true;
    this.labelRoot.hidden = false;
    $("replayDock").hidden = false;
    $("replayDrawer").hidden = false;
    $("rpDrawerBtn").classList.add("on");
    document.body.classList.add("replay-mode");

    const scrub = $<HTMLInputElement>("rpScrub");
    // 末档必须能到达结算帧，即使时长不是滑块步长的整数倍。seek 会截到实际时长。
    const step = Number(scrub.step);
    scrub.max = String(Math.ceil(parsed.header.durationMs / step) * step);
    scrub.value = String(this.tMs);
    $("rpDur").textContent = fmtTime(parsed.header.durationMs);
    this.renderPhaseTicks();
    this.renderActivity();
    this.syncLifeBar();
    this.syncPovBtns();
    this.syncCatBtns();
    this.syncSpeedBtns();
    this.syncPlayBtn();
    this.renderDrawer();
    this.seek(this.tMs, true, true);
    this.updateSyncTag();
  }

  private renderActivity() {
    if (!this.replay) return;
    const { header, kills, capEvents } = this.replay;
    const bins = activityBins(header.durationMs, kills, capEvents);
    const peak = Math.max(1, ...bins.map(b => b.kills[0] + b.kills[1]));
    const bar = $("rpActivity");
    const hint = $("rpActivityHint");
    bar.replaceChildren();
    hint.hidden = true;
    const points = this.overlay.caps.map(c => c.label[0]);
    bins.forEach(b => {
      const col = document.createElement("div");
      col.style.flexGrow = String(b.to - b.from);
      for (const team of [0, 1] as const) {
        const part = document.createElement("i");
        part.className = "t" + team;
        part.style.height = (b.kills[team] * 100 / peak) + "%";
        col.append(part);
      }
      const last = b.changes.at(-1);
      if (last) {
        const marker = document.createElement("b");
        if (last.owner !== -1) marker.className = "t" + last.owner;
        col.append(marker);
      }
      col.onpointerenter = () => {
        const changes = b.changes.map(c => {
          const side = c.owner === -1 ? "中立" : this.colors.name(c.owner);
          return fmtTime(c.t) + "  " + (points[c.capIdx] ?? c.capIdx + 1) + " → " + side;
        });
        hint.textContent = [
          `${fmtTime(b.from)} – ${fmtTime(b.to)}　击毁`,
          `${this.colors.name(0)}  ${b.kills[0]}　${this.colors.name(1)}  ${b.kills[1]}`,
          ...changes.slice(0, 4),
          ...(changes.length > 4 ? [`另有 ${changes.length - 4} 次占点变化`] : []),
          this.locked ? "进度由讲解师控制" : "点击跳到这段开头",
        ].join("\n");
        hint.style.left = `${(b.from + b.to) * 50 / Math.max(1, header.durationMs)}%`;
        hint.hidden = false;
      };
      col.onclick = () => this.seek(b.from, true, false, true);
      bar.append(col);
    });
    bar.onpointerleave = () => { hint.hidden = true; };
  }

  private renderPhaseTicks() {
    const box = $("rpPhaseTicks");
    if (!this.replay) { box.innerHTML = ""; return; }
    const dur = Math.max(1, this.replay.header.durationMs);
    const marks: { t: number; label: string }[] = [];
    if (dur > 120000) marks.push({ t: 60000, label: "P1" });
    this.replay.phaseEndsMs.forEach((t, i) => {
      if (t > 60000 && t < dur - 5000) marks.push({ t, label: `P${i + 2}` });
    });
    box.innerHTML = marks
      .map((m) => `<i class="rp-ptick" style="left:${((m.t / dur) * 100).toFixed(2)}%" data-lbl="${m.label}"></i>`)
      .join("");
  }

  private syncLifeBar() {
    const bar = $("rpLifeBar");
    if (!this.replay || this.selectedNetId === null) {
      bar.hidden = true;
      return;
    }
    const tr = this.replay.unitByNetId.get(this.selectedNetId);
    if (!tr) {
      bar.hidden = true;
      return;
    }
    const dur = Math.max(1, this.replay.header.durationMs);
    const left = Math.max(0, Math.min(100, (tr.spawnMs / dur) * 100));
    const right = Math.max(left, Math.min(100, (Math.min(dur, tr.despawnMs) / dur) * 100));
    bar.hidden = false;
    bar.style.left = `${left.toFixed(2)}%`;
    bar.style.width = `${Math.max(0.6, right - left).toFixed(2)}%`;
    bar.style.setProperty("--lc", this.colors.player(tr.clientId, tr.team));
  }

  private syncCatBtns() {
    for (const b of $("rpCatBar").querySelectorAll<HTMLButtonElement>("button[data-cat]")) {
      b.classList.toggle("on", b.dataset.cat === this.catFilter);
    }
  }

  exit(silent = false) {
    const wasPrivate = this.isPrivate;
    let commit: (() => void) | undefined;
    if (!silent) {
      this.cancelLoad();
      try {
        commit = this.host.restorePlanningMap();
      } catch (error) {
        alert("恢复规划地图失败，复盘已保留，可重试退出。 " + (error as Error).message);
        return false;
      }
    }
    this.scrubPending = false;
    this.playback.close();
    this.replay = null;
    this.overlay.setOwnTeam(0);
    document.documentElement.style.removeProperty("--team-0");
    document.documentElement.style.removeProperty("--team-1");
    this.frame = null;
    this.present = null;
    this.timeline = null;
    this.binding = null;
    this.table.clear();
    this.selectedNetId = null;
    this.followSelected = false;
    this.filterPlayerId = null;
    this.teamView = "all";
    this.spottedMissiles = new Map();
    this.spottedUnits = new Set();
    this.spottedSupplies = new Set();
    this.fog.clearMesh();
    $("rpFowBar").hidden = true;
    this.scenery.settleRuins([], 0);
    this.meshes.clear();
    this.clearLabels();
    this.labelRoot.hidden = true;
    $("replayDock").hidden = true;
    $("rpActivity").replaceChildren();
    $("rpActivityHint").hidden = true;
    $("replayDrawer").hidden = true;
    $("rpBody").replaceChildren();
    $("replayCard").hidden = true;
    $("replayCard").replaceChildren();
    $("rpLifeBar").hidden = true;
    document.body.classList.remove("replay-mode");
    this.overlay.setCapOwners(null);
    this.overlay.clearSelection();
    this.overlay.setMeasure(null);
    if (commit) {
      commit();
      if (wasPrivate) this.updatePermissions();
    }
    this.view.requestRender();
    return true;
  }

  togglePlay(fromRemote = false) {
    if (!this.playback.togglePlay(fromRemote)) return;
    this.syncPlayBtn();
    if (!this.playing) this.syncSelectionOverlay();
  }

  setSpeed(v: number, fromRemote = false) {
    if (this.playback.setSpeed(v, fromRemote)) this.syncSpeedBtns();
  }

  seek(tMs: number, updateOverlay = false, fromRemote = false, forcePub = false, skipScrubInput = false) {
    if (this.playback.seek(tMs, { fromRemote, force: forcePub })) this.renderSeek(updateOverlay, skipScrubInput);
  }

  private pauseAt(tMs: number) {
    if (!this.playback.seek(tMs, { pause: true, force: true })) return false;
    this.syncPlayBtn();
    this.renderSeek(true);
    return true;
  }

  private renderSeek(updateOverlay: boolean, skipScrubInput = false) {
    this.fog.invalidate();
    this.sampleFrame();
    this.sync3D(true);
    this.syncTimelineUI(true, true, skipScrubInput);
    if (updateOverlay || !this.playing) {
      this.syncSelectionOverlay(false);
      this.updateSelectedCardLive();
    }
    this.view.requestRender();
  }

  /** 拖动只渲染轻量预览，不回写滑块。松手后再刷新完整迷雾和统计。 */
  private scheduleScrub(targetMs: number) {
    const target = this.playback.queueScrub(targetMs);
    if (target === null) return;
    $("rpTime").textContent = fmtTime(target);
    this.scrubPending = true;
  }

  private previewScrub(now: number) {
    this.scrubPending = false;
    if (!this.playback.previewScrub()) return;
    this.sampleFrame();
    this.sync3D(false);
    this.syncTimelineUI(true, false, true);
    if (this.selectedNetId !== null && now - this.lastSelSync > 100) {
      this.lastSelSync = now;
      this.syncSelectionOverlay(true);
      this.updateSelectedCardLive();
    }
    this.view.requestRender();
  }

  private commitScrub(targetMs?: number) {
    this.scrubPending = false;
    if (this.playback.commitScrub(targetMs)) this.renderSeek(true, true);
  }

  /** 清除回放中选中的单位（Esc 回调） */
  clearInspect(): boolean {
    if (this.selectedNetId !== null) {
      this.selectUnit(null);
      return true;
    }
    return false;
  }

  private renderTick(now: number) {
    if (!this.replay) return;
    if (!this.playing) this.syncPlayBtn();
    this.sampleFrame();
    this.sync3D();
    this.syncTimelineUI(!this.playing || now - this.lastUiSync > 120, !this.playing);
    if (now - this.lastUiSync > 120) this.lastUiSync = now;
    // 视角跟随逐帧，射程圈、视野和信息卡限频刷新。
    if (this.selectedNetId !== null) {
      const track = this.replay.unitByNetId.get(this.selectedNetId);
      if (track && this.followSelected) {
        const s = this.displayed(track);
        if (s && !s.inTransport) this.view.centerOn(s.x, s.y, 0.22);
      }
      if (now - this.lastSelSync > 260) {
        this.lastSelSync = now;
        this.syncSelectionOverlay(true);
        this.updateSelectedCardLive();
      }
    }
    this.view.requestRender();
    if (!this.playing) {
      this.syncSelectionOverlay(false);
      this.updateSelectedCardLive();
    }
  }

  // ---------- 3D 渲染与标签更新 ----------

  private sync3D(forceFog = false) {
    const f = this.frame;
    const r = this.replay;
    const hf = this.view.hf;
    if (!f || !r || !hf) return;
    // 采样已同步真实烟幕与废墟，绘制开关不影响点亮计算。
    this.overlay.setCapOwners(f.capOwners);
    this.syncTeamVision(forceFog || f.environmentChanged);
    this.scenery.settleRuins(this.showTracers && this.view.mode === "3d" ? f.collapses : [], f.tMs);
    this.drawMeshes(hf, f, r);
  }

  private drawMeshes(hf: HeightField, f: VisualFrame, r: ParsedReplay) {
    this.meshes.draw(hf, f, r, {
      colors: this.colors, selectedNetId: this.selectedNetId, hoveredNetId: this.hoveredNetId,
      filterPlayerId: this.filterPlayerId, team: this.teamView,
      siteVersion: this.binding?.environment.source === "site" ? this.binding.environment.catalog.gameVersion : undefined,
      visible: (id, team) => this.enemyVis(id, team) === "show",
      spottedMissiles: this.spottedMissiles,
      visibleLoss: kill => this.teamView === "all" || this.timeline!.lossVisible(kill, this.teamView),
      showSmokes: this.showSmokes, showSupplies: this.showSupplies, showTracers: this.showTracers,
      brief: document.body.classList.contains("brief"),
      matchesCat: track => this.matchesCat(track),
      hideUnit: (id, team) => this.enemyVis(id, team) === "hide",
      hideSupply: (id, team) => this.enemySupplyVis(id, team) === "hide",
    });
  }

  private hoverUnit(netId: number | null) {
    if (this.hoveredNetId === netId) return;
    this.hoveredNetId = netId;
    this.refreshEffects();
  }

  private ensureUnitPlate(u: SampledUnit, def: UnitDef | undefined) {
    const nid = u.track.netId;
    let entry = this.labelPool.get(nid);
    if (!entry) {
      const colKey = this.colors.key(u.track.team);
      const pHex = this.colors.player(u.track.clientId, u.track.team);
      const pl = this.replay?.players.get(u.track.clientId);
      const name = def?.name ?? `#${u.track.unitId}`;
      const el = document.createElement("div");
      el.className = "rlbl";
      el.dataset.nid = String(nid);
      el.onpointerenter = event => {
        if (event.pointerType !== "touch" && this.board.target(event) === nid) this.hoverUnit(nid);
      };
      el.onpointerleave = el.onpointercancel = () => {
        if (this.hoveredNetId === nid) this.hoverUnit(null);
      };
      el.style.setProperty("--c", pHex);
      const piece = createPiece(el, { mode: "replay", icon: def ? unitIcon(def, colKey, 18, pHex, this.enamelFinish) : "?", name });
      const baseTitle = `${name}${pl?.name ? ` · ${pl.name}` : ""}`;
      el.title = baseTitle;
      this.labelRoot.appendChild(el);
      entry = { id: nid, el, piece, baseTitle, statusSig: "" };
      this.labelPool.set(nid, entry);
    }
    return entry;
  }

  private isUnitInForest(u: { x: number; y: number; inBuilding: boolean; inTransport: boolean }, def: UnitDef | undefined): boolean {
    if (!def || u.inBuilding || u.inTransport) return false;
    if (def.type !== "Vehicle" && def.type !== "Infantry") return false;
    return this.view.hf?.cover(u.x, u.y) === FOREST;
  }

  private updateUnitPlateStatus(
    entry: { el: HTMLElement; piece: Piece; baseTitle: string; statusSig: string },
    u: SampledUnit,
    def: UnitDef | undefined,
  ) {
    const allowCrits = def?.type !== "Infantry";
    const inForest = this.isUnitInForest(u, def);
    const flareTier = def && (def.type === "Helicopter" || def.type === "Plane") ? u.flareTier : 0;
    entry.piece.update({
      hpPct: u.hpPct, stressPct: u.stressPct, crit: allowCrits ? u.crit : 0,
      flank: { inForest, ifvSupplyTier: u.ifvSupplyTier, flareTier, ammoTier: u.ammoTier },
    });
    const men = squadAliveMen(def, u.hp, u.track.maxHp);
    const hpRounded = u.track.maxHp > 0 ? Math.round(u.hp) : -1;
    const stressRounded = Math.round(u.stressPct);
    const supRounded = u.ifvSupply >= 0 ? Math.round(u.ifvSupply) : -1;
    const sig = `${hpRounded}|${stressRounded}|${allowCrits ? u.crit : 0}|${men ? men[0] : -1}|${inForest ? 1 : 0}|${supRounded}|${u.flares}|${u.ammoEmpty}|${u.ammoTier}`;
    if (sig !== entry.statusSig) {
      entry.statusSig = sig;
      const parts = [entry.baseTitle];
      if (men) parts.push(`兵力 ${men[0]}/${men[1]} 人`);
      else if (u.track.maxHp > 0) parts.push(`生命 ${Math.max(0, hpRounded)}/${Math.round(u.track.maxHp)}`);
      if (stressRounded >= 1) parts.push(`压力 ${stressRounded}%`);
      if (inForest) parts.push("林中隐蔽");
      if (u.ifvSupplyTier > 0 && u.track.ifvSupplyMax) {
        parts.push(`随车补给 ${Math.max(0, supRounded)}/${Math.round(u.track.ifvSupplyMax)}`);
      }
      if (flareTier > 0 && u.track.flareMax) {
        parts.push(flareTier === 2 ? `热诱已打光 0/${u.track.flareMax}` : `热诱余量 ${u.flares}/${u.track.flareMax}`);
      }
      if (u.ammoTier === 2) parts.push("全部弹药打光");
      else if (u.ammoTier === 1) parts.push(`部分武器打光 (${u.ammoEmpty}/${u.track.ammoSlots ?? u.ammoEmpty})`);
      if (allowCrits && u.crit) {
        const cd = describeCrit(u.crit);
        if (cd) parts.push(cd);
      }
      entry.el.title = parts.join(" · ");
    }
  }

  private placeLabels() {
    if (!this.replay || !this.frame || !this.view.hf) return;
    this.skulls.draw(this.view, this.frame.impacts, this.frame.tMs,
      ({ loss }) => iconTint(this.colors.player(loss.victimClientId, loss.victimTeam)));
    const r = this.replay;
    const hf = this.view.hf;
    const w = this.view.viewportWidth;
    const h = this.view.viewportHeight;
    const mpp = this.view.metersPerPixel();
    const compact = mpp > 4.2;
    const brief = document.body.classList.contains("brief");
    // 深色模式下，近景保留不重叠的文字，兵牌始终保留。使用投影坐标，避免逐帧读取 DOM 尺寸。
    const nameBoxes: { left: number; right: number; top: number; bottom: number }[] = [];
    this.board.beginFrame();

    interface RoofMember {
      u: SampledUnit;
      def: UnitDef;
      visState: "show" | "ghost";
    }
    interface RoofBucket {
      key: string;
      b: BuildingHit;
      team: 0 | 1;
      items: RoofMember[];
    }
    const roofBuckets = new Map<string, RoofBucket>();
    const counts = new Map<number, number>();
    const standalone: { u: SampledUnit; def: UnitDef | undefined; visState: "show" | "ghost" }[] = [];

    for (const u of this.frame.displayUnits) {
      if (u.inTransport) continue;
      if (!this.matchesCat(u.track)) continue;
      const visState = this.enemyVis(u.track.netId, u.track.team);
      if (visState === "hide") continue;
      const def = trackUnitDef(u.track);
      if (u.inBuilding && def?.type === "Infantry") {
        const b = this.scenery.garrisonAt(u.x, u.y);
        if (b) {
          const key = `${b.idx}:${u.track.team}`;
          let bucket = roofBuckets.get(key);
          if (!bucket) {
            bucket = { key, b, team: u.track.team, items: [] };
            roofBuckets.set(key, bucket);
          }
          bucket.items.push({ u, def, visState });
          counts.set(b.idx, (counts.get(b.idx) ?? 0) + 1);
          continue;
        }
      }
      standalone.push({ u, def, visState });
    }

    // 仅一班驻楼时维持普通显示。多阵营同时驻楼也纳入同一套避让。
    for (const [key, { b, items }] of roofBuckets) {
      if (counts.get(b.idx) !== 1) continue;
      standalone.push(items[0]);
      roofBuckets.delete(key);
    }

    const placeStandalone = (u: SampledUnit, def: UnitDef | undefined, visState: "show" | "ghost") => {
      const nid = u.track.netId;
      const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
      const raised = alt > 6 || (alt > 0 && def?.type === "Helicopter");
      const p = this.view.project(u.x, u.y, raised ? alt / this.view.exag + 6 : 6);
      if (!(p.visible && p.x > -40 && p.y > -40 && p.x < w + 40 && p.y < h + 40)) return;

      const entry = this.ensureUnitPlate(u, def);
      this.updateUnitPlateStatus(entry, u, def);
      const selected = nid === this.selectedNetId;
      const solo = u.inBuilding && def?.type === "Infantry";
      let hideName = !solo && (!this.showUnitNames || (compact && (brief || !u.firing)));
      if (brief && !solo && !hideName) {
        const { nameBounds } = entry.piece.measure(false);
        if (nameBounds) {
          const left = p.x + nameBounds.x, right = left + nameBounds.width;
          const top = p.y + nameBounds.y, bottom = top + nameBounds.height;
          hideName = !selected && nameBoxes.some(b => top < b.bottom && bottom > b.top && left < b.right && right > b.left);
          if (!hideName) nameBoxes.push({ left, right, top, bottom });
        }
      }
      entry.piece.update({
        selected, compact: !selected && hideName, ghost: visState === "ghost", firing: u.firing,
        dimmed: this.filterPlayerId !== null && u.track.clientId !== this.filterPlayerId,
      });
      this.board.place(entry, p.x, p.y, { compact: !selected && hideName, solo });
    };

    for (const item of standalone) placeStandalone(item.u, item.def, item.visState);

    for (const { key, b, team, items } of roofBuckets.values()) {
      const roofH = b.standH > 0 ? b.standH : Math.max(4, b.destroyed ? b.ruinH : b.intactH);
      const p = this.view.project(b.x, b.y, roofH / this.view.exag + 6);
      if (!(p.visible && p.x > -90 && p.y > -90 && p.x < w + 90 && p.y < h + 90)) continue;
      this.board.placeRoof(key, b.idx, p.x, p.y, items.map(({ u, def, visState }) => {
        const entry = this.ensureUnitPlate(u, def);
        this.updateUnitPlateStatus(entry, u, def);
        const men = squadAliveMen(def, u.hp, u.track.maxHp);
        const selected = u.track.netId === this.selectedNetId;
        return {
          id: entry.id, el: entry.el, piece: entry.piece, selected, firing: u.firing,
          dimmed: this.filterPlayerId !== null && u.track.clientId !== this.filterPlayerId,
          ghost: visState === "ghost", alert: u.hpPct < 99.5 || u.stressPct >= 50,
          color: this.colors.player(u.track.clientId, team), men: men?.[0] ?? 0, maxMen: men?.[1] ?? 0,
        };
      }));
    }
    this.board.endFrame();
    for (const { id, el } of this.labelPool.values()) {
      if (this.board.has(el)) continue;
      el.style.display = "none";
      if (this.hoveredNetId === id) this.hoverUnit(null);
    }

    // 活跃补给堆 HTML 徽标（显示实时剩余补给点）
    const visibleSup = new Set<number>();
    if (this.showSupplies) {
      for (const sp of this.frame.supplies) {
        const s = sp.supply;
        const supVis = this.enemySupplyVis(s.netId, s.team);
        if (supVis === "hide") continue;
        const p = this.view.project(s.x, s.y, 4);
        const on = p.visible && p.x > -40 && p.y > -40 && p.x < w + 40 && p.y < h + 40;
        if (!on) continue;
        visibleSup.add(s.netId);
        let el = this.supplyPool.get(s.netId);
        const pHex = this.colors.player(s.clientId, s.team);
        const pl = r.players.get(s.clientId);
        if (!el) {
          el = document.createElement("div");
          el.className = "rsup";
          el.innerHTML = `${SUPPLY_ICON_SVG}<span class="sv"></span>`;
          this.labelRoot.appendChild(el);
          this.supplyPool.set(s.netId, el);
        }
        if (el.style.getPropertyValue("--c") !== pHex) el.style.setProperty("--c", pHex);
        const dimmed = this.filterPlayerId !== null && s.clientId !== this.filterPlayerId;
        el.style.display = "";
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
        el.classList.toggle("dim", dimmed);
        el.classList.toggle("unspotted", supVis === "ghost");
        const txt = fmtPts(sp.points);
        const sv = el.querySelector(".sv");
        if (sv && sv.textContent !== txt) sv.textContent = txt;
        const title = `补给点 · ${pl?.name ?? ""} · 剩余 ${Math.round(sp.points)} / ${Math.round(s.initialPoints)}`;
        if (el.title !== title) el.title = title;
      }
    }
    for (const [nid, el] of this.supplyPool) {
      if (!visibleSup.has(nid)) el.style.display = "none";
    }
  }

  // ---------- 单位点选与视野检查 ----------

  selectUnit(netId: number | null) {
    if (netId !== null) this.host.onInspectUnit?.();
    if (this.selectedNetId !== netId) this.followSelected = false;
    this.selectedNetId = netId;
    this.syncLifeBar();
    if (netId === null) {
      $("replayCard").hidden = true;
      $("replayCard").replaceChildren();
      this.overlay.clearSelection();
    } else {
      this.syncSelectionOverlay(false);
      this.renderUnitCard();
    }
    this.refreshEffects();
    this.placeLabels();
  }

  private resolveUnitEye(u: SampledUnit): {
    eye: number;
    inBuilding: boolean;
    bldNote: string;
    footprints?: readonly RubbleFootprint[];
  } {
    const hf = this.view.hf;
    const def = trackUnitDef(u.track);
    const base = Math.max(1.8, def?.h ?? 2);
    if (!hf) return { eye: base, inBuilding: false, bldNote: "" };
    const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
    if (def?.type === "Plane" || def?.type === "Helicopter") {
      const eye = def.type === "Helicopter" ? helicopterEye(alt, def.h) : Math.max(base, alt);
      return { eye, inBuilding: false, bldNote: `实时飞行高度 ${alt.toFixed(1)} m` };
    }
    if (u.inBuilding) {
      const b = this.scenery.garrisonAt(u.x, u.y);
      if (b) {
        const curEye = b.canEnterNow ? b.eye : Math.max(base, 1.6);
        const stateTag = b.destroyed ? "残骸驻守" : "驻守建筑";
        return {
          eye: curEye,
          inBuilding: true,
          bldNote: `${stateTag} · 眼高 ${curEye.toFixed(1)} m（楼高 ${(b.destroyed ? b.ruinH : b.intactH).toFixed(1)} m）`,
          footprints: b.footprints,
        };
      }
      return { eye: Math.max(base, alt), inBuilding: true, bldNote: `驻守建筑内` };
    }
    return { eye: base, inBuilding: false, bldNote: "" };
  }

  private syncSelectionOverlay(fast = false) {
    if (!this.replay || this.selectedNetId === null) return;
    const track = this.replay.unitByNetId.get(this.selectedNetId);
    const def = trackUnitDef(track);
    const sample = track && this.displayed(track);
    if (!track || !def || !sample || sample.inTransport || this.enemyVis(track.netId, track.team) === "hide") {
      this.overlay.clearSelection();
      return;
    }
    const { eye, inBuilding, footprints } = this.resolveUnitEye(sample);
    const pHex = this.colors.player(track.clientId, track.team);
    this.overlay.showReplayUnit(def, [sample.x, sample.y], eye, inBuilding, pHex, {
      ...this.inspectOpts,
      fast,
      ignoreFootprints: footprints,
    });
  }

  /** 播放/拖帧期间原地刷新右侧选中单位的观察高度与在场状态，不整卡重建 */
  private updateSelectedCardLive() {
    if (!this.replay || this.selectedNetId === null) return;
    const box = document.getElementById("rcEyeBox");
    if (!box) return;
    const track = this.replay.unitByNetId.get(this.selectedNetId);
    if (!track) return;
    const sample = this.displayed(track);
    if (!sample) {
      box.className = "uc-eye ruined";
      box.innerHTML = `<span class="lbl-k">当前时刻不在场</span><span class="eye-note">点击「定位」跳到该单位出动时刻</span>`;
      return;
    }
    if (sample.inTransport) {
      box.className = "uc-eye";
      box.innerHTML = `<span class="lbl-k">当前状态</span><b>载具搭载中</b><span class="eye-note">下车后自动显示实时位置与视野</span>`;
      return;
    }
    const st = sample;
    const def = trackUnitDef(track);
    const eyeInfo = this.resolveUnitEye(sample);
    const chips: string[] = [];
    const men = squadAliveMen(def, st.hp, track.maxHp);
    if (men) {
      const cls = men[0] < men[1] ? (st.hpPct <= 35 ? " danger" : " warn") : "";
      chips.push(`<span class="rc-live-chip${cls}">兵力 ${men[0]}/${men[1]} 人</span>`);
    } else if (track.maxHp > 0) {
      const cls = st.hpPct <= 30 ? " danger" : st.hpPct < 99.5 ? " warn" : "";
      chips.push(`<span class="rc-live-chip${cls}">生命 ${Math.max(0, Math.round(st.hp))}/${Math.round(track.maxHp)}</span>`);
    }
    if (st.stressPct >= 1) {
      const cls = st.stressPct >= 80 ? " danger" : st.stressPct >= 50 ? " warn" : "";
      chips.push(`<span class="rc-live-chip${cls}">压力 ${Math.round(st.stressPct)}%</span>`);
    }
    if (this.isUnitInForest(sample, def)) {
      chips.push(`<span class="rc-live-chip ok">林中隐蔽</span>`);
    }
    if (st.ifvSupplyTier > 0 && track.ifvSupplyMax) {
      const cls = st.ifvSupplyTier === 3 ? " danger" : st.ifvSupplyTier === 2 ? " warn" : " ok";
      chips.push(`<span class="rc-live-chip${cls}">随车补给 ${Math.max(0, Math.round(st.ifvSupply))}/${Math.round(track.ifvSupplyMax)}</span>`);
    }
    if (def && (def.type === "Helicopter" || def.type === "Plane") && track.flareMax && st.flares >= 0) {
      const cls = st.flareTier === 2 ? " danger" : st.flareTier === 1 ? " warn" : "";
      chips.push(`<span class="rc-live-chip${cls}">热诱 ${st.flares}/${track.flareMax}</span>`);
    }
    if (st.ammoTier === 2) {
      chips.push(`<span class="rc-live-chip danger">全部弹药打光</span>`);
    } else if (st.ammoTier === 1) {
      chips.push(`<span class="rc-live-chip warn">部分武器打光 (${st.ammoEmpty}/${track.ammoSlots ?? st.ammoEmpty})</span>`);
    }
    if (def?.type !== "Infantry" && st.crit) {
      const cd = describeCrit(st.crit);
      if (cd) chips.push(`<span class="rc-live-chip danger">${esc(cd)}</span>`);
    }
    const liveHtml = chips.length ? `<div class="rc-live-status">${chips.join("")}</div>` : "";
    box.className = "uc-eye";
    box.innerHTML = `<span class="lbl-k">当前观察</span><b>离地 ${eyeInfo.eye.toFixed(1)} m</b>${eyeInfo.bldNote ? `<span class="eye-note">${esc(eyeInfo.bldNote)}</span>` : ""}${liveHtml}`;
  }

  private renderUnitCard() {
    const card = $("replayCard");
    if (!this.replay || this.selectedNetId === null) {
      card.hidden = true;
      card.replaceChildren();
      return;
    }
    const track = this.replay.unitByNetId.get(this.selectedNetId);
    const baseDef = trackBaseDef(track);
    const def = trackUnitDef(track);
    if (!track || !def || !baseDef) {
      card.hidden = true;
      card.replaceChildren();
      return;
    }
    const sample = this.displayed(track);
    const pl = this.replay.players.get(track.clientId);
    const pHex = this.colors.player(track.clientId, track.team);
    const teamTag = this.colors.name(track.team);
    const colKey = this.colors.key(track.team);
    const km = (v: number) => (v > 0 ? formatDist(v) : "—");
    const presetOpts = sightPresets(def)
      .map((p) => `<option value="${p.id}" title="${esc(p.desc)}"${this.inspectOpts.preset === p.id ? " selected" : ""}>${esc(p.label)}</option>`)
      .join("");
    const lifeTxt = track.deathReason === 2
      ? `阵亡 @ ${fmtTime(this.replay.kills.find(k => k.victimNetId === track.netId)?.t ?? track.despawnMs)}`
      : track.deathReason === 1
        ? track.despawnMs === this.replay.header.durationMs ? "终场已退还" : `离场约 ${fmtTime(track.despawnMs)}`
        : "存活至终局";
    const modSum = unitModSummary(baseDef, track.mods);
    const modsHtml = modSum.length
      ? `<div class="rc-mods"><div class="rc-mods-h">实际改装配置</div><div class="rc-mods-list">${modSum.map((x) => `<span class="rc-mod-chip"><small>${esc(x.slot)}</small>${esc(x.name)}</span>`).join("")}</div></div>`
      : "";
    const hpVal = track.maxHp ? Math.round(track.maxHp) : def.arm?.[0];
    const hasArmor = Boolean(def.arm && (def.arm[1] > 0 || def.arm[2] > 0));
    const armHtml = hasArmor || def.ab?.length
      ? `<div class="uc-armor">${hasArmor ? `<span class="arm-v"><span class="arm-face">${statIconSvg("kineticArmor", 10)}<b>${def.arm![1]}</b>/${statIconSvg("heatArmor", 10)}<b>${def.arm![2]}</b></span></span>` : ""}${def.ab?.length ? `<span class="uc-abs">${def.ab.map((t) => `<i class="uc-ab">${esc(t)}</i>`).join("")}</span>` : ""}</div>`
      : "";
    const weaponsHtml = def.weapons.length
      ? `<div class="uc-sec"><table class="uc-wpn-tbl">${def.weapons.map((w) => {
          const air = Math.max(w.r[1], w.r[2]);
          return `<tr><td>${esc(w.n)}<br><span class="sub">${esc(w.a ?? "")}${w.g ? " · 制导" : ""}${w.at ? " · 攻顶" : ""}${w.pen ? ` · 穿深&nbsp;${w.pen}` : ""}</span></td>
            <td class="r">${w.r[0] ? `对地 ${km(w.r[0])}` : ""}${air ? `<br>对空 ${km(air)}` : ""}${w.min ? `<br>最小 ${km(w.min)}` : ""}</td></tr>`;
        }).join("")}</table></div>`
      : "";

    card.hidden = false;
    card.innerHTML = `<div class="uc-head">
        <span class="ms">${unitIcon(def, colKey, 18, pHex, this.enamelFinish)}</span>
        <div class="uc-title">
          <div class="uc-title-top"><h3>${esc(def.name)}</h3><span class="uc-cost-pill">${track.cost || def.cost} 点</span></div>
          <div class="sub"><i class="pdot" style="background:${pHex}"></i>${teamTag} · <span style="color:color-mix(in srgb, ${pHex}, white 48%)">${esc(pl?.name ?? "未知玩家")}</span> · ${lifeTxt}</div>
        </div>
        <button type="button" class="icon uc-close" data-act="close" aria-label="关闭">${UI_ICONS.close}</button>
      </div>
      <div class="uc-stats">
        <div class="uc-stat"><span>隐蔽</span><b>${def.stealth}</b>${def.type === "Helicopter" || def.type === "Plane" ? "" : "<small>林楼×2</small>"}</div>
        <div class="uc-stat"><span>视野</span><b>${km(def.vision[0])}</b><small>低 ${km(def.vision[1])}</small></div>
        <div class="uc-stat"><span>生命</span><b>${hpVal ?? "—"}</b><small>#${track.netId}</small></div>
      </div>
      ${armHtml}
      <div class="uc-eye" id="rcEyeBox"></div>
      ${modsHtml}
      ${weaponsHtml}
      <div class="uc-foot">
        <div class="opts">
          <label class="chk"><input type="checkbox" data-opt="rings" ${this.inspectOpts.rings ? "checked" : ""}/>射程圈</label>
          <label class="chk"><input type="checkbox" data-opt="viewshed" ${this.inspectOpts.viewshed ? "checked" : ""}/>真实视野</label>
        </div>
        ${this.inspectOpts.viewshed ? `<div class="vsrow"><span>目标</span><select data-opt="preset">${presetOpts}</select></div>` : ""}
        <div class="btns">
          <button type="button" data-act="focus">定位</button>
          <button type="button" data-act="follow" class="${this.followSelected ? "on" : ""}">${this.followSelected ? "跟随中" : "跟随视角"}</button>
          <button type="button" data-act="filter">${this.filterPlayerId === track.clientId ? "全员" : "仅看此人"}</button>
        </div>
      </div>`;

    this.updateSelectedCardLive();

    card.querySelector('[data-act="close"]')?.addEventListener("click", () => this.selectUnit(null));
    card.querySelectorAll<HTMLInputElement>("input[data-opt]").forEach((el) => {
      el.addEventListener("change", () => {
        this.inspectOpts[el.dataset.opt as "rings" | "viewshed"] = el.checked;
        this.syncSelectionOverlay(false);
        this.renderUnitCard();
      });
    });
    card.querySelector<HTMLSelectElement>('select[data-opt="preset"]')?.addEventListener("change", (e) => {
      this.inspectOpts.preset = (e.target as HTMLSelectElement).value as ViewshedPreset;
      this.syncSelectionOverlay(false);
    });
    card.querySelector('[data-act="focus"]')?.addEventListener("click", () => {
      const s = this.displayed(track) ?? { x: track.x[0], y: track.y[0] };
      if (!sample) this.seek(track.spawnMs + 500, true, false, true);
      this.flyToPoint(s.x, s.y, 1200);
    });
    card.querySelector('[data-act="follow"]')?.addEventListener("click", () => {
      this.host.onLocalCamera();
      this.followSelected = !this.followSelected;
      if (this.followSelected) {
        const s = this.displayed(track);
        if (!s) this.seek(track.spawnMs + 500, true, false, true);
        else if (!s.inTransport) this.view.centerOn(s.x, s.y, 0.55);
      }
      const btn = card.querySelector<HTMLButtonElement>('[data-act="follow"]');
      if (btn) {
        btn.classList.toggle("on", this.followSelected);
        btn.textContent = this.followSelected ? "跟随中" : "跟随视角";
      }
    });
    card.querySelector('[data-act="filter"]')?.addEventListener("click", () => {
      this.filterPlayerId = this.filterPlayerId === track.clientId ? null : track.clientId;
      this.sync3D();
      this.placeLabels();
      this.renderUnitCard();
      this.renderDrawer();
    });
  }

  private flyToPoint(x: number, y: number, h2d = 1400) {
    this.host.onLocalCamera();
    this.view.flyTo({ mode: this.view.mode, t: [x, y], h: h2d, o: [0, 750, 750] });
  }

  // ---------- 底部时间轴 & 左侧战报/击杀/出勤抽屉 ----------

  private syncPlayBtn() {
    const b = $("rpPlay");
    b.innerHTML = this.playing
      ? `<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>`
      : `<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
    b.title = this.locked ? "播放和暂停由讲解师控制" : (this.playing ? "暂停" : "播放") + (this.isPrivate ? "（Space，仅本机）" : "（Space，房间内全员同步）");
  }

  private syncSpeedBtns() {
    for (const b of $("rpSpeed").querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("on", Number(b.dataset.s) === this.speed);
    }
  }

  private syncTimelineUI(full: boolean, forceKd = false, skipScrubInput = false) {
    if (!full || !this.frame) return;
    liveText($("rpTime"), fmtTime(this.tMs));
    if (!skipScrubInput && !this.playback.scrubbing) {
      const scrub = $<HTMLInputElement>("rpScrub");
      scrub.value = this.tMs === this.replay?.header.durationMs ? scrub.max : String(Math.round(this.tMs));
    }
    const vp = this.frame.vp;
    const pt = this.frame.phaseTick;
    const diff = pt.alpha - pt.bravo;
    const ptHtml = diff > 0
      ? `<small class="pt t0" title="当前阶段 Alpha 占点领先值">+${diff}</small>`
      : diff < 0
        ? `<small class="pt t1" title="当前阶段 Bravo 占点领先值">+${-diff}</small>`
        : "";
    const score = $("rpScore");
    const scoreHtml = `<span class="vp-k">VP</span><span class="t0">${vp.alpha}</span><em>:</em><span class="t1">${vp.bravo}</span>${ptHtml}`;
    if (score.innerHTML !== scoreHtml) score.innerHTML = scoreHtml;
    if (!this.drawerOpen) return;
    if (this.activeTab === "overview") this.updateLiveStatsUI(forceKd);
    else if (this.activeTab === "sorties" && this.kdScope === "live" && (forceKd || performance.now() - this.lastKdSync > 700)) {
      this.lastKdSync = performance.now();
      this.renderDrawer();
    }
  }

  private updateLiveStatsUI(force = false) {
    if (!this.replay || this.activeTab !== "overview") return;
    const now = performance.now();
    if (!force && now - this.lastKdSync < 240) return;
    this.lastKdSync = now;
    const r = this.replay;
    const isLive = this.kdScope === "live";
    const queryT = isLive ? this.tMs : r.header.durationMs;
    const kd = computeLiveKD(r, queryT);
    const [a, b] = kd.byTeam;
    const total = a.killPts + b.killPts;
    const alpha = total ? Math.round(a.killPts / total * 100) : 50;
    liveText($("rpKdMeta"), isLive ? `${phaseLabel(queryT)} · ${fmtTime(queryT)}` : `终场 · ${fmtTime(queryT)}`);
    liveText($("rpTotals"), `双方合计　出动 ${a.spawned + b.spawned} · 在场 ${a.alive + b.alive} · 击毁 ${a.kills + b.kills}`);
    $("rpKdTrack").classList.toggle("empty", !total);
    $("rpKdBarA").style.width = `${alpha}%`;
    for (const team of [0, 1] as const) {
      const row = kd.byTeam[team];
      const prefix = `rpTeam${team}`;
      liveText($(prefix + "Alive"), String(row.alive));
      liveText($(prefix + "AlivePts"), row.alivePts.toLocaleString("zh-CN"));
      liveText($(prefix + "Kills"), String(row.kills));
      liveText($(prefix + "KillPts"), row.killPts.toLocaleString("zh-CN"));
      liveText($(prefix + "Losses"), String(row.losses));
      liveText($(prefix + "LossPts"), row.lossPts.toLocaleString("zh-CN"));
      liveText($(prefix + "Sorties"), `${row.spawned} / ${row.exited}`);
      liveText($(prefix + "Ratio"), fmtKdRatio(row.killPts, row.lossPts).short);
      liveText($(prefix + "Share"), total ? `${team === 0 ? alpha : 100 - alpha}%` : "—");
    }

    const capEl = document.getElementById("rpCapStrip");
    if (capEl && r.capCount > 0) {
      let owners: (-1 | 0 | 1)[];
      if (isLive && this.frame) {
        owners = this.frame.capOwners;
      } else {
        owners = new Array(r.capCount).fill(-1);
        for (const ce of r.capEvents) owners[ce.capIdx] = ce.owner;
      }
      let c0 = 0, c1 = 0, cn = 0;
      for (const o of owners) {
        if (o === 0) c0++;
        else if (o === 1) c1++;
        else cn++;
      }
      const controls = `<span class="ck">占点控制</span><span class="cv"><i class="cd c0"></i>${this.colors.own === 0 ? "我方" : "敌方"} <b>${c0}</b><i class="cd cn"></i>中立 <b>${cn}</b><i class="cd c1"></i>${this.colors.own === 1 ? "我方" : "敌方"} <b>${c1}</b></span>`;
      if (capEl.innerHTML !== controls) capEl.innerHTML = controls;
    }

    const body = $("rpBody");
    for (const [pid, st] of kd.byPlayer) {
      const pKd = fmtKdRatio(st.killPts, st.lossPts);
      const pill = body.querySelector<HTMLElement>(`[data-kd-pill="${pid}"]`);
      if (pill) {
        liveText(pill, pKd.text);
        const cls = `kd-pill ${pKd.cls}`;
        if (pill.className !== cls) pill.className = cls;
      }
      const cnt = body.querySelector<HTMLElement>(`[data-kd-cnt="${pid}"]`);
      liveText(cnt, `出 ${st.spawned} · 杀 ${st.kills} / 损 ${st.losses}`);
      const pts = body.querySelector<HTMLElement>(`[data-kd-pts="${pid}"]`);
      liveText(pts, `+${fmtPts(st.killPts)} / -${fmtPts(st.lossPts)}`);
      const alive = body.querySelector<HTMLElement>(`[data-active="${pid}"]`);
      liveText(alive, `在场 ${st.alive} · ${st.alivePts} 点`);
      const ec = samplePlayerEcon(r, pid, queryT);
      const ep = body.querySelector<HTMLElement>(`[data-econ-pts="${pid}"]`);
      const ei = body.querySelector<HTMLElement>(`[data-econ-inc="${pid}"]`);
      liveText(ep, ec ? `余额 ${Math.round(ec.pts)}` : "余额 —");
      liveText(ei, ec ? `${ec.inc >= 0 ? "+" : ""}${ec.inc.toFixed(1)}/s` : "");
    }
  }

  private renderDrawer() {
    const body = $("rpBody");
    if (!this.replay) return;
    for (const b of $("rpTabs").querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("on", b.dataset.tab === this.activeTab);
    }
    const r = this.replay;

    if (this.activeTab === "overview") {
      const alphas = [...r.players.values()].filter((p) => p.team === 0).sort((a, b) => a.slotIdx - b.slotIdx);
      const bravos = [...r.players.values()].filter((p) => p.team === 1).sort((a, b) => a.slotIdx - b.slotIdx);
      const scopeHint = this.kdScope === "live" ? "实时点数 K/D" : "全场点数 K/D";
      const renderTeam = (title: string, cls: string, list: typeof alphas) => `
        <div class="rp-sec-h ${cls}"><b>${title}</b><span>${scopeHint}</span></div>
        <div class="rp-plist">${list.map((p) => {
          const specTxt = p.specs.length ? p.specs.join("·") : p.country;
          const hasEcon = r.econ.has(p.id);
          return `
          <button type="button" class="rp-prow${this.filterPlayerId === p.id ? " on" : ""}" data-pid="${p.id}">
            <div class="rp-ptop">
              <span class="pn"><i class="pdot" style="background:${this.colors.player(p.id, p.team)}"></i><span class="pname">${esc(p.name)}</span>${p.id === this.colors.self ? '<small class="rp-me">我</small>' : ""}</span>
              ${p.elo ? `<span class="pelo" title="对局初始 Elo">${p.elo}</span>` : ""}
              <span class="kd-pill zero" data-kd-pill="${p.id}">KD —</span>
            </div>
            <div class="rp-pbot">
              <span class="pnat">${esc(specTxt)}</span>
              <span class="pcnt" data-kd-cnt="${p.id}">杀 0 / 损 0</span>
              <span class="ppts" data-kd-pts="${p.id}">+0 / -0</span>
            </div>
            <div class="rp-pecon"><span data-active="${p.id}"></span>
              ${hasEcon ? `<span data-econ-pts="${p.id}">点数 —</span><span data-econ-inc="${p.id}">收入 —</span>` : ""}
            </div>
          </button>`;
        }).join("")}
        </div>`;
      const smTip = r.stats.artySmokes > 0 ? `含炮击烟幕弹 ${r.stats.artySmokes} 发 + 载具/步兵自烟 ${r.smokes.length - r.stats.artySmokes} 次` : "";
      body.innerHTML = `
        <div class="rp-meta">
          <div><b>#${r.header.fightId}</b> · ${esc(r.header.lobbyType || "对局")}${r.header.eloLow ? ` · Elo ${r.header.eloLow}–${r.header.eloHigh}` : ""}</div>
          <div class="sub" title="${esc(smTip)}">全场 · 补给${r.supplies.length} · 烟幕${r.smokes.length} · 拆楼${r.stats.buildingDestroys}</div>
        </div>
        ${renderOverviewCard({
          scope: this.kdScope, teamA: this.colors.name(0), teamB: this.colors.name(1), showCaps: r.capCount > 0,
        })}
        ${this.filterPlayerId !== null ? `<button type="button" class="rp-clear-filter" id="rpClearFilter">已筛选单人视角 · 点击恢复全员</button>` : ""}
        ${(this.teamView === "all" ? this.colors.own : this.teamView) === 1
          ? `${renderTeam(this.colors.name(1), "t1", bravos)}${renderTeam(this.colors.name(0), "t0", alphas)}`
          : `${renderTeam(this.colors.name(0), "t0", alphas)}${renderTeam(this.colors.name(1), "t1", bravos)}`}
        <div class="rp-tip">已排除返航退场（RTB），并同步还原单位武器改型、炮击烟幕与实时拆楼。快捷键：Space 播/停 · ←/→ 跳 10s · [/] 变速。</div>`;

      this.updateLiveStatsUI(true);

      body.querySelectorAll<HTMLButtonElement>(".rp-kd-seg button").forEach((b) => {
        b.onclick = () => {
          const sc = b.dataset.scope as "live" | "full";
          if (sc === this.kdScope) return;
          this.kdScope = sc;
          this.renderDrawer();
        };
      });
      body.querySelectorAll<HTMLButtonElement>(".rp-prow").forEach((b) => {
        b.onclick = () => {
          const pid = Number(b.dataset.pid);
          this.filterPlayerId = this.filterPlayerId === pid ? null : pid;
          this.sync3D();
          this.placeLabels();
          this.renderDrawer();
        };
      });
      body.querySelector("#rpClearFilter")?.addEventListener("click", () => {
        this.filterPlayerId = null;
        this.sync3D();
        this.placeLabels();
        this.renderDrawer();
      });
      return;
    }

    if (this.activeTab === "kills") {
      const fPl = this.filterPlayerId !== null ? r.players.get(this.filterPlayerId) : null;
      const filtered: { k: ParsedReplay["kills"][number]; idx: number }[] = [];
      r.kills.forEach((k, idx) => {
        if (this.killHighOnly && k.victimCost < 200) return;
        if (this.filterPlayerId !== null && this.killFollowPlayer && k.killerClientId !== this.filterPlayerId && k.victimClientId !== this.filterPlayerId) return;
        if (this.catFilter !== "all") {
          const ku = r.unitByNetId.get(k.killerNetId);
          const vu = r.unitByNetId.get(k.victimNetId);
          const kMatch = trackUnitDef(ku)?.cat === this.catFilter;
          const vMatch = trackUnitDef(vu)?.cat === this.catFilter;
          if (this.killCatRole === "killer" && !kMatch) return;
          if (this.killCatRole === "victim" && !vMatch) return;
          if (this.killCatRole === "any" && !kMatch && !vMatch) return;
        }
        filtered.push({ k, idx });
      });
      const roleTxt = this.killCatRole === "any" ? "全部相关" : this.killCatRole === "killer" ? "作为击杀方" : "作为阵亡方";
      const rows = filtered.map(({ k, idx }) => {
        const ku = r.unitByNetId.get(k.killerNetId);
        const vu = r.unitByNetId.get(k.victimNetId);
        const kd = trackUnitDef(ku);
        const vd = trackUnitDef(vu);
        const kp = ku && r.players.get(ku.clientId);
        const vp = vu && r.players.get(vu.clientId);
        const kc = ku ? this.colors.player(ku.clientId, ku.team) : "#a3a198";
        const vc = vu ? this.colors.player(vu.clientId, vu.team) : "#a3a198";
        const highCls = k.victimCost >= 200 ? " hi" : "";
        const cause = k.killerTeam === null ? "来源不明" : k.killerTeam === k.victimTeam ? "误伤" : "";
        return `<button type="button" class="rp-krow${highCls}" data-kidx="${idx}">
          <span class="kt">${fmtTime(k.t)}</span>
          <span class="km">
            <span class="kline"><b style="color:color-mix(in srgb, ${kc}, white 48%)">${esc(kd?.name ?? (k.killerNetId ? `#${k.killerNetId}` : "未知"))}</b><em>→</em><b style="color:color-mix(in srgb, ${vc}, white 48%)">${esc(vd?.name ?? `#${k.victimNetId}`)}</b></span>
            <span class="ksub"><small>${cause ? cause + " · " : ""}${esc(kp?.name ?? "")}${kp && vp ? " → " : ""}${esc(vp?.name ?? "")}</small>${k.victimCost ? `<span class="kcost${highCls}">${k.victimCost}点</span>` : ""}</span>
          </span>
        </button>`;
      }).join("");
      body.innerHTML = `
        <div class="rp-kbar">
          <button type="button" class="rp-chip${this.killHighOnly ? " on" : ""}" id="rpKillHigh">高价值 ≥200点</button>
          ${this.catFilter !== "all" ? `<button type="button" class="rp-chip on" id="rpKillCatRole" title="点击切换：全部相关 → 作为击杀方 → 作为阵亡方">${CAT_ZH[this.catFilter]}·${roleTxt}</button>` : ""}
          ${fPl ? `<button type="button" class="rp-chip${this.killFollowPlayer ? " on" : ""}" id="rpKillPl"><i class="pdot" style="background:${this.colors.player(fPl.id, fPl.team)}"></i>${esc(fPl.name)}</button>` : ""}
          <span class="rp-kcnt" title="筛选结果 / 全部战损记录，含误伤和来源不明的损失">${filtered.length}/${r.kills.length}</span>
        </div>
        <div class="rp-klist">${rows || `<div class="rp-empty">当前筛选条件下无击杀记录</div>`}</div>`;
      body.querySelector("#rpKillHigh")?.addEventListener("click", () => {
        this.killHighOnly = !this.killHighOnly;
        this.renderDrawer();
      });
      body.querySelector("#rpKillCatRole")?.addEventListener("click", () => {
        this.killCatRole = this.killCatRole === "any" ? "killer" : this.killCatRole === "killer" ? "victim" : "any";
        this.renderDrawer();
      });
      body.querySelector("#rpKillPl")?.addEventListener("click", () => {
        this.killFollowPlayer = !this.killFollowPlayer;
        this.renderDrawer();
      });
      body.querySelectorAll<HTMLButtonElement>(".rp-krow").forEach((b) => {
        b.onclick = () => {
          const k = r.kills[Number(b.dataset.kidx)];
          if (!k || !this.pauseAt(k.t - 1200)) return;
          this.flyToPoint(k.x, k.y, 1100);
          if (k.killerNetId) this.selectUnit(k.killerNetId);
        };
      });
      return;
    }

    if (this.activeTab === "sorties") {
      const isLive = this.kdScope === "live";
      const scopeMs = isLive ? this.tMs : r.header.durationMs;
      const sum = computeSorties(r, scopeMs, {
        cat: this.catFilter,
        playerId: this.filterPlayerId,
        team: this.teamView,
      });
      const fPl = this.filterPlayerId !== null ? r.players.get(this.filterPlayerId) : null;
      const totHtml = this.teamView === 0
        ? `${this.colors.name(0)}出勤 <b class="t0">${sum.totalAlpha}</b>`
        : this.teamView === 1
          ? `${this.colors.name(1)}出勤 <b class="t1">${sum.totalBravo}</b>`
          : `${this.colors.name(0)} <b class="t0">${sum.totalAlpha}</b> / ${this.colors.name(1)} <b class="t1">${sum.totalBravo}</b>`;
      const catCells = CAT_ORDER.map((c) => {
        const st = sum.byCat[c];
        const val = this.teamView === 0
          ? `<span class="t0">${st.alpha}</span>`
          : this.teamView === 1
            ? `<span class="t1">${st.bravo}</span>`
            : `<span class="t0">${st.alpha}</span><em>/</em><span class="t1">${st.bravo}</span>`;
        return `<button type="button" class="rp-catcell${this.catFilter === c ? " on" : ""}" data-sc="${c}">
          <span>${CAT_ZH[c]}</span><b>${val}</b>
        </button>`;
      }).join("");
      const rowsHtml = sum.rows.map((row, idx) => {
        const base = trackBaseDef(r.unitByNetId.get(row.netIds[0]));
        const def = base ? trackUnitDef(r.unitByNetId.get(row.netIds[0])) ?? base : undefined;
        const colKey = this.colors.key(row.team);
        const hex = fPl ? this.colors.player(fPl.id, fPl.team) : this.colors.team(row.team);
        const kd = fmtKdRatio(row.killPts, row.lossPts);
        return `<button type="button" class="rp-srow" data-sidx="${idx}">
          <span class="ms">${def ? unitIcon(def, colKey, 16, hex, this.enamelFinish) : "?"}</span>
          <span class="sm">
            <span class="stop">
              <span class="snm" title="${esc(row.name)}">${esc(row.name)}</span>
              <span class="scnt">×${row.count}</span>
            </span>
            <span class="sbot">
              <span>${row.cost}点</span>
              ${row.alive > 0 ? `<span class="salive">${isLive ? "在场" : "终场"}${row.alive}</span>` : ""}
              <span>杀${row.kills}/损${row.losses}</span>
              <span class="skd ${kd.cls}">${kd.text}</span>
            </span>
          </span>
        </button>`;
      }).join("");
      body.innerHTML = `
        <div class="rp-sbar">
          <span class="rp-stot">${totHtml}${fPl ? ` · ${esc(fPl.name)}` : ""}</span>
          <div class="rp-kd-seg" role="group" aria-label="统计区间">
            <button type="button" class="${isLive ? "on" : ""}" data-scope="live">实时</button>
            <button type="button" class="${!isLive ? "on" : ""}" data-scope="full">全场</button>
          </div>
        </div>
        <div class="rp-catgrid">${catCells}</div>
        <div class="rp-slist">${rowsHtml || `<div class="rp-empty">当前筛选条件下暂无出勤记录</div>`}</div>`;
      body.querySelectorAll<HTMLButtonElement>(".rp-kd-seg button").forEach((b) => {
        b.onclick = () => {
          const sc = b.dataset.scope as "live" | "full";
          if (sc === this.kdScope) return;
          this.kdScope = sc;
          this.renderDrawer();
        };
      });
      body.querySelectorAll<HTMLButtonElement>(".rp-catcell").forEach((b) => {
        b.onclick = () => {
          const c = b.dataset.sc as UnitDef["cat"];
          this.catFilter = this.catFilter === c ? "all" : c;
          this.syncCatBtns();
          this.sync3D();
          this.placeLabels();
          this.renderDrawer();
          this.view.requestRender();
        };
      });
      body.querySelectorAll<HTMLButtonElement>(".rp-srow").forEach((b) => {
        b.onclick = () => {
          const row = sum.rows[Number(b.dataset.sidx)];
          if (!row || !row.netIds.length) return;
          // 优先定位当前仍在场的实例，否则定位最近出动的实例
          let pick = row.netIds[row.netIds.length - 1];
          for (const nid of row.netIds) {
            const tr = r.unitByNetId.get(nid);
            if (tr && tr.spawnMs <= this.tMs && this.tMs <= tr.despawnMs) { pick = nid; break; }
          }
          const tr = r.unitByNetId.get(pick);
          if (!tr) return;
          const s = this.displayed(tr);
          if (!s && !this.pauseAt(tr.spawnMs + 500)) return;
          const pos = this.displayed(tr) ?? { x: tr.x[0], y: tr.y[0] };
          this.selectUnit(pick);
          this.flyToPoint(pos.x, pos.y, 1200);
        };
      });
    }
  }

  private bindUI() {
    $("rpPlay").onclick = () => this.togglePlay();
    $("rpSpeed").addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-s]");
      if (b) this.setSpeed(Number(b.dataset.s));
    });
    const scrub = $<HTMLInputElement>("rpScrub");
    // 首次 input 才开始拖动。仅按住滑块时仍要跟随共享进度。
    const endScrubPointer = () => {
      if (this.playback.scrubbing) this.commitScrub();
    };
    addEventListener("pointerup", endScrubPointer);
    addEventListener("mouseup", endScrubPointer);
    addEventListener("pointercancel", endScrubPointer);
    addEventListener("blur", endScrubPointer);
    scrub.addEventListener("input", () => {
      this.scheduleScrub(Number(scrub.value));
    });
    scrub.addEventListener("change", () => {
      this.commitScrub(Number(scrub.value));
    });
    $("rpTracersBtn").onclick = () => {
      this.showTracers = !this.showTracers;
      $("rpTracersBtn").classList.toggle("on", this.showTracers);
      this.sync3D();
      this.view.requestRender();
    };
    $("rpSmokesBtn").onclick = () => {
      this.showSmokes = !this.showSmokes;
      $("rpSmokesBtn").classList.toggle("on", this.showSmokes);
      this.sync3D();
      this.placeLabels();
      this.syncSelectionOverlay();
      this.view.requestRender();
    };
    $("rpSupplyBtn").onclick = () => {
      this.showSupplies = !this.showSupplies;
      $("rpSupplyBtn").classList.toggle("on", this.showSupplies);
      this.sync3D();
      this.placeLabels();
      this.view.requestRender();
    };
    $("rpLabelsBtn").onclick = () => {
      this.showUnitNames = !this.showUnitNames;
      $("rpLabelsBtn").classList.toggle("on", this.showUnitNames);
      this.placeLabels();
    };
    $("rpDrawerBtn").onclick = () => {
      const open = !this.drawerOpen;
      if (open) this.host.onOpenDrawer?.();
      this.setDrawerOpen(open);
    };
    $("rpRetry").onclick = () => void this.followRoom(true);
    $("rpDismiss").onclick = () => { $("rpSyncError").hidden = true; };
    $("rpExitBtn").onclick = () => this.store.room ? void this.endRoomReplay() : this.exit();
    $("rpColors").addEventListener("click", e => {
      const side = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-own]")?.dataset.own;
      if (side && side !== String(this.colors.own)) this.applyColors(side === "1" ? 1 : 0);
    });
    $<HTMLSelectElement>("rpSelf").onchange = e => {
      const own = this.colors.own;
      this.selfByTeam[own] = Number((e.target as HTMLSelectElement).value);
      this.applyColors(own);
    };
    $("rpPovBar").addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-pov]");
      if (!b) return;
      const v = b.dataset.pov === "0" ? 0 : b.dataset.pov === "1" ? 1 : "all";
      if (v === this.teamView) return;
      this.fog.invalidate();
      this.teamView = v;
      // 切到固定阵营视角时，若此前单人筛选属于另一阵营则自动解除，以免挡住本方视角
      if (this.teamView !== "all" && this.filterPlayerId !== null && this.replay) {
        const pl = this.replay.players.get(this.filterPlayerId);
        if (pl && pl.team !== this.teamView) this.filterPlayerId = null;
      }
      this.syncPovBtns();
      this.sync3D(true);
      this.placeLabels();
      this.renderDrawer();
      this.view.requestRender();
    });
    $<HTMLInputElement>("rpFowMesh").addEventListener("change", (e) => {
      this.showTeamFog = (e.target as HTMLInputElement).checked;
      this.sync3D(true);
      this.view.requestRender();
    });
    $<HTMLInputElement>("rpFowHide").addEventListener("change", (e) => {
      this.hideUnspotted = (e.target as HTMLInputElement).checked;
      this.sync3D(true);
      this.placeLabels();
      this.view.requestRender();
    });
    $("rpTabs").addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-tab]");
      const tab = b?.dataset.tab;
      if (tab !== "overview" && tab !== "kills" && tab !== "sorties") return;
      this.activeTab = tab;
      this.renderDrawer();
    });
    $("rpCatBar").addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-cat]");
      if (!b) return;
      this.catFilter = b.dataset.cat as "all" | UnitDef["cat"];
      this.syncCatBtns();
      this.sync3D();
      this.placeLabels();
      this.renderDrawer();
      this.view.requestRender();
    });

    // 点选回放中的单位图标 / 驻楼叠牌徽标（绘图模式下由 passthrough 放行画笔）
    this.labelRoot.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const nid = this.board.target(e);
      if (nid === undefined) return;
      e.preventDefault();
      e.stopPropagation();
      this.selectUnit(this.selectedNetId === nid ? null : nid);
    });

    // 平移模式下在地图空白地面左键单击，取消回放单位选中并关闭右上详情卡（拖动视角不触发）
    let groundDown: [number, number] | null = null;
    this.view.canvas.addEventListener("pointerdown", (e) => {
      const idle = this.active && this.selectedNetId !== null && this.view.canvas.dataset.tool === "pan";
      groundDown = e.button === 0 && !e.defaultPrevented && idle ? [e.clientX, e.clientY] : null;
    });
    this.view.canvas.addEventListener("pointerup", (e) => {
      if (groundDown && e.button === 0 && Math.hypot(e.clientX - groundDown[0], e.clientY - groundDown[1]) < 4) {
        this.selectUnit(null);
      }
      groundDown = null;
    });
    this.view.canvas.addEventListener("pointercancel", () => {
      groundDown = null;
    });
  }
}
