import { setupPlans } from "./plan-ui";
import "./style.css";
import { HeightField } from "./heightfield";
import { COVER_NAMES, loadMap, type MapEntry } from "./maps";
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
import { formatDist, Overlay, UI_SCALE } from "./overlay";
import { planningInputs } from "./scene-inputs";
import { ReplayPlayer } from "./replay-view";
import { COLORS, Store, type Mark, type MarkColor } from "./store";
import { initFlight } from "./flight-ui";
import { RouteUI } from "./route-ui";
import { TOOLS, Tools, type Tool } from "./tools";
import { TOOL_ICONS } from "./ui-icons";
import type { GridCell } from "./grid";
import { GridUI } from "./grid-ui";
import { View, type Layers, type ViewMode } from "./view";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- 偏好（只是本机的便利设置，读写失败也能正常用） ----------
const PREF_KEY = "ba-sandbox:prefs";
interface Prefs {
  map?: string;
  view?: ViewMode;
  layers?: Partial<Layers> & { objectives?: boolean; trees?: boolean; shadows?: boolean };
  exag?: number;
  color?: MarkColor;
  ringR?: number;
  miniScale?: number;
  icons?: IconMode;
  peer?: { name: string; color: string };
}
function loadPrefs(): Prefs {
  try {
    return JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
  } catch {
    return {};
  }
}
const prefs = loadPrefs();
function savePrefs(p: Partial<Prefs>) {
  Object.assign(prefs, p);
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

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
  askLabel,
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
    if (!b) return overlay.setDemolishPreview(null);
    overlay.setDemolishPreview({
      x: b.x,
      y: b.y,
      intactH: b.intactH,
      ruinH: b.ruinH,
      intactEye: b.intactEye,
      ruinEye: b.ruinEye,
      intactCap: b.intactCap,
      ruinCap: b.ruinCap,
      dur: b.dur,
      name: b.name,
      enterable: b.enterable,
      ruinEnterable: b.ruinEnterable,
      gameDestructible: b.gameDestructible,
      destroyed: b.destroyed,
      footprints: b.footprints,
    });
  },
  toggleDemolish: (p) => {
    if (!hf || replay.active) return;
    const b = scenery.findBuilding(p[0], p[1], 18, { includeNonEnterable: true, includeDestroyed: true });
    if (!b) return;
    const existing = editor.forMap(slug).find(
      (m) => m.type === "rubble" && (m.bldIdx === b.idx || (m.bldIdx === undefined && Math.hypot(m.pts[0][0] - b.x, m.pts[0][1] - b.y) < 12)),
    );
    if (existing) editor.remove([existing.id]);
    else
      editor.add({
        map: slug,
        type: "rubble",
        color: "warn",
        pts: [[Math.round(b.x * 10) / 10, Math.round(b.y * 10) / 10]],
        bldIdx: b.idx,
        by: room?.name || "我",
      });
  },
});
const route: RouteUI = new RouteUI(view, overlay, editor, () => ({
  map: slug, color: tools.color, by: room?.name || "我",
}), () => setTool("pan"));
route.onChange = updateUndoButtons;

const unitUI = new UnitUI(view, overlay, editor, tools, () => slug);
unitUI.onPendingChange = () => tools.syncInput();
unitUI.onExit = () => setTool("pan");
unitUI.onRoute = () => setTool("route");
const garrisonInfo = (m: Mark) => scenery.garrisonAt(m.pts[0][0], m.pts[0][1]);
const standHeight = (m: Mark) => {
  const b = garrisonInfo(m);
  if (b) return b.canEnterNow ? b.standH : 0;
  const r = m.roof ?? 0;
  return r > 0 && !scenery.isDestroyedAt(m.pts[0][0], m.pts[0][1]) ? r : 0;
};
const garrisonEye = (m: Mark) => {
  const b = garrisonInfo(m);
  if (b) return b.canEnterNow ? b.eye : 0;
  const r = m.roof ?? 0;
  return r > 2 && !scenery.isDestroyedAt(m.pts[0][0], m.pts[0][1]) ? r : 0;
};
minis.effectiveRoof = standHeight;
overlay.garrisonEye = garrisonEye;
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
const room = new Room(store, () => editor.inReplay ? scenes.planningMap ?? slug : slug, prefs.peer ?? {}, (peer) => savePrefs({ peer }));
const chat = new RoomChat(store, () => replay.sharedSecond);
const grid = new GridUI(view, chat, () => !!store.room && !editor.inReplay, () => {
  room.stopFollow();
  replay.stopFollow();
}, closePopovers, showStatus);
room.onPeers = (peers) => overlay.setRemote(peers);
overlay.onDraft = (m) => room.draft(m);
room.planningSlug = () => scenes.planningMap ?? slug;
room.mapName = (s) => maps.find((m) => m.slug === s)?.nameZh ?? s;
room.onFollow = (p) => goToPeer(p.id);
room.onStopFollow = () => view.stopFlight();
function updateLectureControls() {
  $<HTMLSelectElement>("mapSel").disabled = replay.locked;
  for (const id of ["shareReplay", "shareWithTable"]) {
    $<HTMLButtonElement>(id).disabled = store.watchingLecture || store.readOnly;
  }
  view.requestRender();
}
store.onLecture(updateLectureControls);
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
  const stillHere = () => provider === store.provider && !editor.inReplay && (!following || room.following === id);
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
  view.requestRender(); // 渲染一帧，把自己的镜头广播出去，别人才能跟随
};
/** 步兵吸附进楼/进残骸：和可进人轮廓相距 SNAP_R 米以内就吸到中心（兵模站顶、视野按游戏真实 ShootPosition 算） */
const SNAP_R = 25;
unitUI.snap = (u, p) => {
  if (u.type !== "Infantry" || !hf) return { p };
  const b = scenery.findBuilding(p[0], p[1], SNAP_R);
  if (!b) return { p };
  return { p: [b.x, b.y], roof: Math.max(0, Math.round(b.standH * 10) / 10) };
};

function showStatus(p: [number, number] | null, cell: GridCell | null) {
  if (!p || !hf || !cell) {
    $("stGrid").textContent = "";
    $("stXY").textContent = $("stH").textContent = $("stCover").textContent = "";
    return;
  }
  const [x, y] = p;
  $("stGrid").textContent = cell.code;
  $("stXY").textContent = `x ${Math.round(x)}  y ${Math.round(y)}`;
  $("stH").textContent = `高程 ${hf.ground(x, y).toFixed(1)} m`;
  const b = hf.building(x, y);
  const cov = hf.cover(x, y);
  const tags: string[] = [COVER_NAMES[cov] ?? "未知"];
  if (hf.isRubble(x, y)) tags.push(b > hf.rules.rubbleHeight ? `残骸高 ${b.toFixed(1)} m` : "废墟（已摧毁）");
  else if (b > hf.rules.rubbleHeight) tags.push(`${cov === 4 ? "建筑" : "障碍"}高 ${b.toFixed(1)} m`);
  if (hf.smokeAt(x, y)) tags.push("烟幕覆盖");
  $("stCover").textContent = tags.join(" · ");
}

const ruler = $("stScale");
const scaleLine = ruler.querySelector("i")!;
const scaleText = ruler.querySelector("b")!;
view.onFrame(() => {
  const scale = view.metersPerPixel() * UI_SCALE;
  // 取 1、2、5 的整倍数，表示镜头中心水平距离。
  const power = 10 ** Math.floor(Math.log10(scale * 94));
  const span = (scale * 94 >= 5 * power ? 5 : scale * 94 >= 2 * power ? 2 : 1) * power;
  const width = Math.round(span / scale) + "px";
  if (scaleLine.style.width !== width) scaleLine.style.width = width;
  const label = span >= 1000 ? `${span / 1000} km` : `${span} m`;
  if (scaleText.textContent !== label) scaleText.textContent = label;
  ruler.title = `视野中心，1 px ≈ ${scale < 1 ? scale.toFixed(2) + " m" : formatDist(scale / UI_SCALE)}`;
});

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
function updateUndoButtons() {
  $<HTMLButtonElement>("undoBtn").disabled = (store.readOnly && !editor.inReplay) || !route.last && !editor.undo.canUndo();
  $<HTMLButtonElement>("redoBtn").disabled = (store.readOnly && !editor.inReplay) || !editor.undo.canRedo();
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
  else if (editor.inReplay) editor.leaveReplay();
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

// ---------- 文字输入框 ----------
function askLabel(sx: number, sy: number, initial: string): Promise<string | null> {
  const box = $("labelInput"), input = box.querySelector("input")!;
  box.hidden = false;
  box.style.left = `${Math.min(sx + 12, view.canvas.clientWidth - 240)}px`;
  box.style.top = `${Math.min(sy + 12, view.canvas.clientHeight - 40)}px`;
  input.value = initial;
  return new Promise((resolve) => {
    const done = (v: string | null) => {
      input.removeEventListener("blur", onBlur);
      input.blur(); // 先失焦再隐藏，否则后续快捷键会被当成输入框里的按键
      box.hidden = true;
      input.removeEventListener("keydown", onKey);
      resolve(v === null ? null : v.trim());
    };
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Enter") done(input.value);
      else if (e.key === "Escape") done(null);
    };
    const onBlur = () => done(null);
    input.addEventListener("keydown", onKey);
    input.addEventListener("blur", onBlur);
    input.focus(); // 同步聚焦：工具在 pointerdown 里 preventDefault 了，浏览器不会再抢走焦点
  });
}

// ---------- 悬浮弹层统一管理（互斥打开、点击空白/Esc 自动收起） ----------
const POPOVERS: { btn: string; panel: string }[] = [
  { btn: "layersBtn", panel: "layersPanel" },
  { btn: "planBtn", panel: "planPanel" },
  { btn: "roomBtn", panel: "roomPanel" },
  { btn: "hintBtn", panel: "hintPanel" },
  { btn: "gridBtn", panel: "gridPanel" },
];
function closePopovers(exceptPanel?: string) {
  for (const p of POPOVERS) {
    if (p.panel === exceptPanel) continue;
    $(p.panel).hidden = true;
    $(p.btn).setAttribute("aria-expanded", "false");
  }
}
function togglePopover(panelId: string) {
  const el = $(panelId);
  const next = el.hidden;
  closePopovers(next ? panelId : undefined);
  el.hidden = !next;
  const entry = POPOVERS.find((p) => p.panel === panelId);
  if (entry) $(entry.btn).setAttribute("aria-expanded", String(next));
  // 图层弹层对齐「图层」按钮正下方，避免盖住左侧工具栏 #tools
  if (next && panelId === "layersPanel") {
    const btnRect = $("layersBtn").getBoundingClientRect();
    const panelW = el.offsetWidth || 264;
    const left = Math.max(64, Math.min(btnRect.left, window.innerWidth - panelW - 12));
    el.style.left = `${Math.round(left)}px`;
  }
}
for (const id of ["layersPanel", "planPanel", "hintPanel", "gridPanel"]) {
  const entry = POPOVERS.find((p) => p.panel === id)!;
  $(entry.btn).addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover(id);
    if (id === "gridPanel" && !$(id).hidden) grid.open();
  });
}
// 房间按钮已有 room.ts 切换逻辑，这里只需在打开房间时互斥收起其他弹层并同步 aria-expanded
$("roomBtn").addEventListener("click", () => {
  const opened = !$("roomPanel").hidden;
  if (opened) closePopovers("roomPanel");
  $("roomBtn").setAttribute("aria-expanded", String(opened));
});
document.querySelectorAll<HTMLButtonElement>(".pop-close").forEach((b) => {
  b.addEventListener("click", () => closePopovers());
});
addEventListener("pointerdown", (e) => {
  const t = e.target as HTMLElement | null;
  if (!t) return;
  if (t.closest(".popover, #layersBtn, #planBtn, #roomBtn, #hintBtn, #gridBtn")) return;
  closePopovers();
});

// ---------- 工具栏 ----------
function blockedTool(t: Tool) {
  return (store.readOnly && !editor.inReplay && t !== "pan" && t !== "measure") ||
    (replay.active && (t === "demolish" || t === "unit" || t === "route"));
}

function updateEditingControls() {
  const viewOnly = store.readOnly && !editor.inReplay;
  if (blockedTool(tools.tool)) setTool("pan");
  $("planBtn").title = editor.inReplay ? "本机批注仅在本次复盘期间保留" : replay.active ? "批注仅在本次共享复盘中同步" : "管理战术方案";
  $<HTMLButtonElement>("clearBtn").disabled = viewOnly;
  for (const b of $("toolBtns").querySelectorAll<HTMLButtonElement>("button")) {
    b.disabled = blockedTool(b.dataset.t as Tool);
    b.title = !b.disabled ? b.dataset.normalTitle ?? "" : viewOnly ? "房间只读" : "退出复盘后可在规划图使用";
  }
  updateUndoButtons();
  updateLectureControls();
}

store.onStatus(updateEditingControls);
store.onDocChange(() => { setTool("pan"); unitUI.select(null); tools.clearMeasure(); });
function inviteChanged() {
  const invite = store.invitation;
  const available = !!invite && invite.replayId !== store.shared?.replayId;
  $("roomReplay").hidden = !available;
  $("roomBtn").classList.toggle("invited", available);
  $("roomContext").textContent = store.shared ? "复盘成员 · 批注和进度同步" : "规划成员 · 共享标绘";
  if (invite) {
    $("roomReplayName").textContent = invite.fileName;
    $("roomReplayJoin").textContent = invite.unitsRevision ? "选表加入" : "加入复盘";
    $("roomReplayHint").hidden = !invite.unitsRevision;
    $("roomReplayHint").textContent = invite.unitsRevision ? "需本机单位表 " + invite.unitsRevision.slice(0, 8) : "";
  }
}
store.onInvitation(inviteChanged);
$("roomReplayJoin").onclick = () => {
  const invite = store.invitation;
  if (!invite) return;
  if (editor.inReplay && !confirm("加入共享复盘将清除本机临时批注。继续？")) return;
  closePopovers();
  if (!invite.unitsRevision) return void replay.joinShared();
  const picker = $<HTMLInputElement>("joinUnitFile");
  const owner = store.room;
  picker.value = "";
  picker.onchange = () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (file && store.room === owner && store.invitation?.replayId === invite.replayId) void replay.joinShared(file);
  };
  picker.click();
};
function setTool(t: Tool) {
  if (blockedTool(t)) return;
  closePopovers();
  if (t !== "unit") unitUI.clearPending();
  else if (replay.active) replay.setDrawerOpen(false);
  if (tools.tool === "route") {
    if (t === "route") return;
    route.close();
  }
  tools.setTool(t);
  if (t === "route") {
    const id = overlay.selectedId;
    route.open(id ? editor.get(id) : undefined);
    unitUI.select(null);
  }
  for (const b of $("toolBtns").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.t === t);
  $("flightOpts").hidden = t !== "measure";
  $("ringOpts").hidden = t !== "ring";
  unitUI.setPanel(t === "unit");
  const def = TOOLS.find((x) => x.id === t);
  const showBanner = t !== "pan" && !!def;
  $("toolBanner").hidden = !showBanner;
  if (showBanner && def) {
    $("toolBannerName").textContent = `${def.name}（${def.key}）`;
    $("toolBannerHint").textContent = replay.active && t === "smoke"
      ? "烟幕仅作批注，不改变录像中的视野判定" : def.hint;
  }
}
$("toolBannerExit").onclick = () => cancelAction();

/** 统一取消：先关弹层 → 待放单位 → 退出当前绘图工具回到平移 → 取消单位选中 */
function cancelAction() {
  if (POPOVERS.some((p) => !$(p.panel).hidden)) return closePopovers();
  if (replay.active) {
    if (tools.tool !== "pan") return setTool("pan");
    if (replay.clearInspect()) return;
    tools.clearMeasure();
    return;
  }
  if (unitUI.pendingUnit() !== null) return unitUI.clearPending();
  if (tools.tool !== "pan") return setTool("pan");
  if (overlay.selectedId !== null) return unitUI.select(null);
  tools.clearMeasure();
}

function setColor(c: MarkColor) {
  tools.color = c;
  route.render();
  for (const b of $("colorBtns").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.c === c);
  tools.syncInput();
  savePrefs({ color: c });
}

let prevGroup = "";
for (const t of TOOLS) {
  if (prevGroup && t.group !== prevGroup) {
    const sep = document.createElement("div");
    sep.className = "tgrp-sep";
    $("toolBtns").appendChild(sep);
  }
  prevGroup = t.group;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "tbtn";
  b.dataset.t = t.id;
  b.innerHTML = `${TOOL_ICONS[t.id]}<span class="k">${t.key}</span>`;
  b.title = b.dataset.normalTitle = `${t.name}（${t.key}）· ${t.hint}`;
  b.setAttribute("aria-label", `${t.name}（${t.key}）`);
  b.onclick = () => {
    setTool(t.id);
    b.blur();
  };
  $("toolBtns").appendChild(b);
}
(Object.keys(COLORS) as MarkColor[]).forEach((c, i) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "swatch";
  b.dataset.c = c;
  b.title = `${COLORS[c].name}（${i + 1}）`;
  b.setAttribute("aria-label", `${COLORS[c].name}（${i + 1}）`);
  b.innerHTML = `<i style="background:${COLORS[c].hex}"></i>`;
  b.onclick = () => {
    setColor(c);
    b.blur();
  };
  $("colorBtns").appendChild(b);
});
const ringSel = $<HTMLSelectElement>("ringSel");
const ringMeters = $<HTMLInputElement>("ringMeters");
function updateRing() {
  const valid = ringMeters.validity.valid;
  tools.ringR = valid ? ringMeters.valueAsNumber : 0;
  $("ringError").hidden = valid;
  ringSel.value = Array.from(ringSel.options).some(o => o.value === String(tools.ringR)) ? String(tools.ringR) : "";
  tools.syncInput();
  if (valid) savePrefs({ ringR: tools.ringR });
}
ringSel.onchange = () => {
  if (!ringSel.value) {
    ringMeters.focus();
    ringMeters.select();
    return;
  }
  ringMeters.value = ringSel.value;
  ringSel.blur();
  updateRing();
};
ringMeters.oninput = updateRing;
ringMeters.onkeydown = e => {
  if (e.key === "Enter") ringMeters.blur();
  if (e.key === "Escape") cancelAction();
};
// 防止点击顶栏按钮后残留焦点，导致按空格平移时误触按钮
$("bar").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) b.blur();
});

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

let regularBase: Exclude<Layers["base"], "brief"> = "terrain";
$("briefBtn").onclick = () => {
  const sel = $<HTMLSelectElement>("baseSel");
  const restore = sel.querySelector<HTMLOptionElement>(`[value="${regularBase}"]`)?.disabled ? "terrain" : regularBase;
  sel.value = sel.value === "brief" ? restore : "brief";
  applyLayers();
};

function applyLayers() {
  const buildings = $<HTMLInputElement>("lyBuildings").checked;
  const trees = $<HTMLInputElement>("lyTrees").checked;
  const shadows = $<HTMLInputElement>("lyShadows").checked;
  minis.setVisible($<HTMLInputElement>("lyMinis").checked);
  const l = {
    base: $<HTMLSelectElement>("baseSel").value as Layers["base"],
    grid: $<HTMLInputElement>("lyGrid").checked,
    forest: $<HTMLInputElement>("lyForest").checked,
    contours: $<HTMLInputElement>("lyContours").checked,
    // 显示建筑体块时，地面不再画 bake 里的建筑凸起，避免重复
    buildings: !buildings,
  };
  view.setLayers(l);
  if (l.base !== "brief") regularBase = l.base;
  const brief = l.base === "brief";
  $("briefBtn").setAttribute("aria-pressed", String(brief));
  document.body.classList.toggle("brief", brief);
  backdrop.group.visible = backdrop.props.visible = !brief;
  $("forestTag").hidden = !l.forest;
  $<HTMLInputElement>("lyTrees").disabled = l.forest;
  scenery.setVisible(buildings, trees && !l.forest, l.base);
  scenery.setShadows(shadows);
  view.shadows = shadows;
  view.requestRender();
  const objectives = $<HTMLInputElement>("lyObjectives").checked;
  if (objectives !== overlay.showObjectives) overlay.setObjectivesVisible(objectives);
  savePrefs({ layers: { ...l, buildings, objectives, trees, shadows } });
}
for (const id of ["baseSel", "lyGrid", "lyForest", "lyContours", "lyBuildings", "lyTrees", "lyShadows", "lyMinis", "lyObjectives"]) $(id).addEventListener("change", applyLayers);

$<HTMLInputElement>("miniScale").oninput = (e) => {
  const v = Number((e.target as HTMLInputElement).value);
  $("miniScaleVal").textContent = `×${v}`;
  minis.scale = v;
  view.requestRender();
  savePrefs({ miniScale: v });
};
$<HTMLInputElement>("exag").oninput = (e) => {
  const v = Number((e.target as HTMLInputElement).value);
  $("exagVal").textContent = `×${v}`;
  view.setExag(v);
  scenery.setExag(v);
  backdrop.setExag(v);
  replay.refresh3D();
  savePrefs({ exag: v });
};

$("undoBtn").onclick = () => route.last ? route.back() : editor.undo.undo();
$("redoBtn").onclick = () => editor.undo.redo();
$("clearBtn").onclick = () => {
  closePopovers();
  const n = editor.forMap(slug).length;
  if (n && confirm(`删除当前地图的 ${n} 条标注？可以用撤销恢复。`)) editor.clearMap(slug);
};
// ---------- 回放加载与拖拽投放 ----------
const replayScope = $<HTMLDialogElement>("replayScope");
function chooseReplay(files: FileList) {
  if (!files.length || replayScope.open) return;
  const list = Array.from(files);
  const archives = list.filter(f => /\.zip$/i.test(f.name));
  const tables = list.filter(f => /\.json$/i.test(f.name));
  if (archives.length !== 1 || tables.length > 1 || list.length !== 1 + tables.length) {
    alert("请选择一份 .replay.zip 录像，可同时选择一份 units.json 供本机复盘使用。");
    return;
  }
  const [file] = archives;
  if (tables.length) return void replay.loadFile(file, "private", tables[0]);
  const room = store.room;
  if (!room) return void replay.loadFile(file);
  const unitPicker = $<HTMLInputElement>("shareUnitFile");
  unitPicker.value = "";
  $("shareWithTable").onclick = () => unitPicker.click();
  unitPicker.onchange = () => {
    if (unitPicker.files?.length && replayScope.open) replayScope.close("reference");
  };
  replayScope.returnValue = "";
  replayScope.onclose = () => {
    replayScope.onclose = null;
    if (store.room !== room) return;
    const scope = replayScope.returnValue;
    const table = unitPicker.files?.[0];
    unitPicker.value = "";
    if (scope === "reference" && table) void replay.loadFile(file, scope, table);
    if (scope === "private" || scope === "room") void replay.loadFile(file, scope);
  };
  replayScope.showModal();
}
$("replayBtn").onclick = () => {
  closePopovers();
  $("replayFile").click();
};
$<HTMLInputElement>("replayFile").onchange = (e) => {
  const files = (e.target as HTMLInputElement).files;
  if (files) chooseReplay(files);
  (e.target as HTMLInputElement).value = "";
};
let dragDepth = 0;
addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  dragDepth++;
  $("dropOverlay").hidden = false;
});
addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});
addEventListener("dragleave", () => {
  if (dragDepth <= 0) return;
  dragDepth--;
  if (dragDepth === 0) $("dropOverlay").hidden = true;
});
addEventListener("drop", (e) => {
  dragDepth = 0;
  $("dropOverlay").hidden = true;
  const files = e.dataTransfer?.files;
  if (!files || !files.length) return;
  e.preventDefault();
  chooseReplay(files);
});

// ---------- 快捷键 ----------
addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]") || (e.target as HTMLElement | null)?.closest?.("input, select, textarea")) return;
  if (e.key === " " && (e.target as HTMLElement)?.closest?.("#rpEnvironment")) return;
  const k = e.key.toLowerCase();
  if (tools.tool === "route" && !e.isComposing && !e.altKey) {
    if ((k === "enter" && !(e.target instanceof HTMLButtonElement)) || k === "backspace" || k === "delete" ||
        (route.last && (e.ctrlKey || e.metaKey) && !e.shiftKey && k === "z")) {
      e.preventDefault();
      if (k === "enter") route.save();
      else route.back();
      return;
    }
  }
  if (k === "enter" && !e.isComposing && !e.repeat && store.room &&
      (e.target === document.body || e.target instanceof HTMLCanvasElement)) {
    e.preventDefault();
    return chat.open();
  }
  // 回放模式快捷键：Space 播放/暂停，←/→ 快退/快进 10 s（Shift 30 s），[/] 降速/加速
  if (replay.active && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.code === "Space") {
      e.preventDefault();
      replay.togglePlay();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const step = (e.shiftKey ? 30000 : 10000) * (e.key === "ArrowRight" ? 1 : -1);
      replay.nudge(step);
      return;
    }
    if (e.key === "[" || e.key === "]") {
      e.preventDefault();
      replay.stepSpeed(e.key === "]" ? 1 : -1);
      return;
    }
  }
  if (store.readOnly && !editor.inReplay && (e.ctrlKey || e.metaKey) && ["z", "y", "d"].includes(k)) return;
  if ((e.ctrlKey || e.metaKey) && k === "z") {
    e.preventDefault();
    if (e.shiftKey) editor.undo.redo();
    else editor.undo.undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && k === "y") {
    e.preventDefault();
    editor.undo.redo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && k === "d") {
    if (unitUI.duplicateSelected(room.name)) e.preventDefault();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.isComposing || (e.repeat && (k === "/" || k === "y"))) return;
  if (k === "/" && readySlug) {
    e.preventDefault();
    if ($("gridPanel").hidden) $("gridBtn").click();
    else grid.open();
    return;
  }
  if (k === "y" && readySlug) return grid.report(e.shiftKey);
  if (k === "delete" || k === "backspace") {
    if (unitUI.deleteSelected()) e.preventDefault();
    return;
  }
  // 选中单位时 Z/X 转向（E 是橡皮擦，不能复用）
  if ((k === "z" || k === "x") && unitUI.rotate(k === "z" ? 1 : -1)) return;
  const t = TOOLS.find((t) => t.key.toLowerCase() === k);
  if (t) return setTool(t.id);
  const colors = Object.keys(COLORS) as MarkColor[];
  if (k >= "1" && k <= String(colors.length)) return setColor(colors[Number(k) - 1]);
  if (k === "t") return setMode(view.mode === "2d" ? "3d" : "2d");
  if (k === "f") {
    room.stopFollow();
    return view.fit();
  }
  if (k === "escape") {
    if (room.following !== null) return room.stopFollow();
    cancelAction();
  }
});

// 开发模式下暴露给控制台和测试脚本
if (import.meta.env.DEV) Object.assign(window, { sb: { view, store, editor, minis, tools, overlay, scenery, unitUI, room, replay, setMode, openMap } });

// ---------- 启动 ----------
async function start() {
  const l = prefs.layers ?? {};
  if (l.base) $<HTMLSelectElement>("baseSel").value = l.base;
  if (l.forest !== undefined) $<HTMLInputElement>("lyForest").checked = l.forest;
  if (l.grid !== undefined) $<HTMLInputElement>("lyGrid").checked = l.grid;
  if (l.contours !== undefined) $<HTMLInputElement>("lyContours").checked = l.contours;
  if (l.buildings !== undefined) $<HTMLInputElement>("lyBuildings").checked = l.buildings;
  if (l.trees !== undefined) $<HTMLInputElement>("lyTrees").checked = l.trees;
  if (l.shadows !== undefined) $<HTMLInputElement>("lyShadows").checked = l.shadows;
  if (l.objectives !== undefined) $<HTMLInputElement>("lyObjectives").checked = l.objectives;
  if (prefs.ringR) {
    ringMeters.value = String(prefs.ringR);
    if (!ringMeters.validity.valid) ringMeters.value = "2000";
    updateRing();
  }
  setTool("pan");
  setColor(prefs.color ?? "own");
  if (prefs.miniScale) {
    minis.scale = prefs.miniScale;
    $<HTMLInputElement>("miniScale").value = String(prefs.miniScale);
    $("miniScaleVal").textContent = `×${prefs.miniScale}`;
  }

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
  if (prefs.exag && prefs.exag !== 1) {
    $<HTMLInputElement>("exag").value = String(prefs.exag);
    $("exagVal").textContent = `×${prefs.exag}`;
    view.setExag(prefs.exag);
    scenery.setExag(prefs.exag);
    backdrop.setExag(prefs.exag);
  }
  const mode = h.view ?? prefs.view ?? "2d";
  if (mode === "3d" && room.following === null) setMode("3d");
  if (!h.room) plans.offerLegacy();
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

// 标牌层滚轮透传到 3D 画布，避免鼠标悬停在单位标牌上时无法滚轮缩放地图
for (const layerId of ["labels", "replayLabels"]) {
  $(layerId).addEventListener("wheel", (e) => {
    e.preventDefault();
    view.canvas.dispatchEvent(new WheelEvent("wheel", {
      deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
      clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey,
      altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true,
    }));
  }, { passive: false });
}

start().catch((err) => {
  console.error(err);
  $("loading").hidden = false;
  $("loading").textContent = `启动失败：${(err as Error).message}`;
});
