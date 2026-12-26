import { setupPlans } from "./plan-ui";
import "./style.css";
import { HeightField } from "./heightfield";
import { loadMap, type MapEntry } from "./maps";
import { SceneSession } from "./scene-session";
import { EditorSession } from "./editor-session";
import { loadSiteEnvironment, type Environment } from "./environment";
import { Scenery, loadScenery } from "./scenery";
import { Backdrop } from "./backdrop";
import { UnitUI } from "./unitui";
import { Minis } from "./minis";
import { parseRoomKey, Room } from "./room";
import { RoomChat } from "./chat";
import { iconMode, initIcons, setIconMode, type IconMode } from "./icons";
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
import { setupDisplay } from "./display-controls";
import { setupReplayFiles } from "./replay-files";

// ---------- 主体 ----------
const view = new View($("stage"));
const overlay = new Overlay(view, $("labels"));
const scenery = new Scenery(view.scene);
const backdrop = new Backdrop(view.scene);
const minis = new Minis(view);
view.onBeforeRender(() => scenery.update(view.camera.position, view.mode, view.metersPerPixel()));
const store = new Store();
const editor = new EditorSession(store);
let site: Environment;
let plans: ReturnType<typeof setupPlans> | undefined;
let setFlightCatalog: ReturnType<typeof initFlight>;
minis.marks = editor;
overlay.unitTop = (m) => minis.topOf(m);
let maps: readonly MapEntry[] = [];
let slug = "";
let hf: HeightField | null = null;
let mapRequest: AbortController | undefined;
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
  askLabel: (x, y, text) => askLabel(view, x, y, text),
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

const unitUI = new UnitUI(view, overlay, editor, tools, () => slug);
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

const scenes = new SceneSession(loadMap, loadScenery, ({ data, scenery: source, rules }) => {
  const info = data.info;
  slug = info.slug;
  hf = new HeightField(data, rules);
  view.setMap(hf, data);
  backdrop.build(hf, info, view.exag);
  scenery.install(info, hf, view.exag, source);
  editor.bindMap(data, site, source.buildings ?? undefined, hf);
  minis.setMap(hf);
  overlay.setMap(hf, info);
  applyLayers();
  $<HTMLSelectElement>("mapSel").value = slug;
  $("mapZh").textContent = info.nameZh;
  $("mapEn").textContent = info.name;
  $<HTMLSelectElement>("baseSel").querySelector<HTMLOptionElement>('[value="tactical"]')!.disabled = !info.tactical;
  readySlug = slug;
  document.title = `${info.nameZh} · 断箭战术沙盘`;
});

function prepareScene(map: string, env: Environment, signal: AbortSignal) {
  return scenes.prepare(map, signal, {
    mapRevision: env.mapRevisions[map],
    rulesRevision: env.rulesRevision,
    rules: env.rules,
  });
}

function bindScene(env: Environment) {
  overlay.bindScene(env.catalog);
  minis.bindScene(env.catalog);
  setFlightCatalog(env.catalog);
}

const replay = new ReplayPlayer(view, overlay, scenery, store, {
  siteEnvironment: () => site,
  currentSlug: () => slug,
  author: () => room?.name || "我",
  onLocalCamera: () => room.stopFollow(),
  async prepareMap(target, env, signal) {
    await loadingMap;
    signal.throwIfAborted();
    if (!readySlug) throw new Error("规划地图尚未就绪");
    const stage = await prepareScene(target, env, signal);
    return {
      info: stage.info,
      release: stage.release,
      activate() {
        const bookmark = { camera: view.getCam(), selected: overlay.selectedId };
        stage.activate(bookmark);
        // 暂停镜头广播，直到新地图和对应文档一起就绪。
        room.setPrivate(true);
        view.stopFlight();
        bindScene(env);
      },
    };
  },
  onModeChange: switchReplay,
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
const chat = new RoomChat(store, () => replay.sharedSecond);
const grid = new GridUI(view, chat, () => !!store.room && !editor.privateReplay, () => {
  room.stopFollow();
  replay.stopFollow();
}, closePopovers, showStatus);
room.onPeers = (peers) => overlay.setRemote(peers);
overlay.onDraft = (m) => room.draft(m);
room.planningSlug = () => scenes.planningMap ?? slug;
room.mapName = (s) => maps.find((m) => m.slug === s)?.nameZh ?? s;
room.onFollow = (p) => goToPeer(p.id);
room.onStopFollow = () => view.stopFlight();

setupPopovers(view, () => grid.open());
setupReplayFiles(store, editor, replay);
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
  const provider = store.provider;
  const following = room.following === id;
  if (!readySlug) await loadingMap;
  const stillHere = () => provider === store.provider && !editor.privateReplay && (!following || room.following === id);
  let v = room.peer(id)?.view;
  if (!v || !v.map || !stillHere()) return;
  replay.stopFollow();
  let instant = false;
  if (v.map !== slug) {
    if (replay.active) return;
    await openMap(v.map, true);
    v = room.peer(id)?.view;
    if (!v || v.map !== slug || !stillHere()) return;
    instant = true;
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
  if (!store.room) plans?.offerLegacy();
  view.requestRender(); // 渲染一帧，把自己的镜头广播出去，别人才能跟随
};

function redrawMarks() {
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

function switchReplay(active: boolean) {
  closePopovers();
  grid.reset();
  view.stopFlight();
  $("replayBtn").classList.toggle("on", active);
  setTool("pan");
  tools.clearMeasure();
  const back = active ? undefined : scenes.restore();
  plans?.cancel();
  if (!active) {
    bindScene(site);
    store.leaveShared();
  }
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
  if (back) {
    if (view.mode !== back.camera.mode) setMode(back.camera.mode, true);
    view.flyTo(back.camera, true);
    const mark = back.selected && editor.get(back.selected);
    if (mark && mark.type === "unit" && mark.map === slug) unitUI.select(mark.id);
  }
  room.setPrivate(replay.isPrivate);
  if (!replay.isPrivate) room.mapChanged();
  updateEditingControls();
  plans?.refresh();
  writeHash();
}

/** byFollow：跟随别人时自动切图（不退出跟随） */
function openMap(s: string, byFollow = false) {
  if (s && s === loadingSlug) return loadingMap;
  const request = new AbortController();
  mapRequest?.abort();
  mapRequest = request;
  loadingSlug = s;
  loadingMap = loadScene(s, byFollow, request.signal).finally(() => {
    if (mapRequest === request) loadingSlug = "";
  });
  return loadingMap;
}

async function loadScene(s: string, byFollow: boolean, signal: AbortSignal) {
  if (!byFollow) room.stopFollow();
  const entry = maps.find((m) => m.slug === s) ?? maps[0];
  if (!entry) return;
  grid.reset();
  if (!$("gridPanel").hidden) closePopovers();
  editor.invalidate();
  $("loading").hidden = false;
  $("loading").textContent = `加载 ${entry.nameZh}…`;
  try {
    const stage = await prepareScene(entry.slug, site, signal);
    try {
      signal.throwIfAborted();
      stage.activate();
    } finally {
      stage.release();
    }
    room.mapChanged();
    tools.clearMeasure();
    redrawMarks();
    savePrefs({ map: slug });
    writeHash();
  } catch (err) {
    if (signal.aborted) return;
    console.error(err);
    const message = `加载失败：${(err as Error).message}`;
    if (!readySlug) {
      $("loading").textContent = message;
      return;
    }
    $<HTMLSelectElement>("mapSel").value = slug;
    alert(message);
  }
  $("loading").hidden = true;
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
  if (!replay.active) savePrefs({ view: m });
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
  replay.cancelLoad();
  if (replay.active) replay.exit();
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
  $("loading").hidden = false;
  const [initial, hasLabels] = await Promise.all([loadSiteEnvironment(), initIcons()]);
  site = initial;
  maps = site.maps;
  unitUI.init(site.catalog);
  route.init(site.catalog);
  setFlightCatalog = initFlight(overlay, () => tools.redrawMeasure(), site.catalog);
  bindScene(site);
  await store.initialize(site);
  plans = setupPlans(store, site, () => replay.active, closePopovers);
  // 有游戏标牌（自己部署的版本）才显示切换；公开版本只有军标
  const iconSel = $<HTMLSelectElement>("iconSel");
  iconSel.hidden = !hasLabels;
  $("iconRow").hidden = !hasLabels;
  if (hasLabels && prefs.icons) setIconMode(prefs.icons);
  iconSel.value = iconMode;
  iconSel.onchange = () => {
    setIconMode(iconSel.value as IconMode);
    savePrefs({ icons: iconMode });
    unitUI.refresh();
    replay.refreshIcons();
    redrawMarks();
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
  const h = readHash();
  if (h.room) await room.join(h.room);
  await openMap(h.map ?? prefs.map ?? "black-coast");
  applyLayers();
  restoreExaggeration();
  const mode = h.view ?? prefs.view ?? "2d";
  if (mode === "3d" && room.following === null) setMode("3d");
  plans.offerLegacy();
}

addEventListener("hashchange", () => {
  const h = readHash();
  if (h.room && h.room !== store.room?.key) room.join(h.room);
  if (h.map && h.map !== slug && !replay.locked) {
    replay.cancelLoad();
    if (replay.active) replay.exit();
    if (!store.watchingLecture) openMap(h.map);
  }
  if (h.view && h.view !== view.mode) setMode(h.view);
});

start().catch((err) => {
  console.error(err);
  $("loading").hidden = false;
  $("loading").textContent = `启动失败：${(err as Error).message}`;
});
