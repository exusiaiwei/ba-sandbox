// 回放播放器视图层：60fps 3D 单位/弹道/烟幕/补给渲染、同队玩家分色、对象池军标、房间同步回放与战报/击杀/出勤抽屉。
import * as THREE from "three";
import type * as Y from "yjs";
import { FOREST, SMOKE_HEIGHT, type RubbleFootprint, type SmokePuff } from "./heightfield";
import { helicopterEye } from "./helicopter";
import { activityBins } from "./replay-activity";
import { downloadReplay } from "./replay-sync";
import { ReplayColors, teamColor, type Team } from "./replay-colors";
import { iconMode, prepareFaIcons, setIconMode, unitIcon, type IconMode } from "./icons";
import type { MapEntry } from "./maps";
import { DEFAULT_SUPPLY_R, FA_VIEWSHED_PRESETS, formatDist, VIEWSHED_PRESETS, type Overlay, type ViewshedPreset } from "./overlay";
import {
  applyPlateStatus,
  buildPlateInnerHtml,
  describeCrit,
  ensurePlateDefs,
  layoutRoofSquads,
  MAN_ICON_SVG,
  type PlateStatusCache,
} from "./plate-hud";
import "./plate-hud.css";
import {
  computeLiveKD,
  computeSorties,
  computeTeamSpotted,
  matchReplayMap,
  parseReplayStream,
  peekReplayZip,
  replaySourceLabel,
  samplePlayerEcon,
  sampleReplayFrame,
  sampleUnitAt,
  sampleUnitStatus,
  squadAliveMen,
  trackUnitDef,
  type ParsedReplay,
  type ReplayFrame,
  type ReplayUnitTrack,
  type SampledUnit,
} from "./replay";
import { activeRadar, FA_CREW, faOptics, faWeaponRange, lastAt } from "./replay-mechanics";
import type { BuildingHit, Scenery } from "./scenery";
import { smokeRingTexture } from "./smoke-tex";
import {
  dioramaFireGeometry,
  dioramaPlumeGeometry,
  dioramaSmokeGeometry,
  dioramaSupplyBeaconGeometry,
  dioramaSupplyGeometry,
  makeDioramaSmokeMaterial,
  makeDioramaSupplyMaterial,
} from "./diorama-fx";
import type { Store } from "./store";
import { UI_ICONS } from "./ui-icons";
import { statIconSvg } from "./game-icons";
import { CAT_ORDER, CAT_ZH, prepareFreedomArrowUnits, setFreedomArrowUnits, unitDef, unitModSummary, type UnitDef } from "./units";
import type { View } from "./view";
import { TeamFog, type GroundObserver } from "./team-fog";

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

function phaseLabel(tMs: number, replay: ParsedReplay): string {
  if (replay.fa) {
    if (replay.battleStartMs !== undefined && tMs < replay.battleStartMs) return "开局准备";
    if (replay.header.partialRecording) return "录制片段";
    if (replay.conquest && replay.battleStartMs !== undefined) {
      const elapsed = (tMs - replay.battleStartMs) / 1000;
      const config = replay.fa.conquest;
      if (elapsed < config.openingDelaySeconds) return "初次接触";
      if (config.destructionRate > 0 && config.destructionWindowSeconds > 0 &&
          elapsed >= replay.conquest.durationSeconds - config.destructionWindowSeconds) return "征服与摧毁";
      return "征服";
    }
    if (!replay.phaseEndsMs.length) return "对局中";
    return `Phase ${1 + replay.phaseEndsMs.filter(end => end <= tMs).length}`;
  }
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

const MAX_UNITS = 512;
const MAX_SMOKES = 256;
const MAX_SUPPLIES = 128;
const MAX_KILLS = 64;
const MAX_LINES = 1024;
const SUPPLY_ICON_SVG = `<svg class="ico" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8l8-4 8 4v8l-8 4-8-4V8z"/><path d="M4 8l8 4 8-4"/><path d="M12 12v8"/></svg>`;

export interface ReplayHost {
  maps(): MapEntry[];
  currentSlug(): string;
  author(): string;
  onLocalCamera(): void;
  ensureMap(slug: string | undefined, signal: AbortSignal): Promise<void>;
  onModeChange(active: boolean): void;
  onSmokesChanged(): void;
  onRubbleChanged(): void;
  setLoading(text: string | null): void;
}

const SPEEDS = [1, 2, 4, 8, 16] as const;

export class ReplayPlayer {
  private group = new THREE.Group();
  private unitMesh: THREE.InstancedMesh;
  private smokeCloudMesh: THREE.InstancedMesh;
  private smokeRingMesh: THREE.InstancedMesh;
  private supplyRingMesh: THREE.InstancedMesh;
  private supplyFillMesh: THREE.InstancedMesh;
  private supplyPileMesh: THREE.InstancedMesh;
  private supplyBeaconMesh: THREE.InstancedMesh;
  private killMesh: THREE.InstancedMesh;
  private killFireMesh: THREE.InstancedMesh;
  private killPlumeMesh: THREE.InstancedMesh;
  private lineGeo: THREE.BufferGeometry;
  private linePos = new Float32Array(MAX_LINES * 6);
  private lineCol = new Float32Array(MAX_LINES * 6);
  private lineObj: THREE.LineSegments;
  private fog: TeamFog;
  private labelPool = new Map<number, {
    el: HTMLElement;
    cache: PlateStatusCache;
    nameLen: number;
    baseTitle: string;
    statusSig: string;
  }>();
  private roofPool = new Map<string, {
    el: HTMLElement;
    pill: HTMLElement;
    isStack: boolean;
    sig: string;
  }>();
  private pinnedRoofs = new Set<string>();
  private hoveredRoof: string | null = null;
  private roofCloseTimer: number | undefined;
  private supplyPool = new Map<number, HTMLElement>();
  private labelRoot: HTMLElement;

  private replay: ParsedReplay | null = null;
  /** 进入 FA 回放时临时覆盖的图标模式；退出或加载失败时恢复。 */
  private faIconRestore: IconMode | null = null;
  private frame: ReplayFrame | null = null;
  private resolvedBuildings: { t: number; idx: number }[] = [];
  private lastRubbleCount = -1;
  private tMs = 0;
  private playing = false;
  private speed = 4;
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
  private lastFaVisionMs = -1;
  private spottedUnits = new Set<number>();
  private spottedSupplies = new Set<number>();
  private lastFogSync = 0;
  private drawerOpen = true;
  private activeTab: "overview" | "kills" | "sorties" = "overview";
  private kdScope: "live" | "full" = "live";
  private killHighOnly = false;
  private killFollowPlayer = true;
  private filterPlayerId: number | null = null;
  private selectedNetId: number | null = null;
  private followSelected = false;
  private inspectOpts: { rings: boolean; viewshed: boolean; preset: ViewshedPreset } = {
    rings: true,
    viewshed: true,
    preset: "dual",
  };
  private rafId = 0;
  private lastPerf = 0;
  private lastUiSync = 0;
  private lastKdSync = 0;
  private lastSelSync = 0;
  private lastSmokeSig = "";
  private scrubbing = false;
  private scrubRaf = 0;
  private pendingScrubMs: number | null = null;

  // 房间共享回放状态
  private loadedFileId = "";
  private loadedFileName = "";
  private pending: { controller: AbortController; fileId: string | null } | null = null;
  private failedFileId = "";
  private uploadError = "";
  private observedMap: Y.Map<unknown> | null = null;
  private lastRoomPub = 0;

  constructor(
    private view: View,
    private overlay: Overlay,
    private scenery: Scenery,
    private store: Store,
    private host: ReplayHost,
  ) {
    this.group.visible = false;
    view.scene.add(this.group);

    // 1. 单位地面精致细环（按玩家分色，贴合标牌底座不喧宾夺主）
    const uGeo = new THREE.RingGeometry(4.4, 5.9, 36).rotateX(-Math.PI / 2);
    const uMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.84, depthWrite: false });
    this.unitMesh = new THREE.InstancedMesh(uGeo, uMat, MAX_UNITS);
    this.unitMesh.count = 0;
    this.unitMesh.frustumCulled = false;
    this.unitMesh.renderOrder = 6;
    this.group.add(this.unitMesh);

    // 2. 低模立体高耸棉絮烟幕（与低模树同宗平直着色 + 地面精确 LOS 虚线遮蔽环）
    const sPlane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const sCloudMat = makeDioramaSmokeMaterial(0.86, true);
    this.smokeCloudMesh = new THREE.InstancedMesh(dioramaSmokeGeometry(), sCloudMat, MAX_SMOKES);
    this.smokeCloudMesh.count = 0;
    this.smokeCloudMesh.frustumCulled = false;
    this.smokeCloudMesh.renderOrder = 6;
    this.group.add(this.smokeCloudMesh);

    const sRingMat = new THREE.MeshBasicMaterial({
      map: smokeRingTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.smokeRingMesh = new THREE.InstancedMesh(sPlane, sRingMat, MAX_SMOKES);
    this.smokeRingMesh.count = 0;
    this.smokeRingMesh.frustumCulled = false;
    this.smokeRingMesh.renderOrder = 7;
    this.group.add(this.smokeRingMesh);

    // 3. 活跃补给堆（低模军用补给垛 + 阵营色细底环 + 50 引擎米 = 100 m 细补给半径圈）
    const srGeo = new THREE.RingGeometry(DEFAULT_SUPPLY_R - 0.9, DEFAULT_SUPPLY_R, 64).rotateX(-Math.PI / 2);
    const srMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.56, depthWrite: false });
    this.supplyRingMesh = new THREE.InstancedMesh(srGeo, srMat, MAX_SUPPLIES);
    this.supplyRingMesh.count = 0;
    this.supplyRingMesh.frustumCulled = false;
    this.supplyRingMesh.renderOrder = 5;
    this.group.add(this.supplyRingMesh);

    const sfGeo = new THREE.CircleGeometry(DEFAULT_SUPPLY_R, 32).rotateX(-Math.PI / 2);
    const sfMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.065, depthWrite: false });
    this.supplyFillMesh = new THREE.InstancedMesh(sfGeo, sfMat, MAX_SUPPLIES);
    this.supplyFillMesh.count = 0;
    this.supplyFillMesh.frustumCulled = false;
    this.supplyFillMesh.renderOrder = 4;
    this.group.add(this.supplyFillMesh);

    this.supplyPileMesh = new THREE.InstancedMesh(dioramaSupplyGeometry(), makeDioramaSupplyMaterial(1), MAX_SUPPLIES);
    this.supplyPileMesh.count = 0;
    this.supplyPileMesh.frustumCulled = false;
    this.supplyPileMesh.castShadow = true;
    this.supplyPileMesh.receiveShadow = true;
    this.supplyPileMesh.renderOrder = 5;
    this.group.add(this.supplyPileMesh);

    const sbMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.78, depthWrite: false });
    this.supplyBeaconMesh = new THREE.InstancedMesh(dioramaSupplyBeaconGeometry(), sbMat, MAX_SUPPLIES);
    this.supplyBeaconMesh.count = 0;
    this.supplyBeaconMesh.frustumCulled = false;
    this.supplyBeaconMesh.renderOrder = 5;
    this.group.add(this.supplyBeaconMesh);

    // 4. 击杀闪环 + 低模棱面爆燃火簇 + 升腾炭灰黑烟豆
    const kGeo = new THREE.RingGeometry(0.72, 1.0, 28).rotateX(-Math.PI / 2);
    const kMat = new THREE.MeshBasicMaterial({
      color: 0xffc857,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.killMesh = new THREE.InstancedMesh(kGeo, kMat, MAX_KILLS);
    this.killMesh.count = 0;
    this.killMesh.frustumCulled = false;
    this.killMesh.renderOrder = 8;
    this.group.add(this.killMesh);

    const kfMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
    });
    this.killFireMesh = new THREE.InstancedMesh(dioramaFireGeometry(), kfMat, MAX_KILLS);
    this.killFireMesh.count = 0;
    this.killFireMesh.frustumCulled = false;
    this.killFireMesh.renderOrder = 9;
    this.group.add(this.killFireMesh);

    const kpMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.98,
      metalness: 0,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.killPlumeMesh = new THREE.InstancedMesh(dioramaPlumeGeometry(), kpMat, MAX_KILLS);
    this.killPlumeMesh.count = 0;
    this.killPlumeMesh.frustumCulled = false;
    this.killPlumeMesh.renderOrder = 8;
    this.group.add(this.killPlumeMesh);

    // 5. 弹道 / 导弹尾迹 / 空中单位高度垂线
    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute("position", new THREE.BufferAttribute(this.linePos, 3));
    this.lineGeo.setAttribute("color", new THREE.BufferAttribute(this.lineCol, 3));
    this.lineGeo.setDrawRange(0, 0);
    this.lineObj = new THREE.LineSegments(
      this.lineGeo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.lineObj.frustumCulled = false;
    this.lineObj.renderOrder = 9;
    this.group.add(this.lineObj);

    this.fog = new TeamFog(view, this.group);

    this.labelRoot = $("replayLabels");
    ensurePlateDefs();
    this.bindUI();
    this.attachRoomSync();
    store.onDocChange(() => this.attachRoomSync());
    store.onLecture(() => this.updatePermissions());
    view.onFrame(() => this.placeLabels());
  }

  get active(): boolean {
    return this.replay !== null;
  }

  get sharedSecond(): number | null {
    return this.loadedFileId && this.replay ? Math.floor(this.tMs / 1000) : null;
  }

  /** 当前帧活跃的回放烟幕列表（供主程序与手动烟幕合并写入 HeightField） */
  activeSmokes(): SmokePuff[] {
    if (!this.replay || !this.frame || !this.showSmokes) return [];
    return this.frame.smokes.map((s) => ({ x: s.x, y: s.y, r: s.r }));
  }

  /** 当前时刻前已摧毁的回放建筑索引（供主程序同步坍塌 3D 建筑与 HeightField 视野） */
  activeDestroyedBuildings(): number[] {
    if (!this.replay || this.resolvedBuildings.length === 0) return [];
    const out: number[] = [];
    for (const b of this.resolvedBuildings) {
      if (b.t > this.tMs) break;
      out.push(b.idx);
    }
    return out;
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

  /** 快捷键快退/快进（毫秒增量） */
  nudge(deltaMs: number) {
    if (!this.replay) return;
    this.seek(this.tMs + deltaMs, true, false, true);
  }

  /** 快捷键升降倍速（-1 降速 / +1 加速） */
  stepSpeed(dir: -1 | 1) {
    if (!this.replay) return;
    const idx = SPEEDS.indexOf(this.speed as (typeof SPEEDS)[number]);
    const next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (idx < 0 ? 2 : idx) + dir))];
    if (next !== this.speed) this.setSpeed(next);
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
      this.spottedUnits.clear();
      this.spottedSupplies.clear();
      this.fog.hide();
      return;
    }
    const mechanics = this.frame.fa?.detection;
    const now = performance.now();
    if (!force && now - this.lastFogSync < 240) return;
    this.lastFogSync = now;

    // 1. 精确 3D 判定敌方在场单位与补给是否已被所选阵营发现
    const continuing = mechanics && !this.scrubbing && this.lastFaVisionMs >= 0 && this.frame.tMs >= this.lastFaVisionMs;
    const previous = continuing ? { spottedUnits: this.spottedUnits, spottedSupplies: this.spottedSupplies } : undefined;
    const sp = computeTeamSpotted(this.frame, this.teamView, hf, this.scenery, previous);
    this.lastFaVisionMs = mechanics ? this.frame.tMs : -1;
    this.spottedUnits = sp.spottedUnits;
    this.spottedSupplies = sp.spottedSupplies;

    // 2. 若开启阵营迷雾，用离屏双画布渲染全队联合 3D 视域（含地形/建筑/林地/烟幕遮挡）
    if (!this.showTeamFog) {
      this.fog.hide();
      return;
    }

    const observers: GroundObserver[] = [];
    for (const u of this.frame.units) {
      if (u.track.team !== this.teamView || u.inTransport || u.track.fa?.scenario) continue;
      if (u.track.fa?.deathMs !== undefined && u.track.fa.deathMs <= this.frame.tMs) continue;
      if (!hf.inside(u.x, u.y)) continue;
      const def = trackUnitDef(u.track);
      if (!def || def.vision[0] <= 0) continue;
      const { eye, inBuilding, footprints } = this.resolveUnitEye(u);
      observers.push({ x: u.x, y: u.y, eye, inBuilding, footprints, optics: def.vision[0] });
    }
    this.fog.paint(observers, undefined, mechanics);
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
    this.colors = new ReplayColors(this.replay.players.values(), own, this.selfByTeam[own]);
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
      document.documentElement.style.setProperty(`--team-${team}`, teamColor(team, own));
      $("rpPovBar").querySelector(`[data-pov="${team}"]`)!.textContent = this.colors.name(team);
    }
    this.overlay.setOwnTeam(own);
    if (!refresh) return;
    try {
      localStorage.setItem(this.colorPrefKey, JSON.stringify({ own, self: this.selfByTeam }));
    } catch { /* 禁用存储时仍然可以切换本次配色 */ }
    this.sync3D();
    this.refreshIcons();
    this.syncSelectionOverlay();
    this.syncLifeBar();
    this.renderDrawer();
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
    this.drawerOpen = open;
    if (this.replay) $("replayDrawer").hidden = !open;
    $("rpDrawerBtn").classList.toggle("on", open);
  }

  /** 刷新图标样式（如用户切换了游戏标牌 / 北约军标） */
  refreshIcons() {
    if (!this.replay) return;
    for (const item of this.labelPool.values()) item.el.remove();
    this.labelPool.clear();
    for (const item of this.roofPool.values()) item.el.remove();
    this.roofPool.clear();
    this.pinnedRoofs.clear();
    this.hoveredRoof = null;
    if (this.roofCloseTimer !== undefined) {
      clearTimeout(this.roofCloseTimer);
      this.roofCloseTimer = undefined;
    }
    for (const el of this.supplyPool.values()) el.remove();
    this.supplyPool.clear();
    if (this.frame) this.placeLabels();
    if (this.selectedNetId !== null) this.renderUnitCard();
  }

  /** 地形高差夸张或视角变更后刷新回放 3D 对象高度 */
  refresh3D() {
    if (!this.replay || !this.frame) return;
    this.fog.refresh3D();
    this.sync3D(true);
    this.placeLabels();
    this.view.requestRender();
  }

  // ---------- 房间共享回放同步 ----------

  private updatePermissions() {
    const locked = this.store.watchingLecture;
    for (const el of document.querySelectorAll<HTMLButtonElement | HTMLInputElement>("#rpPlay, #rpScrub, #rpSpeed button, #rpExitBtn")) {
      el.disabled = locked;
    }
    $("rpScrub").title = locked ? "讲解式下只有讲解师可以调整进度" : "";
    if (locked) {
      // 处理讲解开始时仍在拖动进度条、上传或解码本机文件的情况。
      if (this.pending?.fileId === null) this.cancelLoad();
      if (this.scrubRaf) cancelAnimationFrame(this.scrubRaf);
      this.scrubRaf = 0;
      this.pendingScrubMs = null;
      this.scrubbing = false;
      this.stopFollow();
      if (this.replay && !this.loadedFileId) this.exit(false, true);
      void this.applyRoomState();
    }
    this.syncPlayBtn();
    this.updateSyncTag();
  }

  private roomObserver = (e: Y.YMapEvent<unknown>) => {
    if (e.transaction.origin === "local-replay") return;
    void this.applyRoomState();
  };

  private cancelLoad() {
    this.pending?.controller.abort();
    if (this.pending) this.host.setLoading(null);
    this.pending = null;
    this.failedFileId = "";
    $("rpSyncError").hidden = true;
  }

  private beginLoad(fileId: string | null) {
    this.cancelLoad();
    const controller = new AbortController();
    this.pending = { controller, fileId };
    return controller.signal;
  }

  private attachRoomSync() {
    this.cancelLoad();
    if (this.loadedFileId) this.exit(false, true);
    this.observedMap?.unobserve(this.roomObserver);
    this.observedMap = this.store.replayState;
    this.observedMap.observe(this.roomObserver);
    const p = this.store.provider;
    if (p) {
      // IndexedDB 可能先于网络返回旧回放。初次进房及每次重连，等服务端同步完成再取当前状态。
      p.on("sync", (synced) => {
        if (p !== this.store.provider) return;
        this.updateSyncTag();
        if (synced) void this.applyRoomState(true);
      });
      if (p.synced) void this.applyRoomState();
    }
    this.updateSyncTag();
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

  private publishRoomState(force = false, exiting = false) {
    // 本机回放（含上传失败）不能改写其他人的进度。
    if (this.store.watchingLecture || !this.store.room || !this.store.provider?.synced || (!exiting && !this.loadedFileId)) return;
    const now = Date.now();
    if (!force && now - this.lastRoomPub < 110) return;
    this.lastRoomPub = now;
    const rm = this.store.replayState;
    this.store.doc.transact(() => {
      if (exiting || !this.replay) {
        rm.set("fileId", "");
        rm.set("playing", false);
        rm.set("updatedAt", now);
        rm.set("by", this.host.author());
        return;
      }
      rm.set("fileId", this.loadedFileId);
      rm.set("fileName", this.loadedFileName);
      rm.set("mapSlug", this.host.currentSlug());
      rm.set("fightId", this.replay.header.fightId);
      rm.set("playing", this.playing);
      rm.set("baseTMs", Math.round(this.tMs));
      rm.set("speed", this.speed);
      rm.set("updatedAt", now);
      rm.set("by", this.host.author());
    }, "local-replay");
    this.updateSyncTag();
  }

  private async applyRoomState(retry = false) {
    const room = this.store.room;
    if (!room || !this.store.provider?.synced || this.pending?.fileId === null) return;
    const rm = this.store.replayState;
    const fileId = String(rm.get("fileId") ?? "");
    if (this.pending?.fileId === fileId) return;
    if (this.pending || (this.failedFileId && this.failedFileId !== fileId)) this.cancelLoad();
    if (!fileId) {
      if (this.loadedFileId) this.exit(false, true);
      this.updateSyncTag();
      return;
    }

    if (fileId !== this.loadedFileId) {
      if (this.failedFileId === fileId && !retry) return;
      const reload = this.failedFileId === fileId;
      if (this.loadedFileId) this.exit(false, true);
      const signal = this.beginLoad(fileId);
      const fileName = String(rm.get("fileName") || "room.replay.zip");
      this.host.setLoading(`同步房间回放 ${fileName}…`);
      try {
        const ab = await downloadReplay(this.replayApiUrl(`${room.id}/${fileId}`), room.key, signal,
          () => this.host.setLoading("下载中断，正在重试…"), reload);
        signal.throwIfAborted();
        await this.loadArrayBuffer(ab, fileName, fileId, true, signal);
      } catch (err) {
        if (signal.aborted) return;
        this.failedFileId = fileId;
        $("rpSyncError").querySelector("span")!.textContent = `回放未同步 · ${(err as Error).message}`;
        $("rpSyncError").hidden = false;
      } finally {
        if (!signal.aborted) {
          this.pending = null;
          this.host.setLoading(null);
        }
      }
      // 解码期间房间可能已暂停、变速或跳转，读取最新进度。
      if (!signal.aborted && this.loadedFileId === fileId) void this.applyRoomState();
      return;
    }

    if (!this.replay) return;
    const remotePlaying = Boolean(rm.get("playing"));
    const remoteSpeed = Number(rm.get("speed")) || 4;
    const remoteBase = Number(rm.get("baseTMs")) || 0;
    const remoteAt = Number(rm.get("updatedAt")) || Date.now();
    const targetT = Math.max(
      0,
      Math.min(
        this.replay.header.durationMs,
        remotePlaying ? remoteBase + Math.max(0, Date.now() - remoteAt) * remoteSpeed : remoteBase,
      ),
    );
    const speedChanged = this.speed !== remoteSpeed;
    this.speed = remoteSpeed;
    this.syncSpeedBtns();
    const drift = Math.abs(this.tMs - targetT);
    const stateChanged = this.playing !== remotePlaying;
    this.playing = remotePlaying;
    this.syncPlayBtn();
    if (!this.scrubbing && (drift > 350 || !remotePlaying || stateChanged || speedChanged)) {
      this.seek(targetT, !remotePlaying, true);
    }
    if (this.playing) this.startLoop();
    else {
      this.stopLoop();
      this.syncSelectionOverlay();
    }
    this.updateSyncTag();
  }

  private updateSyncTag() {
    const el = document.getElementById("rpSyncTag");
    if (!el) return;
    if (!this.store.room || !this.replay) {
      el.hidden = true;
      return;
    }
    const by = String(this.store.replayState.get("by") ?? "");
    const synced = Boolean(this.loadedFileId && this.store.provider?.synced);
    el.hidden = false;
    el.classList.toggle("ok", synced);
    if (synced && this.store.lecturer !== null) {
      el.textContent = this.store.isLecturer ? "讲解式 · 你控制时间轴" : "讲解式 · 时间轴由讲解师控制";
      return;
    }
    el.textContent = synced
      ? by
        ? `房间同步 · ${by}${this.playing ? " 播放" : " 暂停"}`
        : "房间同步"
      : this.loadedFileId ? "等待房间重连…" : this.uploadError ? `仅本机（${this.uploadError}）` : "仅本机";
  }

  // ---------- 加载回放 ----------

  /** 仅在 FA 回放进入后启用 FA 单位注册表与 SVG 标牌；原版回放不调用。 */
  private enterFaReplayMode() {
    setFreedomArrowUnits(true);
    if (this.faIconRestore === null) this.faIconRestore = iconMode;
    setIconMode("fa");
  }

  /** 退出 FA 回放或切换到原版回放时恢复原版数据与玩家原来的图标模式。 */
  private leaveFaReplayMode() {
    setFreedomArrowUnits(false);
    if (this.faIconRestore !== null) {
      setIconMode(this.faIconRestore);
      this.faIconRestore = null;
    }
  }

  async loadFile(file: File) {
    if (this.store.watchingLecture) return;
    const signal = this.beginLoad(null);
    this.host.setLoading(`解析回放 ${file.name}…`);
    try {
      const ab = await file.arrayBuffer();
      signal.throwIfAborted();
      let fileId = "";
      this.uploadError = "";
      if (this.store.room) {
        this.host.setLoading(`上传并同步回放到房间（${(ab.byteLength / 1048576).toFixed(1)} MB）…`);
        try {
          fileId = await this.uploadToRoom(ab, signal);
        } catch (err) {
          signal.throwIfAborted();
          this.uploadError = err instanceof TypeError ? "上传中断" : (err as Error).message;
        }
      }
      signal.throwIfAborted();
      await this.loadArrayBuffer(ab, file.name, fileId, false, signal);
    } catch (err) {
      if (!signal.aborted) alert(`回放加载失败：${(err as Error).message}`);
    } finally {
      if (!signal.aborted) {
        this.pending = null;
        this.host.setLoading(null);
      }
    }
  }

  private async loadArrayBuffer(ab: ArrayBuffer, fileName: string, fileId: string, fromRemote: boolean, signal: AbortSignal) {
    const { zip, header } = await peekReplayZip(ab);
    signal.throwIfAborted();
    if (header.isFreedomArrow) {
      this.host.setLoading("加载 Freedom Arrow 数据…");
      await Promise.all([prepareFreedomArrowUnits(), prepareFaIcons()]);
      signal.throwIfAborted();
    }
    const matched = matchReplayMap(header, this.host.maps());
    await this.host.ensureMap(matched?.slug, signal);
    signal.throwIfAborted();
    const hf = this.view.hf;
    if (!hf) throw new Error("尚未加载地图");
    this.host.setLoading(`解码战局时间轴（${Math.round(header.durationMs / 60000)} 分钟）…`);
    const parsed = await parseReplayStream(zip, header, hf.H, this.overlay.caps);
    signal.throwIfAborted();
    if (hf !== this.view.hf) throw new Error("地图已切换，请重新加载回放");
    this.enterReplay(parsed, fileId, fileName, fromRemote);
  }

  private enterReplay(parsed: ParsedReplay, fileId: string, fileName: string, fromRemote: boolean) {
    this.exit(true, true);
    if (parsed.header.isFreedomArrow) this.enterFaReplayMode();
    this.replay = parsed;
    this.initColors(parsed);
    this.loadedFileId = fileId;
    this.loadedFileName = fileName;
    this.filterPlayerId = null;
    this.selectedNetId = null;
    this.followSelected = false;
    this.catFilter = "all";
    this.killCatRole = "any";
    this.teamView = "all";
    this.showTeamFog = true;
    this.hideUnspotted = true;
    this.spottedUnits.clear();
    this.spottedSupplies.clear();
    this.lastFogSync = 0;
    this.activeTab = "overview";
    this.kdScope = "live";
    this.killHighOnly = false;
    this.killFollowPlayer = true;
    this.lastKdSync = 0;
    this.lastSelSync = 0;
    this.lastRubbleCount = -1;
    this.drawerOpen = true;
    $<HTMLInputElement>("rpFowMesh").checked = true;
    $<HTMLInputElement>("rpFowHide").checked = true;
    $("rpFowNote").textContent = parsed.fa ? "FA " + parsed.fa.detection.version + " · 视野推算 · 争夺状态按单位位置估计" : "";
    this.fog.build();

    // 预解析 0x00 0x54 建筑摧毁事件对应的真实 3D 建筑索引（去重避免同次轰炸重复命中同一栋楼）
    const usedBld = new Set<number>();
    this.resolvedBuildings = [];
    for (const ev of parsed.buildingDestroys) {
      const hit =
        this.scenery.findBuilding(ev.x, ev.y, 180, { includeNonEnterable: false, includeDestroyed: true, exclude: usedBld }) ??
        this.scenery.findBuilding(ev.x, ev.y, 180, { includeNonEnterable: true, includeDestroyed: true, exclude: usedBld });
      if (hit) {
        usedBld.add(hit.idx);
        this.resolvedBuildings.push({ t: ev.t, idx: hit.idx });
      }
    }

    // FA 剧本的准备时间不固定，中途录制从片段起点开始。
    const start = parsed.battleStartMs ?? 0;
    this.tMs = parsed.fa ? (start < parsed.header.durationMs ? start : 0) : Math.min(65000, parsed.header.durationMs);
    this.playing = !fromRemote;
    this.group.visible = true;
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
    this.host.onModeChange(true);
    this.seek(this.tMs, true, true);
    if (!fromRemote && fileId) this.publishRoomState(true);
    else this.updateSyncTag();
    if (this.playing) this.startLoop();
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
    const points = this.replay.faZones?.map(z =>
      z.mapIndex === undefined ? "#" + z.id : this.overlay.caps[z.mapIndex]?.label[0] ?? "#" + z.id,
    ) ?? this.overlay.caps.map(c => c.label[0]);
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
          this.store.watchingLecture ? "进度由讲解师控制" : "点击跳到这段开头",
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
    if (this.replay.fa) {
      const { battleStartMs, conquest, fa } = this.replay;
      if (battleStartMs && battleStartMs < dur) marks.push({ t: battleStartMs, label: "开局" });
      if (conquest && battleStartMs !== undefined) {
        const rules = fa.conquest;
        const scoring = battleStartMs + rules.openingDelaySeconds * 1000;
        const destruction = battleStartMs + (conquest.durationSeconds - rules.destructionWindowSeconds) * 1000;
        if (scoring > battleStartMs && scoring < dur) marks.push({ t: scoring, label: "征服" });
        if (rules.destructionRate > 0 && rules.destructionWindowSeconds > 0 && destruction > scoring && destruction < dur) {
          marks.push({ t: destruction, label: "摧毁" });
        }
      }
    } else if (dur > 120000) marks.push({ t: 60000, label: "P1" });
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

  exit(silent = false, fromRemote = false) {
    if (!fromRemote && this.store.watchingLecture) return;
    if (!silent) this.cancelLoad();
    this.leaveFaReplayMode();
    const hadSynced = Boolean(this.loadedFileId);
    this.stopLoop();
    if (this.scrubRaf) {
      cancelAnimationFrame(this.scrubRaf);
      this.scrubRaf = 0;
    }
    this.scrubbing = false;
    this.pendingScrubMs = null;
    this.replay = null;
    this.overlay.setOwnTeam(0);
    document.documentElement.style.removeProperty("--team-0");
    document.documentElement.style.removeProperty("--team-1");
    this.frame = null;
    this.resolvedBuildings = [];
    this.lastRubbleCount = -1;
    this.selectedNetId = null;
    this.followSelected = false;
    this.filterPlayerId = null;
    this.teamView = "all";
    $("rpFowNote").textContent = "";
    this.lastFaVisionMs = -1;
    this.spottedUnits.clear();
    this.spottedSupplies.clear();
    this.fog.hide();
    $("rpFowBar").hidden = true;
    this.loadedFileId = "";
    this.loadedFileName = "";
    this.playing = false;
    this.lastSmokeSig = "";
    this.group.visible = false;
    this.unitMesh.count = 0;
    this.smokeCloudMesh.count = 0;
    this.smokeRingMesh.count = 0;
    this.supplyRingMesh.count = 0;
    this.supplyFillMesh.count = 0;
    this.supplyPileMesh.count = 0;
    this.supplyBeaconMesh.count = 0;
    this.killMesh.count = 0;
    this.killFireMesh.count = 0;
    this.killPlumeMesh.count = 0;
    this.lineGeo.setDrawRange(0, 0);
    for (const item of this.labelPool.values()) item.el.remove();
    this.labelPool.clear();
    for (const item of this.roofPool.values()) item.el.remove();
    this.roofPool.clear();
    this.pinnedRoofs.clear();
    this.hoveredRoof = null;
    if (this.roofCloseTimer !== undefined) {
      clearTimeout(this.roofCloseTimer);
      this.roofCloseTimer = undefined;
    }
    for (const el of this.supplyPool.values()) el.remove();
    this.supplyPool.clear();
    this.labelRoot.hidden = true;
    $("replayDock").hidden = true;
    $("rpActivity").replaceChildren();
    $("rpActivityHint").hidden = true;
    $("replayDrawer").hidden = true;
    $("replayCard").hidden = true;
    $("rpLifeBar").hidden = true;
    document.body.classList.remove("replay-mode");
    this.overlay.setCapOwners(null);
    this.overlay.clearSelection();
    this.overlay.setMeasure(null);
    if (!silent) {
      if (!fromRemote && hadSynced) this.publishRoomState(true, true);
      this.host.onRubbleChanged();
      this.host.onSmokesChanged();
      this.host.onModeChange(false);
    }
    this.view.requestRender();
  }

  togglePlay(fromRemote = false) {
    if (!fromRemote && this.store.watchingLecture) return;
    if (!this.replay) return;
    this.playing = !this.playing;
    if (this.playing && this.tMs >= this.replay.header.durationMs - 100) this.tMs = 0;
    this.syncPlayBtn();
    if (!fromRemote) this.publishRoomState(true);
    if (this.playing) this.startLoop();
    else {
      this.stopLoop();
      this.syncSelectionOverlay();
    }
  }

  setSpeed(v: number, fromRemote = false) {
    if (!fromRemote && this.store.watchingLecture) return;
    this.lastPerf = performance.now();
    this.speed = v;
    this.syncSpeedBtns();
    if (!fromRemote) this.publishRoomState(true);
  }

  seek(tMs: number, updateOverlay = false, fromRemote = false, forcePub = false, skipScrubInput = false) {
    if (!fromRemote && this.store.watchingLecture) return;
    if (!this.replay) return;
    this.lastPerf = performance.now();
    this.fog.invalidate();
    this.lastFaVisionMs = -1;
    this.tMs = Math.max(0, Math.min(this.replay.header.durationMs, tMs));
    this.frame = sampleReplayFrame(this.replay, this.tMs);
    this.sync3D(true);
    this.syncTimelineUI(true, true, skipScrubInput);
    if (updateOverlay || !this.playing) {
      this.syncSelectionOverlay(false);
      this.updateSelectedCardLive();
    }
    if (!fromRemote) this.publishRoomState(forcePub);
    this.view.requestRender();
  }

  /** 拖动进度条期间的轻量逐帧采样：不重设 slider.value、不阻塞全队战争迷雾与出勤表重建，消除滑块抖动 */
  private scheduleScrub(targetMs: number) {
    if (this.store.watchingLecture) return;
    if (!this.replay) return;
    this.pendingScrubMs = Math.max(0, Math.min(this.replay.header.durationMs, targetMs));
    $("rpTime").textContent = fmtTime(this.pendingScrubMs);
    if (this.scrubRaf) return;
    this.scrubRaf = requestAnimationFrame(() => {
      this.scrubRaf = 0;
      if (!this.replay || this.pendingScrubMs === null) return;
      const ms = this.pendingScrubMs;
      this.pendingScrubMs = null;
      this.tMs = ms;
      this.frame = sampleReplayFrame(this.replay, this.tMs);
      this.sync3D(false);
      this.syncTimelineUI(true, false, true);
      if (this.selectedNetId !== null) {
        const now = performance.now();
        if (now - this.lastSelSync > 100) {
          this.lastSelSync = now;
          this.syncSelectionOverlay(true);
          this.updateSelectedCardLive();
        }
      }
      this.view.requestRender();
    });
  }

  private commitScrub(targetMs: number) {
    if (this.store.watchingLecture) return;
    if (this.scrubRaf) {
      cancelAnimationFrame(this.scrubRaf);
      this.scrubRaf = 0;
    }
    this.pendingScrubMs = null;
    this.scrubbing = false;
    this.lastPerf = performance.now();
    this.seek(targetMs, true, false, true, true);
  }

  /** 清除回放中选中的单位（Esc 回调） */
  clearInspect(): boolean {
    if (this.selectedNetId !== null) {
      this.selectUnit(null);
      return true;
    }
    return false;
  }

  private startLoop() {
    if (this.rafId) return;
    this.lastPerf = performance.now();
    const tick = (now: number) => {
      if (!this.playing || !this.replay) {
        this.rafId = 0;
        return;
      }
      // 共享播放按实际经过时间推进，低帧率和后台标签恢复时不能丢掉整段时间。
      const elapsed = Math.max(0, now - this.lastPerf);
      const dt = this.loadedFileId ? elapsed : Math.min(100, elapsed);
      this.lastPerf = now;
      if (this.scrubbing) {
        // 拖动进度条时暂停推进并禁止回写 slider.value，松手后从新位置无缝续播
        this.rafId = requestAnimationFrame(tick);
        return;
      }
      this.tMs += dt * this.speed;
      if (this.tMs >= this.replay.header.durationMs) {
        this.tMs = this.replay.header.durationMs;
        this.playing = false;
        this.syncPlayBtn();
        this.publishRoomState(true);
      }
      this.frame = sampleReplayFrame(this.replay, this.tMs);
      this.sync3D();
      this.syncTimelineUI(!this.playing || now - this.lastUiSync > 120, !this.playing);
      if (now - this.lastUiSync > 120) this.lastUiSync = now;
      // 播放期间实时追踪选中单位：视角跟随 + 节流刷新射程圈/视野/信息卡
      if (this.selectedNetId !== null) {
        const track = this.replay.unitByNetId.get(this.selectedNetId);
        if (track && this.followSelected) {
          const s = sampleUnitAt(track, this.tMs);
          if (s && !s.inTransport) this.view.centerOn(s.x, s.y, 0.22);
        }
        if (now - this.lastSelSync > 260) {
          this.lastSelSync = now;
          this.syncSelectionOverlay(true);
          this.updateSelectedCardLive();
        }
      }
      this.view.requestRender();
      if (this.playing) this.rafId = requestAnimationFrame(tick);
      else {
        this.rafId = 0;
        this.syncSelectionOverlay(false);
        this.updateSelectedCardLive();
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  // ---------- 3D 渲染与标签更新 ----------

  private sync3D(forceFog = false) {
    const f = this.frame;
    const r = this.replay;
    const hf = this.view.hf;
    if (!f || !r || !hf) return;
    const e = this.view.exag;
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    // 0. 同步占领点实时归属颜色与实时拆楼坍塌状态
    if (r.faZones) {
      const owners = new Array<-1 | 0 | 1>(this.overlay.caps.length).fill(-1);
      r.faZones.forEach(({ mapIndex }, i) => {
        if (mapIndex !== undefined) owners[mapIndex] = f.capOwners[i];
      });
      this.overlay.setCapOwners(owners);
    } else this.overlay.setCapOwners(f.capOwners);
    let bCount = 0;
    for (const b of this.resolvedBuildings) {
      if (b.t > f.tMs) break;
      bCount++;
    }
    let envChanged = false;
    if (bCount !== this.lastRubbleCount) {
      this.lastRubbleCount = bCount;
      this.host.onRubbleChanged();
      envChanged = true;
    }

    // 1. 活跃烟幕同步到 3D（低模立体棉絮烟团 + 地面精确 LOS 虚线边界环）与 HeightField
    const smList = this.showSmokes ? f.smokes : [];
    const sCount = Math.min(MAX_SMOKES, smList.length);
    const is3d = this.view.mode === "3d";
    const brief = document.body.classList.contains("brief");
    for (let i = 0; i < sCount; i++) {
      const sm = smList[i];
      const g = hf.meshHeight(sm.x, sm.y) * e;
      const age = f.tMs - sm.t;
      const rem = sm.endT - f.tMs;
      // 平滑展开（1.5s）与消散（最后 3s），让低模立体烟团缓缓鼓起又缓缓扁塌消散
      const grow = Math.min(1, 0.42 + 0.58 * (age / 1500));
      const fade = Math.min(1, 0.35 + 0.65 * (rem / 3000));
      const life = Math.min(grow, fade);
      const sc = sm.r * life;
      // 完整烟幕高度 26–30 m，与树林齐高或略高于树冠，还原战术烟墙的立体压迫感
      const h = is3d ? Math.max(18, Math.min(34, SMOKE_HEIGHT * 1.42 * life)) : 1.5;
      const rot = ((sm.unitNetId * 1.73 + sm.t * 0.0013 + age * 0.00004) % (Math.PI * 2));
      col.set(
        brief
          ? (sm.source === "arty" ? 0x8ea6be : 0xa0b4c6)
          : (sm.source === "arty" ? 0xe0ecfa : 0xf4f6f8),
      );

      dummy.position.set(sm.x, g + (is3d ? 0.4 : 2.2), sm.y);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(sc * 1.04, h, sc * 1.04);
      dummy.updateMatrix();
      this.smokeCloudMesh.setMatrixAt(i, dummy.matrix);
      this.smokeCloudMesh.setColorAt(i, col);

      dummy.position.set(sm.x, g + 2.4, sm.y);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, 1, sc);
      dummy.updateMatrix();
      this.smokeRingMesh.setMatrixAt(i, dummy.matrix);
      this.smokeRingMesh.setColorAt(i, col);
    }
    this.smokeCloudMesh.count = sCount;
    this.smokeRingMesh.count = sCount;
    this.smokeCloudMesh.instanceMatrix.needsUpdate = true;
    this.smokeRingMesh.instanceMatrix.needsUpdate = true;
    if (this.smokeCloudMesh.instanceColor) this.smokeCloudMesh.instanceColor.needsUpdate = true;
    if (this.smokeRingMesh.instanceColor) this.smokeRingMesh.instanceColor.needsUpdate = true;
    const smSig = smList.map((s) => `${s.unitNetId}:${s.t}`).join(",");
    if (smSig !== this.lastSmokeSig) {
      this.lastSmokeSig = smSig;
      this.host.onSmokesChanged();
      envChanged = true;
    }

    // 1.5 固定阵营视角：在最新烟幕与拆楼同步到 HeightField 后更新全队联合 3D 视野与敌军发现状态
    this.syncTeamVision(forceFog || envChanged);

    // 2. 活跃补给堆（低模军用补给垛按剩余量缩放 + 阵营底环 + 50 m 补给半径圈）
    let supIdx = 0;
    if (this.showSupplies) {
      for (const sp of f.supplies) {
        if (supIdx >= MAX_SUPPLIES) break;
        const s = sp.supply;
        if (this.enemySupplyVis(s.netId, s.team) === "hide") continue;
        if (this.filterPlayerId !== null && s.clientId !== this.filterPlayerId) continue;
        if (!hf.inside(s.x, s.y)) continue;
        const g = hf.meshHeight(s.x, s.y) * e;
        const ratio = s.initialPoints > 0 ? Math.max(0.15, Math.min(1, sp.points / s.initialPoints)) : 1;
        const pileScaleXZ = 1.05 + 0.35 * ratio;
        const pileScaleY = 0.65 + 0.7 * ratio;
        const yaw = ((s.netId * 1.91) % (Math.PI * 2));
        col.set(this.colors.player(s.clientId, s.team));

        dummy.position.set(s.x, g + 1.6, s.y);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        this.supplyRingMesh.setMatrixAt(supIdx, dummy.matrix);
        this.supplyRingMesh.setColorAt(supIdx, col);
        this.supplyFillMesh.setMatrixAt(supIdx, dummy.matrix);
        this.supplyFillMesh.setColorAt(supIdx, col);

        dummy.position.set(s.x, g + 0.15, s.y);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(pileScaleXZ, pileScaleY, pileScaleXZ);
        dummy.updateMatrix();
        this.supplyPileMesh.setMatrixAt(supIdx, dummy.matrix);

        dummy.position.set(s.x, g + 0.6, s.y);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(pileScaleXZ, 1, pileScaleXZ);
        dummy.updateMatrix();
        this.supplyBeaconMesh.setMatrixAt(supIdx, dummy.matrix);
        this.supplyBeaconMesh.setColorAt(supIdx, col);
        supIdx++;
      }
    }
    this.supplyRingMesh.count = supIdx;
    this.supplyFillMesh.count = supIdx;
    this.supplyPileMesh.count = supIdx;
    this.supplyBeaconMesh.count = supIdx;
    this.supplyRingMesh.instanceMatrix.needsUpdate = true;
    this.supplyFillMesh.instanceMatrix.needsUpdate = true;
    this.supplyPileMesh.instanceMatrix.needsUpdate = true;
    this.supplyBeaconMesh.instanceMatrix.needsUpdate = true;
    if (this.supplyRingMesh.instanceColor) this.supplyRingMesh.instanceColor.needsUpdate = true;
    if (this.supplyFillMesh.instanceColor) this.supplyFillMesh.instanceColor.needsUpdate = true;
    if (this.supplyBeaconMesh.instanceColor) this.supplyBeaconMesh.instanceColor.needsUpdate = true;

    // 3. 单位地面光圈（按玩家分色）+ 空中单位垂线
    let uIdx = 0;
    let lIdx = 0;
    const pushLine = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      r1: number, g1: number, b1: number,
      r2: number, g2: number, b2: number,
    ) => {
      if (lIdx >= MAX_LINES) return;
      const o = lIdx * 6;
      this.linePos[o] = ax; this.linePos[o + 1] = ay; this.linePos[o + 2] = az;
      this.linePos[o + 3] = bx; this.linePos[o + 4] = by; this.linePos[o + 5] = bz;
      this.lineCol[o] = r1; this.lineCol[o + 1] = g1; this.lineCol[o + 2] = b1;
      this.lineCol[o + 3] = r2; this.lineCol[o + 4] = g2; this.lineCol[o + 5] = b2;
      lIdx++;
    };

    for (const u of f.units) {
      if (u.inTransport) continue;
      if (!this.matchesCat(u.track)) continue;
      if (this.enemyVis(u.track.netId, u.track.team) === "hide") continue;
      if (this.filterPlayerId !== null && u.track.clientId !== this.filterPlayerId) continue;
      if (!hf.inside(u.x, u.y)) continue;
      const pHex = this.colors.player(u.track.clientId, u.track.team);
      const g = hf.meshHeight(u.x, u.y) * e;
      const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
      if (uIdx < MAX_UNITS) {
        dummy.position.set(u.x, g + 2.2, u.y);
        dummy.rotation.set(0, 0, 0);
        const sc = u.track.netId === this.selectedNetId ? 1.55 : u.firing ? 1.25 : 1.0;
        dummy.scale.set(sc, 1, sc);
        dummy.updateMatrix();
        this.unitMesh.setMatrixAt(uIdx, dummy.matrix);
        col.set(u.track.netId === this.selectedNetId ? "#eab308" : u.firing ? "#fde047" : pHex);
        this.unitMesh.setColorAt(uIdx, col);
        uIdx++;
      }
      if (alt > 12 || (alt > 2.2 && trackUnitDef(u.track)?.type === "Helicopter")) {
        const c = col.set(pHex);
        pushLine(u.x, g + 1, u.y, u.x, g + alt, u.y, c.r * 0.4, c.g * 0.4, c.b * 0.4, c.r, c.g, c.b);
      }
    }
    this.unitMesh.count = uIdx;
    this.unitMesh.instanceMatrix.needsUpdate = true;
    if (this.unitMesh.instanceColor) this.unitMesh.instanceColor.needsUpdate = true;

    // 4. 火力弹道（按射手玩家色过渡到弹头亮黄）与导弹尾迹
    if (this.showTracers) {
      for (const sh of f.shots) {
        if (!hf.inside(sh.ax, sh.ay) || !hf.inside(sh.bx, sh.by)) continue;
        if (this.enemyVis(sh.shot.shooterNetId, sh.team) === "hide") continue;
        const shooter = r.unitByNetId.get(sh.shot.shooterNetId);
        const fade = Math.max(0.2, 1 - sh.ageMs / 1400);
        const ga = hf.meshHeight(sh.ax, sh.ay) * e + Math.max(3, sh.ae - hf.ground(sh.ax, sh.ay));
        const gb = hf.meshHeight(sh.bx, sh.by) * e + Math.max(3, sh.be - hf.ground(sh.bx, sh.by));
        const c = col.set(shooter ? this.colors.player(shooter.clientId, sh.team) : teamColor(sh.team, this.colors.own));
        pushLine(sh.ax, ga, sh.ay, sh.bx, gb, sh.by, c.r * fade, c.g * fade, c.b * fade, 1.0 * fade, 0.88 * fade, 0.35 * fade);
      }
      for (const m of f.missiles) {
        if (!hf.inside(m.x, m.y)) continue;
        const gy0 = hf.meshHeight(m.px, m.py) * e + Math.max(4, m.pe - hf.ground(m.px, m.py));
        const gy1 = hf.meshHeight(m.x, m.y) * e + Math.max(4, m.elev - hf.ground(m.x, m.y));
        const c = col.set(this.colors.player(m.track.clientId, m.track.team));
        pushLine(m.px, gy0, m.py, m.x, gy1, m.y, c.r, c.g, c.b, 1.0, 1.0, 1.0);
      }
    }
    (this.lineGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.lineGeo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    this.lineGeo.setDrawRange(0, lIdx * 2);

    // 5. 阵亡爆燃（扩散金环 + 低模棱面火簇 + 升腾低模黑烟豆）
    let kIdx = 0;
    let kfIdx = 0;
    for (const k of f.recentKills) {
      if (kIdx >= MAX_KILLS || !hf.inside(k.x, k.y)) continue;
      const age = Math.max(0, Math.min(1, (f.tMs - k.t) / 5000));
      const gy = hf.meshHeight(k.x, k.y) * e;
      const rad = 12 + age * 36;
      dummy.position.set(k.x, gy + 2.8, k.y);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(rad, 1, rad);
      dummy.updateMatrix();
      this.killMesh.setMatrixAt(kIdx, dummy.matrix);
      kIdx++;

      // 前 3.2 秒低模尖焰爆燃脉动，随后渐隐；整段 5 秒伴有低模黑烟豆缓缓抬升
      const flameEnv = age < 0.14 ? age / 0.14 : Math.max(0, 1 - (age - 0.14) / 0.56);
      const flicker = 0.88 + 0.18 * Math.sin(f.tMs * 0.025 + k.victimNetId);
      const fXZ = Math.max(0.01, (6 + 9 * flameEnv) * flicker);
      const fY = is3d ? Math.max(0.01, (9 + 14 * flameEnv) * flicker) : 1.2;
      const yaw = (k.victimNetId * 2.13 + age * 1.4) % (Math.PI * 2);
      if (flameEnv > 0.02) {
        dummy.position.set(k.x, gy + 0.5, k.y);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(fXZ, fY, fXZ);
        dummy.updateMatrix();
        this.killFireMesh.setMatrixAt(kfIdx, dummy.matrix);
        kfIdx++;
      }

      const plumeGrow = Math.min(1, 0.35 + age * 1.15);
      const plumeFade = age > 0.72 ? Math.max(0.05, 1 - (age - 0.72) / 0.28) : 1;
      const pXZ = (8 + 10 * plumeGrow) * plumeFade;
      const pY = is3d ? (12 + 24 * age) * plumeFade : 1.5;
      dummy.position.set(k.x, gy + 1.5 + (is3d ? age * 8 : 0), k.y);
      dummy.rotation.set(0, -yaw * 0.5, 0);
      dummy.scale.set(pXZ, pY, pXZ);
      dummy.updateMatrix();
      this.killPlumeMesh.setMatrixAt(kIdx - 1, dummy.matrix);
    }
    this.killMesh.count = kIdx;
    this.killFireMesh.count = kfIdx;
    this.killPlumeMesh.count = kIdx;
    this.killMesh.instanceMatrix.needsUpdate = true;
    this.killFireMesh.instanceMatrix.needsUpdate = true;
    this.killPlumeMesh.instanceMatrix.needsUpdate = true;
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
      el.style.setProperty("--c", pHex);
      el.innerHTML = buildPlateInnerHtml(def ? unitIcon(def, colKey, 18, pHex) : "?", esc(name));
      const baseTitle = `${name}${pl?.name ? ` · ${pl.name}` : ""}`;
      el.title = baseTitle;
      this.labelRoot.appendChild(el);
      entry = {
        el,
        cache: {
          hpBucket: 100,
          stressTier: 0,
          crit: 0,
          flankBits: 0,
          critsEl: el.querySelector<HTMLElement>(".mc-crits"),
          flankLEl: el.querySelector<HTMLElement>(".mc-flank-l"),
          flankREl: el.querySelector<HTMLElement>(".mc-flank-r"),
        },
        nameLen: name.length,
        baseTitle,
        statusSig: "",
      };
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
    entry: { el: HTMLElement; cache: PlateStatusCache; baseTitle: string; statusSig: string },
    u: SampledUnit,
    def: UnitDef | undefined,
  ) {
    const allowCrits = def?.type !== "Infantry";
    const inForest = this.isUnitInForest(u, def);
    const flareTier = def && (def.type === "Helicopter" || def.type === "Plane") ? u.flareTier : 0;
    applyPlateStatus(entry.el, u.hpPct, u.stressPct, u.crit, entry.cache, allowCrits, {
      inForest,
      forestCover: this.replay?.fa?.detection.forestCover,
      radarActive: !!this.replay?.fa && !!activeRadar(this.replay.fa, u.track.fa, this.tMs),
      sprintActive: u.track.fa && lastAt(u.track.fa.sprint, this.tMs)?.active,
      holdFire: u.track.fa && lastAt(u.track.fa.holdFire, this.tMs)?.active,
      ifvSupplyTier: u.ifvSupplyTier,
      flareTier,
      ammoTier: u.ammoTier,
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
    const r = this.replay;
    const hf = this.view.hf;
    const w = this.view.canvas.clientWidth;
    const h = this.view.canvas.clientHeight;
    const mpp = this.view.metersPerPixel();
    const compact = mpp > 4.2;
    const brief = document.body.classList.contains("brief");
    // 深色模式下，近景保留不重叠的文字，兵牌始终保留。使用投影坐标，避免逐帧读取 DOM 尺寸。
    const nameBoxes: { x: number; y: number; half: number }[] = [];
    const visibleUnits = new Set<number>();
    const visibleRoofs = new Set<string>();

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
    const standalone: { u: SampledUnit; def: UnitDef | undefined; visState: "show" | "ghost" }[] = [];

    for (const u of this.frame.units) {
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
          continue;
        }
      }
      standalone.push({ u, def, visState });
    }

    // 单队驻楼并入常规单个标牌渲染；≥2 队按楼顶归组（2 队紧凑并排，≥3 队默认叠牌）
    const multiTeamBuildings = new Set<number>();
    const multiCountByBld = new Map<number, number>();
    for (const bucket of roofBuckets.values()) {
      if (bucket.items.length >= 2) {
        const prev = multiCountByBld.get(bucket.b.idx) ?? 0;
        multiCountByBld.set(bucket.b.idx, prev + 1);
        if (prev >= 1) multiTeamBuildings.add(bucket.b.idx);
      } else {
        const only = bucket.items[0];
        standalone.push(only);
      }
    }

    const placeStandalone = (u: SampledUnit, def: UnitDef | undefined, visState: "show" | "ghost") => {
      const nid = u.track.netId;
      const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
      const raised = alt > 6 || (alt > 0 && def?.type === "Helicopter");
      const p = this.view.project(u.x, u.y, raised ? alt / this.view.exag + 6 : 6);
      if (!(p.visible && p.x > -40 && p.y > -40 && p.x < w + 40 && p.y < h + 40)) return;

      visibleUnits.add(nid);
      const entry = this.ensureUnitPlate(u, def);
      this.updateUnitPlateStatus(entry, u, def);
      const { el } = entry;
      const dimmed = this.filterPlayerId !== null && u.track.clientId !== this.filterPlayerId;
      const sel = nid === this.selectedNetId;
      el.style.display = "";
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
      el.classList.remove("roof-member", "roof-lead", "roof-stacked");
      delete el.dataset.roofKey;
      el.style.removeProperty("--stack-idx");
      el.classList.toggle("sel", sel);
      el.classList.toggle("fire", u.firing);
      el.classList.toggle("dim", dimmed);
      el.classList.toggle("unspotted", visState === "ghost");
      let hideName = !this.showUnitNames || (compact && (brief || !u.firing));
      if (brief && !hideName) {
        const half = Math.max(24, entry.nameLen * 3.2 + 6);
        hideName = !sel && nameBoxes.some(b => Math.abs(p.y - b.y) < 19 && Math.abs(p.x - b.x) < half + b.half);
        if (!hideName) nameBoxes.push({ x: p.x, y: p.y, half });
      }
      el.classList.toggle("compact", !sel && hideName);
    };

    for (const item of standalone) {
      placeStandalone(item.u, item.def, item.visState);
    }

    for (const bucket of roofBuckets.values()) {
      const { key, b, team, items } = bucket;
      if (items.length < 2) continue;
      const roofH = b.standH > 0 ? b.standH : Math.max(4, b.destroyed ? b.ruinH : b.intactH);
      const p = this.view.project(b.x, b.y, roofH / this.view.exag + 6);
      if (!(p.visible && p.x > -90 && p.y > -90 && p.x < w + 90 && p.y < h + 90)) continue;

      // 若同一栋楼里红蓝双方同时各驻 ≥2 队，将后一方屋顶标牌整体上抬，互不遮挡
      const teamLift = multiTeamBuildings.has(b.idx) && team === 1 ? 48 : 0;
      const rx = p.x;
      const ry = p.y - teamLift;

      // 选出顶层主队：优先选中队，其次受压/战损最重队（同分按 netId 稳定排序）
      let leadIdx = 0;
      let bestScore = -1;
      let anySel = false;
      let allDim = true;
      let allGhost = true;
      let totalAlive = 0;
      let totalMax = 0;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const isSel = it.u.track.netId === this.selectedNetId;
        if (isSel) anySel = true;
        if (this.filterPlayerId === null || it.u.track.clientId === this.filterPlayerId) allDim = false;
        if (it.visState !== "ghost") allGhost = false;
        const men = squadAliveMen(it.def, it.u.hp, it.u.track.maxHp);
        if (men) { totalAlive += men[0]; totalMax += men[1]; }
        const sc = isSel ? 1e9 : it.u.stressPct * 2 + (100 - it.u.hpPct);
        if (sc > bestScore || (sc === bestScore && it.u.track.netId < items[leadIdx].u.track.netId)) {
          bestScore = sc;
          leadIdx = i;
        }
      }

      const isStack = items.length >= 3;
      const expanded = !isStack || this.pinnedRoofs.has(key) || this.hoveredRoof === key;
      const hiddenAlert = isStack && !expanded && items.some((it, idx) =>
        idx !== leadIdx && (it.u.hpPct < 99.5 || it.u.stressPct >= 50),
      );

      // 计算展开排布（仅当 2 队或 ≥3 队展开态）
      const entries = items.map((it) => {
        const entry = this.ensureUnitPlate(it.u, it.def);
        this.updateUnitPlateStatus(entry, it.u, it.def);
        return entry;
      });

      let roofSpan = 82;
      if (!isStack || expanded) {
        const widths = items.map((it, idx) => {
          const isSel = it.u.track.netId === this.selectedNetId;
          const hideName = !this.showUnitNames || (compact && !isStack && (brief || !it.u.firing));
          return !isSel && hideName ? 54 : Math.max(54, Math.min(88, entries[idx].nameLen * 6.2 + 10));
        });
        const layout = layoutRoofSquads(widths, leadIdx, 6, 48);
        roofSpan = layout.span;
        for (const slot of layout.slots) {
          const it = items[slot.idx];
          const entry = entries[slot.idx];
          const nid = it.u.track.netId;
          const isSel = nid === this.selectedNetId;
          const dimmed = this.filterPlayerId !== null && it.u.track.clientId !== this.filterPlayerId;
          visibleUnits.add(nid);
          const { el } = entry;
          el.style.display = "";
          el.style.transform = `translate(${(rx + slot.x).toFixed(1)}px, ${(ry - 26 - slot.rise).toFixed(1)}px)`;
          el.classList.add("roof-member");
          el.classList.toggle("roof-lead", slot.idx === leadIdx);
          el.classList.remove("roof-stacked");
          el.style.removeProperty("--stack-idx");
          if (isStack) el.dataset.roofKey = key;
          else delete el.dataset.roofKey;
          el.classList.toggle("sel", isSel);
          el.classList.toggle("fire", it.u.firing);
          el.classList.toggle("dim", dimmed);
          el.classList.toggle("unspotted", it.visState === "ghost");
          const hideName = !this.showUnitNames || (compact && !isStack && (brief || !it.u.firing));
          el.classList.toggle("compact", !isSel && hideName);
        }
      } else {
        // ≥3 队折叠叠牌：主队居中，后排最多 2 张轻叠虚影（其余隐藏至展开）
        const leadItem = items[leadIdx];
        const leadEntry = entries[leadIdx];
        const leadNid = leadItem.u.track.netId;
        const leadSel = leadNid === this.selectedNetId;
        visibleUnits.add(leadNid);
        leadEntry.el.style.display = "";
        leadEntry.el.style.transform = `translate(${rx.toFixed(1)}px, ${(ry - 26).toFixed(1)}px)`;
        leadEntry.el.classList.add("roof-member", "roof-lead");
        leadEntry.el.classList.remove("roof-stacked");
        leadEntry.el.dataset.roofKey = key;
        leadEntry.el.style.removeProperty("--stack-idx");
        leadEntry.el.classList.toggle("sel", leadSel);
        leadEntry.el.classList.toggle("fire", leadItem.u.firing);
        leadEntry.el.classList.toggle("dim", allDim);
        leadEntry.el.classList.toggle("unspotted", leadItem.visState === "ghost");
        leadEntry.el.classList.toggle("compact", !leadSel && (!this.showUnitNames || (compact && brief)));

        let stackSlot = 0;
        for (let i = 0; i < items.length; i++) {
          if (i === leadIdx) continue;
          stackSlot++;
          if (stackSlot > 2) continue;
          const it = items[i];
          const entry = entries[i];
          visibleUnits.add(it.u.track.netId);
          entry.el.style.display = "";
          entry.el.style.transform = `translate(${(rx + stackSlot * 6).toFixed(1)}px, ${(ry - 26 - stackSlot * 3.5).toFixed(1)}px)`;
          entry.el.classList.add("roof-member", "roof-stacked");
          entry.el.classList.remove("roof-lead", "sel", "fire", "compact");
          delete entry.el.dataset.roofKey;
          entry.el.style.setProperty("--stack-idx", String(stackSlot));
          entry.el.classList.toggle("dim", allDim);
          entry.el.classList.toggle("unspotted", it.visState === "ghost");
        }
      }

      // 更新独立底托人数/叠牌微徽（.rroof）
      visibleRoofs.add(key);
      let rEntry = this.roofPool.get(key);
      if (!rEntry) {
        const el = document.createElement("div");
        el.className = "rroof";
        const pill = document.createElement(isStack ? "button" : "span");
        if (isStack) (pill as HTMLButtonElement).type = "button";
        pill.className = "roof-pill";
        el.appendChild(pill);
        this.labelRoot.appendChild(el);
        rEntry = { el, pill, isStack, sig: "" };
        this.roofPool.set(key, rEntry);
      } else if (rEntry.isStack !== isStack) {
        const pill = document.createElement(isStack ? "button" : "span");
        if (isStack) (pill as HTMLButtonElement).type = "button";
        pill.className = "roof-pill";
        rEntry.pill.replaceWith(pill);
        rEntry.pill = pill;
        rEntry.isStack = isStack;
        rEntry.sig = "";
      }
      const leadHex = this.colors.player(items[leadIdx].u.track.clientId, team);
      rEntry.el.style.display = "";
      rEntry.el.style.setProperty("--c", leadHex);
      rEntry.el.style.setProperty("--roof-span", `${Math.round(roofSpan)}px`);
      rEntry.el.style.transform = `translate(${rx.toFixed(1)}px, ${ry.toFixed(1)}px)`;
      if (isStack) rEntry.el.dataset.roofKey = key;
      else delete rEntry.el.dataset.roofKey;
      rEntry.el.classList.toggle("sel", anySel);
      rEntry.el.classList.toggle("expanded", isStack && expanded);
      rEntry.el.classList.toggle("dim", allDim);
      rEntry.el.classList.toggle("unspotted", allGhost);
      rEntry.pill.classList.toggle("has-alert", hiddenAlert);
      const pillSig = `${isStack ? 1 : 0}|${items.length}|${totalAlive}|${totalMax}`;
      if (pillSig !== rEntry.sig) {
        rEntry.sig = pillSig;
        if (isStack) {
          rEntry.pill.innerHTML = totalMax > 0
            ? `<b>×${items.length}</b><i></i><span>${MAN_ICON_SVG}${totalAlive}</span>`
            : `<b>×${items.length}</b>`;
          rEntry.pill.title = totalMax > 0
            ? `同楼 ${items.length} 队 · 总兵力 ${totalAlive}/${totalMax} 人 · 悬停展开，点击固定/收起`
            : `同楼 ${items.length} 队 · 悬停展开，点击固定/收起`;
        } else {
          rEntry.pill.innerHTML = totalMax > 0
            ? `<span>${MAN_ICON_SVG}${totalAlive}</span>`
            : `<b>×${items.length}</b>`;
          rEntry.pill.title = totalMax > 0
            ? `同楼 ${items.length} 队 · 总兵力 ${totalAlive}/${totalMax} 人`
            : `同楼 ${items.length} 队`;
        }
      }
    }

    for (const [nid, entry] of this.labelPool) {
      if (!visibleUnits.has(nid)) entry.el.style.display = "none";
    }
    for (const [key, rEntry] of this.roofPool) {
      if (!visibleRoofs.has(key)) {
        rEntry.el.style.display = "none";
        if (this.hoveredRoof === key) this.hoveredRoof = null;
      }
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
          el.style.setProperty("--c", pHex);
          el.innerHTML = `${SUPPLY_ICON_SVG}<span class="sv"></span>`;
          this.labelRoot.appendChild(el);
          this.supplyPool.set(s.netId, el);
        }
        const dimmed = this.filterPlayerId !== null && s.clientId !== this.filterPlayerId;
        el.style.display = "";
        el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
        el.classList.toggle("dim", dimmed);
        el.classList.toggle("unspotted", supVis === "ghost");
        const txt = fmtPts(sp.points);
        const sv = el.querySelector(".sv");
        if (sv && sv.textContent !== txt) sv.textContent = txt;
        el.title = `补给点 · ${pl?.name ?? ""} · 剩余 ${Math.round(sp.points)} / ${Math.round(s.initialPoints)}`;
      }
    }
    for (const [nid, el] of this.supplyPool) {
      if (!visibleSup.has(nid)) el.style.display = "none";
    }
  }

  // ---------- 单位点选与视野检查 ----------

  selectUnit(netId: number | null) {
    if (this.selectedNetId !== netId) this.followSelected = false;
    this.selectedNetId = netId;
    this.syncLifeBar();
    if (netId === null) {
      $("replayCard").hidden = true;
      this.overlay.clearSelection();
    } else {
      this.syncSelectionOverlay(false);
      this.renderUnitCard();
    }
    this.sync3D();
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
    const sample = track && sampleUnitAt(track, this.tMs);
    if (!track || !def || !sample || sample.inTransport || this.enemyVis(track.netId, track.team) === "hide") {
      this.overlay.clearSelection();
      return;
    }
    const st = sampleUnitStatus(track, this.tMs);
    const su: SampledUnit = { track, ...sample, firing: false, ...st };
    const { eye, inBuilding, footprints } = this.resolveUnitEye(su);
    const pHex = this.colors.player(track.clientId, track.team);
    this.overlay.showReplayUnit(def, [sample.x, sample.y], eye, inBuilding, pHex, {
      ...this.inspectOpts,
      fa: this.replay.fa,
      radar: this.replay.fa && activeRadar(this.replay.fa, track.fa, this.tMs),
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
    const sample = sampleUnitAt(track, this.tMs);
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
    const st = sampleUnitStatus(track, this.tMs);
    const def = trackUnitDef(track);
    const eyeInfo = this.resolveUnitEye({ track, ...sample, firing: false, ...st });
    const chips: string[] = [];
    if (track.fa) {
      const state = track.fa;
      const aps = lastAt(state.aps, this.tMs)?.count ?? state.equipment.aps;
      const smoke = lastAt(state.smoke, this.tMs)?.count ?? state.equipment.smokeCount;
      const fuel = lastAt(state.fuel, this.tMs);
      const decoy = lastAt(state.decoy, this.tMs);
      const altitude = lastAt(state.altitudeCommand, this.tMs);
      if (aps !== undefined) chips.push(`<span class="rc-live-chip">APS 余量 ${aps}</span>`);
      if (smoke !== undefined) chips.push(`<span class="rc-live-chip">烟幕余量 ${smoke}</span>`);
      if (fuel) chips.push(`<span class="rc-live-chip">燃油 ${Math.round(fuel.seconds)} s</span>`);
      if (decoy?.active && this.tMs - decoy.t < (state.equipment.flareDurationMs ?? Infinity)) {
        chips.push(`<span class="rc-live-chip">释放热诱</span>`);
      }
      if (altitude) chips.push(`<span class="rc-live-chip">${altitude.active ? "低空" : "高空"}指令</span>`);
      if (lastAt(state.afterburner, this.tMs)?.active) chips.push(`<span class="rc-live-chip">加力开启</span>`);
      if (lastAt(state.resupply, this.tMs)?.active) chips.push(`<span class="rc-live-chip">补给开启</span>`);
    }
    const men = squadAliveMen(def, st.hp, track.maxHp);
    if (men) {
      const cls = men[0] < men[1] ? (st.hpPct <= 35 ? " danger" : " warn") : "";
      chips.push(`<span class="rc-live-chip${cls}">兵力 ${track.fa ? "约 " : ""}${men[0]}/${men[1]} 人</span>`);
    } else if (track.maxHp > 0) {
      const cls = st.hpPct <= 30 ? " danger" : st.hpPct < 99.5 ? " warn" : "";
      chips.push(`<span class="rc-live-chip${cls}">生命 ${Math.max(0, Math.round(st.hp))}/${Math.round(track.maxHp)}</span>`);
    }
    if (st.stressPct >= 1) {
      const cls = st.stressPct >= 80 ? " danger" : st.stressPct >= 50 ? " warn" : "";
      chips.push(`<span class="rc-live-chip${cls}">压力 ${Math.round(st.stressPct)}%</span>`);
    }
    if (track.fa?.equipment.radar && this.replay.fa) {
      const active = !!activeRadar(this.replay.fa, track.fa, this.tMs);
      if (box.dataset.radar !== String(active)) return this.renderUnitCard();
      chips.push(`<span class="rc-live-chip">雷达${active ? "开启" : "关闭"}</span>`);
    }
    if (this.isUnitInForest(sample, def)) {
      const suffix = this.replay.fa ? ` ×${this.replay.fa.detection.forestCover}` : "";
      chips.push(`<span class="rc-live-chip ok">林中隐蔽${suffix}</span>`);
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
      return;
    }
    const track = this.replay.unitByNetId.get(this.selectedNetId);
    const baseDef = track && unitDef(track.unitId);
    const def = trackUnitDef(track);
    if (!track || !def || !baseDef) {
      card.hidden = true;
      return;
    }
    const sample = sampleUnitAt(track, this.tMs);
    const pl = this.replay.players.get(track.clientId);
    const pHex = this.colors.player(track.clientId, track.team);
    const teamTag = this.colors.name(track.team);
    const colKey = this.colors.key(track.team);
    const km = (v: number) => (v > 0 ? formatDist(v) : "—");
    const fa = this.replay.fa;
    const radar = fa && activeRadar(fa, track.fa, this.tMs);
    const optics = fa && faOptics(fa, def, radar);
    const cap = fa?.detection.groundOpticsCaps[def.vision[0]];
    const presetOpts = (fa ? FA_VIEWSHED_PRESETS : VIEWSHED_PRESETS)
      .map((p) => `<option value="${p.id}" title="${esc(p.desc)}"${this.inspectOpts.preset === p.id ? " selected" : ""}>${esc(p.label)}</option>`)
      .join("");
    const lifeTxt = track.deathReason === 2
      ? `阵亡 @ ${fmtTime(track.fa?.deathMs ?? track.despawnMs)}`
      : track.deathReason === 1
        ? track.fa?.refundMs !== undefined ? `退还 @ ${fmtTime(track.fa.refundMs)}`
          : track.despawnMs === this.replay.header.durationMs ? "终场已退还" : `离场约 ${fmtTime(track.despawnMs)}`
        : this.replay.header.partialRecording ? "片段结束时在场" : "存活至终局";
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
          const range = fa && faWeaponRange(fa, w, radar);
          const air = range ? Math.max(range.low, range.high) : Math.max(w.r[1], w.r[2]);
          return `<tr><td>${esc(w.n)}<br><span class="sub">${esc(w.a ?? "")}${w.g ? " · 制导" : ""}${w.at ? " · 攻顶" : ""}${w.pen ? ` · 穿深&nbsp;${w.pen}` : ""}</span></td>
            <td class="r">${w.r[0] ? `对地 ${km(w.r[0])}` : ""}${air ? `<br>对空 ${km(air)}` : ""}${range?.heli ? `<br>对直 ${km(range.heli)}` : ""}${w.min ? `<br>最小 ${km(w.min)}` : ""}</td></tr>`;
        }).join("")}</table></div>`
      : "";

    card.hidden = false;
    card.innerHTML = `<div class="uc-head">
        <span class="ms">${unitIcon(def, colKey, 18, pHex)}</span>
        <div class="uc-title">
          <div class="uc-title-top"><h3>${esc(def.name)}</h3><span class="uc-cost-pill">${track.cost || def.cost} 点</span></div>
          <div class="sub"><i class="pdot" style="background:${pHex}"></i>${teamTag} · <span style="color:color-mix(in srgb, ${pHex}, white 48%)">${esc(pl?.name ?? (track.fa?.scenario || track.clientId < 0 ? "场景单位" : "未知玩家"))}</span> · ${lifeTxt}</div>
        </div>
        <button type="button" class="icon uc-close" data-act="close" aria-label="关闭">${UI_ICONS.close}</button>
      </div>
      <div class="uc-stats">
        <div class="uc-stat"><span>隐蔽</span><b>${fa && def.stealth > 0 ? +((1 / def.stealth).toFixed(2)) : def.stealth}</b>${def.type === "Helicopter" || def.type === "Plane" ? "" : `<small>${fa ? `林×${fa.detection.forestCover} / 楼×${fa.detection.buildingCover}` : "林楼×2"}</small>`}</div>
        <div class="uc-stat"><span>视野</span><b>${km(Math.min(def.vision[0], cap ?? Infinity))}</b><small>低 ${km(optics?.low ?? def.vision[1])}${optics ? ` · 直 ${km(optics.heli)}` : ""}</small></div>
        <div class="uc-stat"><span>生命</span><b>${hpVal ?? "—"}</b><small>#${track.netId}</small></div>
      </div>
      ${armHtml}
      <div class="uc-eye" id="rcEyeBox" data-radar="${!!radar}"></div>
      ${modsHtml}
      ${weaponsHtml}
      <div class="uc-foot">
        <div class="opts">
          <label class="chk"><input type="checkbox" data-opt="rings" ${this.inspectOpts.rings ? "checked" : ""}/>射程圈</label>
          <label class="chk"><input type="checkbox" data-opt="viewshed" ${this.inspectOpts.viewshed ? "checked" : ""}/>${fa ? "推算视野" : "真实视野"}</label>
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
      const s = sampleUnitAt(track, this.tMs) ?? { x: track.x[0], y: track.y[0] };
      if (!sample) this.seek(track.spawnMs + 500, true, false, true);
      this.flyToPoint(s.x, s.y, 1200);
    });
    card.querySelector('[data-act="follow"]')?.addEventListener("click", () => {
      this.host.onLocalCamera();
      this.followSelected = !this.followSelected;
      if (this.followSelected) {
        const s = sampleUnitAt(track, this.tMs);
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
    b.title = this.store.watchingLecture ? "播放和暂停由讲解师控制" : this.playing ? "暂停（Space，房间内全员同步）" : "播放（Space，房间内全员同步）";
  }

  private syncSpeedBtns() {
    for (const b of $("rpSpeed").querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("on", Number(b.dataset.s) === this.speed);
    }
  }

  private syncTimelineUI(full: boolean, forceKd = false, skipScrubInput = false) {
    if (!full || !this.frame) return;
    $("rpTime").textContent = fmtTime(this.tMs);
    if (!skipScrubInput && !this.scrubbing) {
      const scrub = $<HTMLInputElement>("rpScrub");
      scrub.value = this.tMs === this.replay?.header.durationMs ? scrub.max : String(Math.round(this.tMs));
    }
    const vp = this.frame.vp;
    const score = $("rpScore");
    const conquest = this.replay?.conquest;
    const recorded = conquest?.finalRecorded && this.tMs >= this.replay!.header.durationMs;
    const label = conquest ? (recorded ? "FA 结算" : "FA 推算") : "VP";
    const unknown = conquest && !recorded && !conquest.canEstimate;
    score.title = conquest
      ? recorded ? "FA 征服积分，取自录像结算" : unknown ? "录像缺少开局时钟或对应剧本权重" : "FA 征服积分推算，争夺状态与摧毁奖励可能有偏差"
      : "大比分（阶段占点结算 Victory Points）与当前阶段占点读条";
    const pt = this.frame.phaseTick;
    const diff = conquest ? 0 : pt.alpha - pt.bravo;
    const ptHtml = diff > 0
      ? `<small class="pt t0" title="当前阶段 Alpha 占点领先值">+${diff}</small>`
      : diff < 0
        ? `<small class="pt t1" title="当前阶段 Bravo 占点领先值">+${-diff}</small>`
        : "";
    score.innerHTML = `<span class="vp-k">${label}</span><span class="t0">${unknown ? "—" : vp.alpha}</span><em>:</em><span class="t1">${unknown ? "—" : vp.bravo}</span>${ptHtml}`;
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
    const scope = isLive ? phaseLabel(queryT, r) : r.header.partialRecording ? "片段结束" : "终场";
    const result = r.conquest && !isLive && r.conquest.finalRecorded ? r.vpScores.at(-1) : undefined;
    $("rpKdMeta").textContent = result ? `FA 结算 ${result.alpha}∶${result.bravo}` : `${scope} · ${fmtTime(queryT)}`;
    $("rpTotals").textContent = `双方合计　出动 ${a.spawned + b.spawned} · 在场 ${a.alive + b.alive} · 击毁 ${a.kills + b.kills}`;
    $("rpKdTrack").classList.toggle("empty", !total);
    $("rpKdBarA").style.width = `${alpha}%`;
    for (const team of [0, 1] as const) {
      const row = kd.byTeam[team];
      const prefix = `rpTeam${team}`;
      $(prefix + "Alive").textContent = String(row.alive);
      $(prefix + "AlivePts").textContent = row.alivePts.toLocaleString("zh-CN");
      $(prefix + "Kills").textContent = String(row.kills);
      $(prefix + "KillPts").textContent = row.killPts.toLocaleString("zh-CN");
      $(prefix + "Losses").textContent = String(row.losses);
      $(prefix + "LossPts").textContent = row.lossPts.toLocaleString("zh-CN");
      $(prefix + "Sorties").textContent = `${row.spawned} / ${row.exited}`;
      $(prefix + "Ratio").textContent = fmtKdRatio(row.killPts, row.lossPts).short;
      $(prefix + "Share").textContent = total ? `${team === 0 ? alpha : 100 - alpha}%` : "—";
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
      capEl.innerHTML = `<span class="ck">占点控制</span><span class="cv"><i class="cd c0"></i>${this.colors.own === 0 ? "我方" : "敌方"} <b>${c0}</b><i class="cd cn"></i>中立 <b>${cn}</b><i class="cd c1"></i>${this.colors.own === 1 ? "我方" : "敌方"} <b>${c1}</b></span>`;
    }

    const body = $("rpBody");
    for (const [pid, st] of kd.byPlayer) {
      const pKd = fmtKdRatio(st.killPts, st.lossPts);
      const pill = body.querySelector<HTMLElement>(`[data-kd-pill="${pid}"]`);
      if (pill) {
        pill.textContent = pKd.text;
        pill.className = `kd-pill ${pKd.cls}`;
      }
      const cnt = body.querySelector<HTMLElement>(`[data-kd-cnt="${pid}"]`);
      if (cnt) cnt.textContent = `出 ${st.spawned} · 杀 ${st.kills} / 损 ${st.losses}`;
      const pts = body.querySelector<HTMLElement>(`[data-kd-pts="${pid}"]`);
      if (pts) pts.textContent = `+${fmtPts(st.killPts)} / -${fmtPts(st.lossPts)}`;
      const alive = body.querySelector<HTMLElement>(`[data-active="${pid}"]`);
      if (alive) alive.textContent = `在场 ${st.alive} · ${st.alivePts} 点`;
      const ec = samplePlayerEcon(r, pid, queryT);
      const ep = body.querySelector<HTMLElement>(`[data-econ-pts="${pid}"]`);
      const ei = body.querySelector<HTMLElement>(`[data-econ-inc="${pid}"]`);
      if (ep) ep.textContent = ec ? `余额 ${Math.round(ec.pts)}` : "余额 —";
      if (ei) ei.textContent = ec ? `${ec.inc >= 0 ? "+" : ""}${ec.inc.toFixed(1)}/s` : "";
    }
  }

  private renderDrawer() {
    const body = $("rpBody");
    if (!this.replay) return;
    for (const b of $("rpTabs").querySelectorAll<HTMLButtonElement>("button")) {
      b.classList.toggle("on", b.dataset.tab === this.activeTab);
    }
    const r = this.replay;
    const fullLabel = r.header.partialRecording ? "整段" : "全场";

    if (this.activeTab === "overview") {
      const alphas = [...r.players.values()].filter((p) => p.team === 0).sort((a, b) => a.slotIdx - b.slotIdx);
      const bravos = [...r.players.values()].filter((p) => p.team === 1).sort((a, b) => a.slotIdx - b.slotIdx);
      const source = replaySourceLabel(r.header);
      const scopeHint = this.kdScope === "live" ? "实时点数 K/D" : fullLabel + "点数 K/D";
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
          <div><b>#${r.header.fightId}</b> · ${esc(r.header.lobbyType || "对局")}${source ? ` · <span title="录制器版本">${esc(source)}</span>` : ""}${r.header.eloLow ? ` · Elo ${r.header.eloLow}–${r.header.eloHigh}` : ""}</div>
          <div class="sub" title="${esc(smTip)}">${r.header.partialRecording ? "片段 · 仅统计已录事件" : "全场"} · 补给${r.supplies.length} · 烟幕${r.smokes.length} · 拆楼${r.stats.buildingDestroys}</div>
          ${r.fa ? `<div class="sub">FA 配置 ${esc(r.fa.detection.version)}${r.header.faMatch?.fa ? ` · 录制版本 ${esc(r.header.faMatch.fa)}` : ""}${r.conquest ? (r.conquest.finalRecorded ? " · 有结算记录" : " · 无终场记录") : ""}</div>` : ""}
        </div>
        <div class="rp-kd-card">
          <div class="rp-kd-head">
            <div class="rp-kd-title">
              <b>全局战况</b>
              <span id="rpKdMeta">—</span>
            </div>
            <div class="rp-kd-seg" role="group" aria-label="统计区间">
              <button type="button" class="${this.kdScope === "live" ? "on" : ""}" data-scope="live">实时</button>
              <button type="button" class="${this.kdScope === "full" ? "on" : ""}" data-scope="full">${fullLabel}</button>
            </div>
          </div>
          <div class="rp-totals" id="rpTotals"></div>
          <table class="rp-vs" aria-label="双方单位数量和点数">
            <thead><tr><th class="t0">${this.colors.name(0)}</th><th>数量 / 点</th><th class="t1">${this.colors.name(1)}</th></tr></thead>
            <tbody>
              ${[
                ["Alive", "AlivePts", "在场", r.fa ? "出动后仍在场的单位，含搭载中的单位。FA 班组人数由 HP 比例估算。" : "出动后仍在场的单位，含搭载中的单位。点数按出动时的价值计算。"],
                ["Kills", "KillPts", "击毁", "可归属本方的对敌击毁，按目标价值计点。"],
                ["Losses", "LossPts", "损失", r.fa ? "按 FA 结算口径计入参赛双方的敌对击毁，含跳伞机组。" : "包含误伤和击毁者不明的损失。"],
              ].map(([key, points, label, tip]) => `<tr title="${tip}">
                <td><b id="rpTeam0${key}"></b> / <span id="rpTeam0${points}"></span></td>
                <th scope="row">${label}</th>
                <td><b id="rpTeam1${key}"></b> / <span id="rpTeam1${points}"></span></td>
              </tr>`).join("")}
              <tr title="出动按次数累计。离场包括已退还和其他未记战损的移除。"><td id="rpTeam0Sorties"></td><th scope="row">出动 / 离场</th><td id="rpTeam1Sorties"></td></tr>
              <tr title="对敌击毁点数除以本方损失点数"><td id="rpTeam0Ratio"></td><th scope="row">点数 K/D</th><td id="rpTeam1Ratio"></td></tr>
              <tr><td class="t0" id="rpTeam0Share"></td><th scope="row">击毁点占比</th><td class="t1" id="rpTeam1Share"></td></tr>
            </tbody>
          </table>
          <div class="rp-kd-track empty" id="rpKdTrack">
            <div class="rp-kd-a" id="rpKdBarA" style="width:50%"></div>
            <div class="rp-kd-b"></div>
            <i class="rp-kd-mid" aria-hidden="true"></i>
          </div>
          ${r.capCount > 0 ? `<div class="rp-cap-strip" id="rpCapStrip"></div>` : ""}
        </div>
        ${this.filterPlayerId !== null ? `<button type="button" class="rp-clear-filter" id="rpClearFilter">已筛选单人视角 · 点击恢复全员</button>` : ""}
        ${(this.teamView === "all" ? this.colors.own : this.teamView) === 1
          ? `${renderTeam(this.colors.name(1), "t1", bravos)}${renderTeam(this.colors.name(0), "t0", alphas)}`
          : `${renderTeam(this.colors.name(0), "t0", alphas)}${renderTeam(this.colors.name(1), "t1", bravos)}`}
      <div class="rp-tip">已排除返航退场（RTB），并同步还原单位武器改型、FA 能力状态、炮击烟幕与实时拆楼。快捷键：Space 播/停 · ←/→ 跳 10s · [/] 变速。</div>`;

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
        const killerName = kd?.name ?? (ku?.fa && FA_CREW[ku.unitId]) ?? (k.killerNetId ? `#${k.killerNetId}` : "未知");
        const victimName = vd?.name ?? (vu?.fa && FA_CREW[vu.unitId]) ?? `#${k.victimNetId}`;
        const kp = ku && r.players.get(ku.clientId);
        const vp = vu && r.players.get(vu.clientId);
        const kc = ku ? this.colors.player(ku.clientId, ku.team) : "#a3a198";
        const vc = vu ? this.colors.player(vu.clientId, vu.team) : "#a3a198";
        const highCls = k.victimCost >= 200 ? " hi" : "";
        const cause = k.killerTeam === null ? "来源不明" : k.unscored && (!kp || !vp) ? "场景单位" : k.killerTeam === k.victimTeam ? "误伤" : "";
        return `<button type="button" class="rp-krow${highCls}" data-kidx="${idx}">
          <span class="kt">${fmtTime(k.t)}</span>
          <span class="km">
            <span class="kline"><b style="color:color-mix(in srgb, ${kc}, white 48%)">${esc(killerName)}</b><em>→</em><b style="color:color-mix(in srgb, ${vc}, white 48%)">${esc(victimName)}</b></span>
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
          if (!k || this.store.watchingLecture) return;
          this.playing = false;
          this.syncPlayBtn();
          this.seek(Math.max(0, k.t - 1200), true, false, true);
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
        const base = unitDef(row.unitId);
        const def = base ? trackUnitDef(r.unitByNetId.get(row.netIds[0])) ?? base : undefined;
        const colKey = this.colors.key(row.team);
        const hex = fPl ? this.colors.player(fPl.id, fPl.team) : teamColor(row.team, this.colors.own);
        const kd = fmtKdRatio(row.killPts, row.lossPts);
        return `<button type="button" class="rp-srow" data-sidx="${idx}">
          <span class="ms">${def ? unitIcon(def, colKey, 16, hex) : "?"}</span>
          <span class="sm">
            <span class="stop">
              <span class="snm" title="${esc(row.name)}">${esc(row.name)}</span>
              <span class="scnt">×${row.count}</span>
            </span>
            <span class="sbot">
              <span>${row.cost}点</span>
              ${row.alive > 0 ? `<span class="salive">${isLive ? "在场" : r.header.partialRecording ? "片段结束" : "终场"}${row.alive}</span>` : ""}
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
            <button type="button" class="${!isLive ? "on" : ""}" data-scope="full">${fullLabel}</button>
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
          const s = sampleUnitAt(tr, this.tMs);
          if (!s) {
            if (this.store.watchingLecture) return;
            this.playing = false;
            this.syncPlayBtn();
            this.seek(tr.spawnMs + 500, true, false, true);
          }
          const pos = sampleUnitAt(tr, this.tMs) ?? { x: tr.x[0], y: tr.y[0] };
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
    const beginScrub = () => {
      if (this.store.watchingLecture) return;
      this.scrubbing = true;
    };
    const endScrubPointer = () => {
      if (!this.scrubbing) return;
      const pending = this.pendingScrubMs;
      this.scrubbing = false;
      this.lastPerf = performance.now();
      if (pending !== null) this.commitScrub(pending);
    };
    scrub.addEventListener("pointerdown", beginScrub);
    scrub.addEventListener("mousedown", beginScrub);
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
      this.lastSmokeSig = "";
      this.sync3D(true);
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
      this.setDrawerOpen(!this.drawerOpen);
    };
    $("rpRetry").onclick = () => {
      if (!this.store.provider?.synced) {
        $("rpSyncError").querySelector("span")!.textContent = "正在重连房间，连接恢复后会自动重试";
        return;
      }
      void this.applyRoomState(true);
    };
    $("rpDismiss").onclick = () => { $("rpSyncError").hidden = true; };
    $("rpExitBtn").onclick = () => this.exit();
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
      this.lastFaVisionMs = -1;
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
      const target = e.target as HTMLElement;
      const roofBtn = target.closest<HTMLButtonElement>("button.roof-pill");
      if (roofBtn) {
        const key = roofBtn.closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey;
        if (key) {
          e.preventDefault();
          e.stopPropagation();
          if (this.pinnedRoofs.has(key)) this.pinnedRoofs.delete(key);
          else this.pinnedRoofs.add(key);
          this.placeLabels();
        }
        return;
      }
      const el = target.closest<HTMLElement>(".rlbl");
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      const nid = Number(el.dataset.nid);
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

    // 驻楼 ≥3 队叠牌悬停展开 / 延迟收起（全事件委托，60fps 零监听器分配）
    this.labelRoot.addEventListener("pointerover", (e) => {
      const key = (e.target as HTMLElement).closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey ?? null;
      if (!key) return;
      if (this.roofCloseTimer !== undefined) {
        clearTimeout(this.roofCloseTimer);
        this.roofCloseTimer = undefined;
      }
      if (this.hoveredRoof !== key) {
        this.hoveredRoof = key;
        this.placeLabels();
      }
    });
    this.labelRoot.addEventListener("pointerout", (e) => {
      if (!this.hoveredRoof) return;
      const key = this.hoveredRoof;
      const nextKey = (e.relatedTarget as HTMLElement | null)?.closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey ?? null;
      if (nextKey === key) return;
      if (this.roofCloseTimer !== undefined) clearTimeout(this.roofCloseTimer);
      this.roofCloseTimer = window.setTimeout(() => {
        this.roofCloseTimer = undefined;
        if (this.hoveredRoof === key) {
          this.hoveredRoof = null;
          this.placeLabels();
        }
      }, 220);
    });
  }
}
