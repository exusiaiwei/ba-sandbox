import { orderIconSvg } from "./game-icons";
import { setupReleaseNotes } from "./shell/release-notes";
import { setupPlans } from "./plan-ui";
import "./style.css";
import { setupRoomMonitor } from "./room-monitor";
import { HeightField } from "./heightfield";
import { loadMap, type MapEntry } from "./maps";
import { SceneSession } from "./scene-session";
import { EditorSession } from "./editor-session";
import { loadSiteEnvironment, type Environment } from "./environment";
import { Scenery, loadScenery } from "./scenery";
import { Backdrop } from "./backdrop";
import { UnitUI } from "./unitui";
import { Minis, type MiniMark } from "./minis";
import { parseRoomKey, Room } from "./room";
import { RoomChat } from "./chat";
import { iconMode, iconPalette, initIcons, setIconMode, setIconPalette, supportsIcons, type IconMode, type IconPalette } from "./icons";
import { Overlay } from "./overlay";
import { planningInputs } from "./scene-inputs";
import { ReplayPlayer } from "./replay-view";
import { Store } from "./store";
import type { Mark } from "./scene-contract.ts";
import { initFlight } from "./flight-ui";
import { RouteUI } from "./route-ui";
import { Tools } from "./tools";
import { GridUI } from "./grid-ui";
import { View, type ViewMode } from "./view";
import { prefs, savePrefs } from "./preferences";
import { askLabel, closePopovers, element as $, setupPopovers } from "./shell-ui";
import { setupEditorControls } from "./editor-controls";
import { syncFieldColors } from "./mark-colors";
import { setupDisplay } from "./display-controls";
import { setupReplayFiles } from "./replay-files";

// ---------- 主体 ----------
const view = new View($("stage"));
const overlay = new Overlay(view, $("labels"));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
overlay.motion.reduce(reducedMotion.matches);
reducedMotion.addEventListener("change", e => overlay.motion.reduce(e.matches));
overlay.manualFinish = "ivory-wire";
const scenery = new Scenery(view.scene);
const backdrop = new Backdrop(view.scene);
const minis = new Minis(view);
view.onBeforeRender(() => scenery.update(view.camera.position, view.mode, view.metersPerPixel()));
const store = new Store();
const editor = new EditorSession(store, () => unitUI.activeCatalog);
let site: Environment;
let plans: ReturnType<typeof setupPlans> | undefined;
let setFlightCatalog: ReturnType<typeof initFlight>;
minis.marks = { get: id => overlay.dragMark(id) ?? editor.get(id) };
minis.lift = id => overlay.motion.lift(id);
overlay.unitTop = (m) => minis.topOf(m);
let maps: readonly MapEntry[] = [];
let slug = "";
let hf: HeightField | null = null;
type MapRequest = { controller: AbortController; follow?: () => boolean };
let mapRequest: MapRequest | undefined;
let peerRequest = 0;
let loadingMap: Promise<void> = Promise.resolve();
let loadingSlug = "";
let readySlug = "";

const tools = new Tools(view, overlay, editor, {
  map: () => slug,
  author: () => room?.name || "我",
  routePoint: p => route.add(p),
  hover: (p) => {
    grid.updatePoint(p);
    room.cursor(p);
  },
  askLabel: (x, y, text) => exitPreview ? Promise.resolve(null) : askLabel(view, x, y, text),
  pendingUnit: () => unitUI.pendingUnit(),
  snapUnit: (uid, p) => unitUI.snapById(uid, p),
  placedUnit: (id, keep) => unitUI.placed(id, keep),
  afterPlace: (keep) => {
    if (!keep) setTool("pan");
  },
  rightCancel: () => cancelAction(),
  hoverDemolish: (p) => {
    if (!p || !hf) return overlay.setDemolishPreview(null);
    const b = scenery.findBuilding(p[0], p[1], 18, { includeNonEnterable: true, includeDestroyed: true });
    overlay.setDemolishPreview(b);
  },
  toggleDemolish: point => {
    if (!hf || replay.active) return;
    editor.planning.execute({ type: "toggleRubble", point, id: crypto.randomUUID(), at: Date.now(), by: room.name || "我" });
  },
});
const route: RouteUI = new RouteUI(view, overlay, editor, () => ({
  map: slug, color: tools.color, by: room?.name || "我",
}), () => setTool("pan"));

const unitUI: UnitUI = new UnitUI(view, overlay, editor, tools, scenery);
unitUI.onSelectUnit = () => replay.clearInspect();
unitUI.onPendingChange = () => tools.syncInput();
unitUI.onExit = () => setTool("pan");
unitUI.onRoute = () => setTool("route");
const garrisonInfo = (m: Mark) => scenery.garrisonAt(m.pts[0][0], m.pts[0][1]);
minis.effectiveRoof = m => scenery.standHeight(m);
overlay.planningObserver = id => editor.planning.query({ type: "observer", id });
overlay.garrisonInfo = garrisonInfo;
unitUI.garrisonInfo = garrisonInfo;
// 同一张地图复用地形，只让当前场景决定通视和建筑状态。
function syncRubble(ids: number[]) {
  if (!hf) return;
  const r = scenery.setDestroyed(ids);
  if (r.changed) view.invalidateShadows();
  hf.setRubble(r.footprints, r.sig);
}

function bookmark() {
  return { camera: view.getCam(), selected: overlay.selectedIds };
}

function restoreBookmark(back: ReturnType<typeof bookmark>) {
  if (view.mode !== back.camera.mode) setMode(back.camera.mode, true);
  view.flyTo(back.camera, true);
  if (back.selected.length) unitUI.select(back.selected.filter(id => {
    const m = editor.get(id);
    return m?.type === "unit" && m.map === slug;
  }));
}

const scenes = new SceneSession(loadMap, loadScenery, ({ data, scenery: source, rules }, rollback) => {
  const info = data.info;
  // 渲染器安装完毕才切换编辑目标。失败时继续使用原规划会话或回放时间轴持有的高度场。
  const terrain = rollback ? hf! : new HeightField(data, rules);
  view.setMap(terrain, data);
  backdrop.build(terrain, info, view.exag);
  scenery.install(info, terrain, view.exag, source);
  minis.setMap(terrain);
  overlay.setMap(terrain, info);
  applyLayers();
  $<HTMLSelectElement>("mapSel").value = info.slug;
  $("mapZh").textContent = info.nameZh;
  $("mapEn").textContent = info.name;
  $<HTMLSelectElement>("baseSel").querySelector<HTMLOptionElement>('[value="tactical"]')!.disabled = !info.tactical;
  document.title = `${info.nameZh} · 断箭战术沙盘`;
  if (rollback) {
    if (replay.active) {
      // 地物索引和叠图已重建，须重新应用当前帧的建筑、占点和选区。
      syncRubble(replay.activeDestroyedBuildings());
      replay.refresh3D();
    }
    redrawMarks();
    restoreBookmark(rollback);
    if (!editor.privateReplay) room.mapChanged();
    return;
  }
  editor.bindMap(data, site, source.buildings ?? undefined, terrain);
  hf = terrain;
  readySlug = slug = info.slug;
}, bookmark);

function prepareScene(map: string, env: Environment, signal: AbortSignal) {
  return scenes.prepare(map, signal, {
    mapRevision: env.mapRevisions[map],
    rulesRevision: env.rulesRevision,
    rules: env.rules,
  });
}

function bindScene(env: Environment) {
  unitUI.bindCatalog(env.catalog);
  overlay.bindScene(env.catalog);
  minis.bindScene(env.catalog);
  setFlightCatalog(env.catalog);
}

const replay = new ReplayPlayer(view, overlay, scenery, store, {
  siteEnvironment: () => site,
  currentSlug: () => slug,
  onLocalCamera: () => room.stopFollow(),
  onInspectUnit() {
    if (overlay.selectedIds.length) unitUI.select(null);
  },
  onOpenDrawer() {
    if (tools.tool === "unit") setTool("pan");
  },
  async prepareMap(target, env, signal) {
    await loadingMap;
    signal.throwIfAborted();
    if (!readySlug) throw new Error("规划地图尚未就绪");
    const stage = await prepareScene(target, env, signal);
    return {
      info: stage.info,
      release: stage.release,
      activate() {
        stage.activate(bookmark());
        // 暂停镜头广播，直到新地图和对应文档一起就绪。
        room.setPrivate(true);
        view.stopFlight();
        bindScene(env);
      },
    };
  },
  enterReplay: () => switchReplay(true),
  restorePlanningMap() {
    const back = scenes.restore();
    return () => switchReplay(false, back);
  },
  onCatalogChange(env) {
    // 换表保留当前录像的批注和撤销栈，取消上个目录留下的临时手势和量测。
    editor.invalidate();
    bindScene(env);
    redrawMarks();
  },
  setLoading: (text) => {
    $("loading").hidden = text === null;
    if (text !== null) $("loading").textContent = text;
  },
});
// 多人房间：在线成员、光标和正在画的线
const { applyLayers, showStatus, restoreExaggeration } = setupDisplay(view, overlay, scenery, backdrop, minis, replay);
const room = new Room(store, () => editor.privateReplay ? scenes.planningMap ?? slug : slug, prefs.peer ?? {}, (peer) => savePrefs({ peer }));
const chat = new RoomChat(store, () => store.switchingReplay ? null : replay.sharedSecond);
const grid = new GridUI(view, chat, () => !!store.room && !editor.privateReplay, () => {
  room.stopFollow();
  replay.stopFollow();
}, closePopovers, showStatus);
room.onPeers = (peers) => overlay.setRemote(peers);
overlay.onDraft = (m) => room.draft(m);
room.planningSlug = () => scenes.planningMap ?? slug;
room.mapName = (s) => maps.find((m) => m.slug === s)?.nameZh ?? s;
room.onFollow = (p) => goToPeer(p.id);
function cancelPeerRequest() {
  ++peerRequest;
  if (mapRequest?.follow) mapRequest.controller.abort();
}
store.onStatus(status => {
  if (status !== "connected") cancelPeerRequest();
});
room.onStopFollow = () => {
  cancelPeerRequest();
  view.stopFlight();
};

setupPopovers(view, () => grid.open());
setupReplayFiles(store, replay);
setupRoomMonitor(store, room, replay, view, () => readySlug);
let planningReady = false;
let tableRequest = 0;
async function syncTable() {
  const request = ++tableRequest;
  const table = store.table;
  if (!planningReady || !table?.ready) return;
  const activity = table.activity!;
  if (!activity.map) {
    if (!store.readOnly && !store.watchingLecture && readySlug) {
      try { await table.change({ action: "map", map: readySlug }); }
      catch (error) {
        if (table === store.table && !table.activity?.map) replay.roomError((error as Error).message);
      }
    }
    return;
  }
  if (!activity.replay) await replay.followRoom();
  if (request !== tableRequest || table !== store.table) return;
  if (!replay.active && (readySlug !== activity.map || (loadingSlug && loadingSlug !== activity.map))) {
    await openMap(activity.map);
    if (request !== tableRequest || table !== store.table || readySlug !== activity.map) return;
  }
  if (activity.replay) await replay.followRoom();
}
store.onActivity(() => void syncTable());
const { setTool, cancelAction, updateEditingControls, updateUndoButtons } = setupEditorControls({
  store, editor, tools, unitUI, overlay, route, view, replay, chat, room, grid, setMode,
});

view.onFrame(() => store.room && room.camera(view.getCam()));
view.onUserMove(() => {
  room.stopFollow();
  replay.stopFollow();
});
/** 跳到某人的地图和镜头（跟随 / 召集时"过去看看"） */
async function goToPeer(id: number) {
  const request = ++peerRequest;
  const provider = store.roomProvider;
  const following = room.following === id;
  if (!readySlug) await loadingMap;
  const stillHere = () => request === peerRequest && provider === store.roomProvider && !!provider?.wsconnected
    && store.status === "connected" && !editor.privateReplay && (!following || room.following === id);
  let v = room.peer(id)?.view;
  if (!v || !v.map || !stillHere()) return;
  replay.stopFollow();
  let instant = false;
  if (v.map !== slug) {
    if (replay.active) return;
    const target = v.map;
    if (store.room && store.table?.activity?.map !== target) return;
    await openMap(target, () => stillHere() && !replay.active && room.peer(id)?.view?.map === target);
    v = room.peer(id)?.view;
    if (!v || v.map !== slug || !stillHere()) return;
    instant = true;
  } else if (mapRequest?.follow) {
    // 队友在新地图加载完毕前又切回来了。
    mapRequest.controller.abort();
  }
  if (v.mode !== view.mode) {
    setMode(v.mode, true);
    instant = true;
  }
  view.flyTo(v, instant);
}
room.onRoomChange = () => {
  grid.reset();
  if (!$("gridPanel").hidden) closePopovers();
  unitUI.select(null);
  tools.clearMeasure();
  writeHash();
  redrawMarks();
  view.requestRender(); // 渲染一帧，把自己的镜头广播出去，别人才能跟随
};

let exitPreview: (() => void) | undefined;
let refreshPreview: ((what: "view" | "icons") => void) | undefined;
function redrawMarks() {
  if (exitPreview) return;
  if (slug) {
    const list = editor.forMap(slug);
    if (hf && !replay.active) {
      const inputs = planningInputs(list, scenery);
      syncRubble(inputs.rubbleIds);
      hf.setSmokes(inputs.smokes);
    }
    minis.sync(list);
    overlay.setMarks(list);
    tools.redrawMeasure();
  }
  updateUndoButtons();
}
editor.onChange(redrawMarks);

function switchReplay(active: boolean, back?: ReturnType<typeof bookmark>) {
  exitPreview?.();
  closePopovers("memberPanel");
  grid.reset();
  view.stopFlight();
  $("replayBtn").classList.toggle("on", active);
  setTool("pan");
  tools.clearMeasure();
  plans?.cancel();
  if (!active) {
    bindScene(site);
    store.leaveShared();
  }
  overlay.manualPieces = replay.isPrivate;
  // 共享批注绑定独立的复盘文档，私看则只在本机保留。
  if (replay.isPrivate) editor.enterReplay(slug);
  else if (editor.privateReplay) editor.leaveReplay();
  else {
    editor.invalidate();
    redrawMarks();
  }
  if (active) {
    syncRubble([]);
    hf?.setSmokes([]);
  }
  unitUI.refresh();
  if (back) restoreBookmark(back);
  room.setPrivate(replay.isPrivate);
  if (!replay.isPrivate) room.mapChanged();
  updateEditingControls();
  plans?.refresh();
  writeHash();
}

/** 同一地图的连续镜头更新共用下载，但只有最新一次跟随请求能提交。 */
function openMap(s: string, follow?: () => boolean) {
  if (!follow) {
    cancelPeerRequest();
    room.stopFollow();
  }
  if (s && s === loadingSlug && mapRequest && !mapRequest.controller.signal.aborted && !!follow === !!mapRequest.follow) {
    mapRequest.follow = follow;
    return loadingMap;
  }
  const request = { controller: new AbortController(), follow };
  mapRequest?.controller.abort();
  mapRequest = request;
  loadingSlug = s;
  loadingMap = loadScene(s, request).finally(() => {
    if (mapRequest !== request) return;
    if (readySlug) $("loading").hidden = true;
    mapRequest = undefined;
    loadingSlug = "";
  });
  return loadingMap;
}

async function loadScene(s: string, request: MapRequest) {
  const { signal } = request.controller;
  const entry = maps.find((m) => m.slug === s) ?? (request.follow ? undefined : maps[0]);
  if (!entry) return;
  $("loading").hidden = false;
  $("loading").textContent = `加载 ${entry.nameZh}…`;
  try {
    const stage = await prepareScene(entry.slug, site, signal);
    try {
      signal.throwIfAborted();
      if (request.follow && !request.follow()) return;
      stage.activate();
    } finally {
      stage.release();
    }
    grid.reset();
    if (!$("gridPanel").hidden) closePopovers();
    room.mapChanged();
    tools.clearMeasure();
    redrawMarks();
    savePrefs({ map: slug });
    writeHash();
  } catch (err) {
    if (signal.aborted || (request.follow && !request.follow())) return;
    console.error(err);
    const message = `加载失败：${(err as Error).message}`;
    if (!readySlug) {
      $("loading").textContent = message;
      return;
    }
    $<HTMLSelectElement>("mapSel").value = slug;
    alert(message);
  }
}

function setMode(m: ViewMode, byFollow = false) {
  if (!byFollow) room.stopFollow();
  view.setMode(m);
  for (const b of $("viewSeg").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.v === m);
  $("northBtn").hidden = m !== "3d";
  overlay.refresh();
  route.render();
  tools.redrawMeasure();
  replay.refresh3D();
  refreshPreview?.("view");
  if (!replay.active && !exitPreview) savePrefs({ view: m });
  writeHash();
}

/** 网址：#地图[/3d][;room=密钥]。密钥在 # 后面，不会发给服务器 */
function writeHash() {
  const r = store.room ? `;room=${store.room.key}` : "";
  const map = scenes.planningMap ?? slug;
  const mode = scenes.planningCamera?.mode ?? view.mode;
  history.replaceState(null, "", `#${map}${mode === "3d" ? "/3d" : ""}${r}`);
}

function readHash(): { map?: string; view?: ViewMode; room?: string | null } {
  const [path, ...rest] = location.hash.slice(1).split(";");
  const [m, v] = path.split("/");
  return { map: m || undefined, view: v === "3d" ? "3d" : m ? "2d" : undefined, room: parseRoomKey(rest.join(";")) };
}

// ---------- 顶栏 ----------
$<HTMLSelectElement>("mapSel").onchange = (e) => {
  if (replay.locked) return;
  const target = (e.target as HTMLSelectElement).value;
  if (store.room) {
    (e.target as HTMLSelectElement).value = slug;
    if (!replay.active) void store.table?.change({ action: "map", map: target })
      .catch(error => replay.roomError(error.message));
    return;
  }
  replay.cancelLoad();
  if (replay.active && !replay.exit()) return;
  if (!store.watchingLecture) openMap(target);
};
for (const b of $("viewSeg").querySelectorAll<HTMLButtonElement>("button")) b.onclick = () => setMode(b.dataset.v as ViewMode);
$("northBtn").onclick = () => { room.stopFollow(); view.resetNorth(); };
$("fitBtn").onclick = () => {
  room.stopFollow();
  view.fit();
};

// 开发模式下暴露给控制台和测试脚本
if (import.meta.env.DEV) Object.assign(window, { sb: { view, store, editor, minis, tools, overlay, scenery, unitUI, room, replay, setMode, openMap } });

// ---------- 启动 ----------
async function start() {
  syncFieldColors();
  $("loading").hidden = false;
  const [initial, hasLabels] = await Promise.all([loadSiteEnvironment(), initIcons()]);
  if (prefs.icons) setIconMode(prefs.icons);
  if (prefs.iconPalette) setIconPalette(prefs.iconPalette);
  site = initial;
  maps = site.maps;
  setupReleaseNotes(site.catalog);
  unitUI.init(site.catalog);
  route.init(site.catalog);
  setFlightCatalog = initFlight(overlay, () => tools.redrawMeasure(), site.catalog);
  bindScene(site);
  const h = readHash();
  await store.initialize(site, !h.room);
  plans = setupPlans(store, site, () => replay.active, closePopovers);
  // 有游戏标牌（自己部署的版本）才显示切换；公开版本只有军标
  const iconSel = $<HTMLSelectElement>("iconSel");
  iconSel.hidden = !hasLabels;
  $("iconRow").hidden = !hasLabels;
  const palette = $<HTMLSelectElement>("iconPalette");
  for (const opt of iconSel.options) opt.hidden = opt.disabled = !supportsIcons(opt.value as IconMode);
  iconSel.value = iconMode;
  palette.value = iconPalette;
  $("paletteRow").hidden = iconMode !== "enamel";
  iconSel.onchange = palette.onchange = () => {
    setIconMode(iconSel.value as IconMode);
    setIconPalette(palette.value as IconPalette);
    $("paletteRow").hidden = iconMode !== "enamel";
    savePrefs({ icons: iconMode, iconPalette });
    unitUI.refresh();
    replay.refreshIcons();
    refreshPreview?.("icons");
    overlay.refreshAppearance();
    view.requestRender();
  };
  const sel = $<HTMLSelectElement>("mapSel");
  for (const m of maps) {
    const o = document.createElement("option");
    o.value = m.slug;
    const campaign = !m.caps && (m.slug === "kronstadt" || m.slug === "vyborg");
    const suffix = campaign ? "（战役图，无对战点位）" : m.caps ? "" : "（无占领点）";
    o.textContent = `${m.nameZh}　${m.name}${suffix}`;
    sel.appendChild(o);
  }
  if (h.room) await room.join(h.room);
  await openMap(store.table?.activity?.map ?? h.map ?? prefs.map ?? "black-coast");
  planningReady = true;
  void syncTable();
  applyLayers();
  restoreExaggeration();
  const mode = h.view ?? prefs.view ?? "2d";
  if (mode === "3d" && room.following === null) setMode("3d");
  plans.ready();
  if (import.meta.env.DEV) {
    const { bindAppearance } = await import("./design/controller");
    const { setupReplayEnamel } = await import("./design/replay-enamel");
    const syncReplayEnamel = setupReplayEnamel(replay, { overlay, editor });
    const appearance = bindAppearance({
      refreshEffects() {
        replay.refreshEffects();
        refreshPreview?.("view");
        view.requestRender();
      },
      refreshBoard(finishChanged, paletteChanged) {
        if (finishChanged) overlay.planFinish = undefined;
        if (paletteChanged) {
          overlay.refresh();
          if (!exitPreview) minis.sync(editor.forMap(slug));
          tools.syncInput();
          replay.refreshPalette();
        } else {
          overlay.refreshAppearance();
          if (finishChanged) replay.refreshIcons();
          else replay.refreshAppearance();
        }
        refreshPreview?.("icons");
        if (finishChanged) syncReplayEnamel();
        if (paletteChanged || finishChanged) unitUI.refresh();
        view.requestRender();
      },
      refreshVegetation() {
        scenery.refreshVegetation();
        view.invalidateShadows();
      },
    });
    const { setupFieldPalette } = await import("./design/field-palette");
    await setupFieldPalette(appearance);
    Object.assign(window, { sbAppearance: appearance });
    if (location.pathname === "/design") {
      const { setupGallery } = await import("./design/gallery");
      setupGallery(appearance, site.catalog, {
        view,
        available: () => !!view.hf && !replay.active && !store.room && !store.watchingLecture && !loadingSlug,
        use3D: () => { if (view.mode !== "3d") setMode("3d"); },
      }, () => {
        if (room.following !== null || store.watchingLecture) return false;
        if (view.mode !== "3d") setMode("3d");
        const [w, h] = view.hf!.data.info.size;
        view.flyTo({ mode: "3d", t: readySlug === "black-coast" ? [4500, 3000] : [w / 2, h / 2], o: [0, 465, 470] }, true);
        return true;
      });
    }
  }
}

addEventListener("hashchange", () => {
  const h = readHash();
  exitPreview?.();
  if (h.room && h.room !== store.room?.key) room.join(h.room);
  if (!store.room && !h.room && h.map && h.map !== slug && !replay.locked) {
    replay.cancelLoad();
    if (replay.active && !replay.exit()) { writeHash(); return; }
    if (!store.watchingLecture) openMap(h.map);
  }
  if (h.view && h.view !== view.mode) setMode(h.view);
});

const ready = start();
ready.catch((err) => {
  console.error(err);
  $("loading").hidden = false;
  $("loading").textContent = `启动失败：${(err as Error).message}`;
});

// 本机预览只借用当前地图和兵模层。原始标注、房间和撤销栈仍由编辑器持有。
export const localBoard = (import.meta.env.DEV || import.meta.env.VITE_ENABLE_COMBAT === "1") ? {
  scenery,
  get environment() { return site; },
  get local() { return !store.room && !replay.active && !replay.loading && !loadingSlug; },
  capture: () => editor.capture(),
  snapshot: () => editor.planning.observe(),
  onChange: (fn: () => void) => editor.onChange(fn),
  onSwitch: (fn: () => void) => editor.onTargetChange(fn),
  ready, view, setMode,

  beginPreview(onExit: () => void) {
    if (loadingSlug || !hf || !readySlug || readySlug !== slug) throw new Error("请等待地图加载完成");
    if (exitPreview) throw new Error("请先退出当前预览");
    if (replay.active || replay.loading || store.room) throw new Error("请先退出回放或房间，再在本地沙盘试演");
    const marks = editor.planning.fork(crypto.randomUUID()).observe().marks.slice();
    if (!editor.writable) throw new Error("请先返回本机规划");
    const back = bookmark(), current = editor.capture();
    view.stopFlight();
    grid.reset();
    plans?.cancel();
    tools.clearMeasure();
    overlay.motion.clear();
    const previous = { marks: minis.marks, roof: minis.effectiveRoof };
    $("labelInput").querySelector("input")?.blur();
    const models = new Map<string, MiniMark>();
    setTool("pan");
    unitUI.cancelGesture();
    unitUI.gesturesEnabled = false;
    unitUI.select(null);
    const background = marks.filter(m => m.type !== "unit" && m.type !== "supply");
    overlay.setMarks(background);
    exitPreview = onExit;
    store.setSceneFrozen(true);
    minis.marks = models;
    minis.effectiveRoof = null;
    minis.sync([]);
    return {
      map: slug, hf, marks, selected: back.selected,
      onRefresh(fn: NonNullable<typeof refreshPreview>) { refreshPreview = fn; },
      library: unitUI.setPicker.bind(unitUI),
      showEffects(effects: Mark[]) { overlay.setMarks([...background,...effects]); },
      showSight: overlay.showReplayUnit.bind(overlay),
      clearSight: () => overlay.clearSelection(),
      garrisonAt: (p: [number, number]) => scenery.garrisonAt(...p),
      pickBuilding(x: number, y: number) {
        const hit = scenery.pickBuilding(view.camera, x * 2 / view.canvas.clientWidth - 1,
          1 - y * 2 / view.canvas.clientHeight);
        if (hit) return hit;
        const p = view.pick(x, y);
        return p && scenery.findBuilding(...p, 1, { includeNonEnterable: true, includeDestroyed: true });
      },
      topOf: (mark: MiniMark) => minis.topOf(mark),
      show(units: MiniMark[]) {
        models.clear();
        for (const m of units) models.set(m.id, m);
        minis.sync(units);
      },
      close() {
        closePopovers();
        unitUI.setPicker(null);
        unitUI.gesturesEnabled = true;
        refreshPreview = undefined;
        exitPreview = undefined;
        store.setSceneFrozen(editor.privateReplay);
        overlay.clearSelection();
        minis.marks = previous.marks;
        minis.effectiveRoof = previous.roof;
        minis.setVisible($<HTMLInputElement>("lyMinis").checked);
        redrawMarks();
        tools.syncInput();
        if (current() && view.hf === this.hf && !replay.active) restoreBookmark(back);
      },
    };
  },
} : undefined;


// 只有本机规划可进入。按需加载，普通构建会整体裁掉入口和推演资源。
if (localBoard && (import.meta.env.DEV || import.meta.env.VITE_ENABLE_COMBAT === "1")) {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "combatEntry";
  button.className = "pill-btn";
  button.setAttribute("aria-label", "战斗模拟");
  button.title = "用当前部署在本机推演";
  button.innerHTML = orderIconSvg("attack", 16) + "<span>战斗模拟</span>";
  const syncEntry = () => { button.hidden = !!store.room || replay.active; };
  store.onRoomChange(syncEntry);
  editor.onTargetChange(syncEntry);
  button.onclick = async () => {
    if (!localBoard.local || exitPreview || button.disabled) return;
    const current = editor.capture();
    button.disabled = true;
    button.title = "用当前部署在本机推演";
    try {
      const { enter } = await import("../combat/start");
      if (current() && localBoard.local) await enter();
    } catch (error) {
      console.error(error);
      button.title = "战斗模拟加载失败，点击重试";
    } finally { button.disabled = false; }
  };
  void ready.then(() => {
    syncEntry();
    $("replayBtn").after(button);
  }, () => {});
}
