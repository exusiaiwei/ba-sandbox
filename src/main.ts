import "./style.css";
import { HeightField } from "./heightfield";
import { COVER_NAMES, loadIndex, loadMap, mapBase, type MapEntry } from "./maps";
import { Scenery } from "./scenery";
import { Backdrop } from "./backdrop";
import { UnitUI } from "./unitui";
import { Minis } from "./minis";
import { parseRoomKey, Room } from "./room";
import { iconMode, initIcons, setIconMode, type IconMode } from "./icons";
import { formatDist, Overlay } from "./overlay";
import { COLORS, Store, type MarkColor } from "./store";
import { TOOLS, Tools, type Tool } from "./tools";
import { GRID_STEP, View, type Layers, type ViewMode } from "./view";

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
  air?: { low: number; high: number };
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
minis.marks = { get: (id) => store.marks.get(id) }; // 进出房间会换文档，每次现取
overlay.unitTop = (m) => minis.topOf(m);
let maps: MapEntry[] = [];
let slug = "";
let hf: HeightField | null = null;
let loadSeq = 0;

const tools = new Tools(view, overlay, store, {
  map: () => slug,
  author: () => "我",
  hover: (p) => {
    showStatus(p);
    room.cursor(p);
  },
  askLabel,
  pendingUnit: () => unitUI.pendingUnit(),
  placed: (id) => unitUI.placed(id),
});
const unitUI = new UnitUI(view, overlay, store, tools, () => slug);
// 多人房间：在线成员、光标和正在画的线
const room = new Room(store, () => slug, prefs.peer ?? {}, (peer) => savePrefs({ peer }));
room.onPeers = (peers) => overlay.setRemote(peers);
overlay.onDraft = (m) => room.draft(m);
room.mapName = (s) => maps.find((m) => m.slug === s)?.nameZh ?? s;
room.onFollow = (p) => goToPeer(p.id);
view.onFrame(() => store.room && room.camera(view.getCam()));
view.onUserMove(() => room.stopFollow());
let followLoading: string | null = null;
/** 跳到某人的地图和镜头（跟随 / 召集时"过去看看"） */
async function goToPeer(id: number) {
  let v = room.peer(id)?.view;
  if (!v) return;
  let instant = false;
  if (v.map !== slug) {
    if (followLoading === v.map) return;
    followLoading = v.map;
    await openMap(v.map, true);
    followLoading = null;
    v = room.peer(id)?.view;
    if (!v || v.map !== slug) return;
    instant = true;
  }
  if (v.mode !== view.mode) {
    setMode(v.mode, true);
    instant = true;
  }
  view.flyTo(v, instant);
}
room.onRoomChange = () => {
  unitUI.select(null);
  tools.clearMeasure();
  writeHash();
  redrawMarks();
  view.requestRender(); // 渲染一帧，把自己的镜头广播出去，别人才能跟随
};
/** 步兵吸附进楼：和楼的轮廓相距 SNAP_R 米以内就吸到楼的中心（兵模站楼顶、视野按楼高算） */
const SNAP_R = 25;
unitUI.onAirChange = (a) => savePrefs({ air: { ...a } });
if (prefs.air) overlay.air = { low: prefs.air.low ?? overlay.air.low, high: prefs.air.high ?? overlay.air.high };
unitUI.snap = (u, p) => {
  if (u.type !== "Infantry" || !hf) return { p };
  const b = scenery.findBuilding(p[0], p[1], SNAP_R);
  if (!b) return { p };
  // 楼顶离地高度：体块顶面的世界高度减去该处地面
  return { p: [b.x, b.y], roof: Math.max(0, Math.round((b.top - hf.ground(b.x, b.y)) * 10) / 10) };
};

function gridName(x: number, y: number) {
  const c = Math.floor(x / GRID_STEP), r = Math.floor(y / GRID_STEP) + 1;
  return `${String.fromCharCode(65 + c)}${r}`;
}

function showStatus(p: [number, number] | null) {
  if (!p || !hf || !hf.inside(p[0], p[1])) {
    $("stGrid").textContent = "—";
    $("stXY").textContent = $("stH").textContent = $("stCover").textContent = "";
    return;
  }
  const [x, y] = p;
  $("stGrid").textContent = gridName(x, y);
  $("stXY").textContent = `x ${Math.round(x)}  y ${Math.round(y)}`;
  $("stH").textContent = `高程 ${hf.ground(x, y).toFixed(1)} m`;
  const b = hf.building(x, y);
  $("stCover").textContent = COVER_NAMES[hf.cover(x, y)] + (b > 0.5 ? ` · 建筑高 ${b.toFixed(1)} m` : "");
}

view.onFrame(() => {
  $("stScale").textContent = `1 px ≈ ${formatDist(view.metersPerPixel())}`;
});

function redrawMarks() {
  if (slug) {
    const list = store.forMap(slug);
    minis.sync(list);
    overlay.setMarks(list);
  }
  $<HTMLButtonElement>("undoBtn").disabled = !store.undo.canUndo();
  $<HTMLButtonElement>("redoBtn").disabled = !store.undo.canRedo();
}
store.onChange(redrawMarks);

/** byFollow：跟随别人时自动切图（不退出跟随） */
async function openMap(s: string, byFollow = false) {
  if (!byFollow) room.stopFollow();
  const entry = maps.find((m) => m.slug === s) ?? maps[0];
  if (!entry) return;
  const seq = ++loadSeq;
  $("loading").hidden = false;
  $("loading").textContent = `加载 ${entry.nameZh}…`;
  try {
    const data = await loadMap(entry.slug);
    if (seq !== loadSeq) return;
    slug = entry.slug;
    hf = new HeightField(data);
    view.setMap(hf, data);
    backdrop.build(hf, data.info, view.exag);
    minis.setMap(hf);
    overlay.setMap(hf, data.info);
    room.mapChanged();
    $("loading").textContent = `加载 ${entry.nameZh} 的建筑和树木…`;
    await scenery.load(data.info, hf, mapBase(entry.slug), view.exag);
    if (seq !== loadSeq) return;
    applyLayers();
    tools.clearMeasure();
    redrawMarks();
    $<HTMLSelectElement>("mapSel").value = slug;
    $<HTMLOptionElement>("baseSel").querySelector<HTMLOptionElement>('[value="tactical"]')!.disabled = !data.info.tactical;
    savePrefs({ map: slug });
    writeHash();
    document.title = `${entry.nameZh} · 断箭战术沙盘`;
  } catch (err) {
    console.error(err);
    $("loading").textContent = `加载失败：${(err as Error).message}`;
    return;
  }
  $("loading").hidden = true;
}

function setMode(m: ViewMode, byFollow = false) {
  if (!byFollow) room.stopFollow();
  view.setMode(m);
  for (const b of $("viewSeg").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.v === m);
  $("northBtn").hidden = m !== "3d";
  overlay.refresh();
  tools.redrawMeasure();
  savePrefs({ view: m });
  writeHash();
}

/** 网址：#地图[/3d][;room=密钥]。密钥在 # 后面，不会发给服务器 */
function writeHash() {
  const r = store.room ? `;room=${store.room.key}` : "";
  history.replaceState(null, "", `#${slug}${view.mode === "3d" ? "/3d" : ""}${r}`);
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

// ---------- 工具栏 ----------
function setTool(t: Tool) {
  tools.setTool(t);
  for (const b of $("toolBtns").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.t === t);
  $("ringOpts").hidden = t !== "ring";
  unitUI.setPanel(t === "unit");
}

function setColor(c: MarkColor) {
  tools.color = c;
  for (const b of $("colorBtns").querySelectorAll<HTMLButtonElement>("button")) b.classList.toggle("on", b.dataset.c === c);
  savePrefs({ color: c });
}

for (const t of TOOLS) {
  const b = document.createElement("button");
  b.dataset.t = t.id;
  b.textContent = t.icon;
  b.title = `${t.name}（${t.key}）`;
  b.onclick = () => setTool(t.id);
  $("toolBtns").appendChild(b);
}
(Object.keys(COLORS) as MarkColor[]).forEach((c, i) => {
  const b = document.createElement("button");
  b.className = "swatch";
  b.dataset.c = c;
  b.title = `${COLORS[c].name}（${i + 1}）`;
  b.innerHTML = `<i style="background:${COLORS[c].hex}"></i>`;
  b.onclick = () => setColor(c);
  $("colorBtns").appendChild(b);
});
$<HTMLSelectElement>("ringSel").onchange = (e) => {
  tools.ringR = Number((e.target as HTMLSelectElement).value);
  savePrefs({ ringR: tools.ringR });
};

// ---------- 顶栏 ----------
$<HTMLSelectElement>("mapSel").onchange = (e) => openMap((e.target as HTMLSelectElement).value);
for (const b of $("viewSeg").querySelectorAll<HTMLButtonElement>("button")) b.onclick = () => setMode(b.dataset.v as ViewMode);
$("northBtn").onclick = () => view.resetNorth();
$("fitBtn").onclick = () => {
  room.stopFollow();
  view.fit();
};

function applyLayers() {
  const buildings = $<HTMLInputElement>("lyBuildings").checked;
  const trees = $<HTMLInputElement>("lyTrees").checked;
  const shadows = $<HTMLInputElement>("lyShadows").checked;
  minis.setVisible($<HTMLInputElement>("lyMinis").checked);
  const l = {
    base: $<HTMLSelectElement>("baseSel").value as Layers["base"],
    grid: $<HTMLInputElement>("lyGrid").checked,
    contours: $<HTMLInputElement>("lyContours").checked,
    // 显示建筑体块时，地面不再画 bake 里的建筑凸起，避免重复
    buildings: !buildings,
  };
  view.setLayers(l);
  scenery.setVisible(buildings, trees);
  scenery.setShadows(shadows);
  view.shadows = shadows;
  view.requestRender();
  const objectives = $<HTMLInputElement>("lyObjectives").checked;
  if (objectives !== overlay.showObjectives) overlay.setObjectivesVisible(objectives);
  savePrefs({ layers: { ...l, buildings, objectives, trees, shadows } });
}
for (const id of ["baseSel", "lyGrid", "lyContours", "lyBuildings", "lyTrees", "lyShadows", "lyMinis", "lyObjectives"]) $(id).addEventListener("change", applyLayers);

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
  savePrefs({ exag: v });
};

$("undoBtn").onclick = () => store.undo.undo();
$("redoBtn").onclick = () => store.undo.redo();
$("clearBtn").onclick = () => {
  const n = store.forMap(slug).length;
  if (n && confirm(`删除当前地图的 ${n} 条标注？可以用撤销恢复。`)) store.clearMap(slug);
};
$("exportBtn").onclick = () => {
  const blob = new Blob([store.exportJSON()], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `断箭沙盘-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
};
$("importBtn").onclick = () => $("importFile").click();
$<HTMLInputElement>("importFile").onchange = async (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (!f) return;
  try {
    const n = store.importJSON(await f.text());
    alert(`已导入 ${n} 条标注`);
  } catch (err) {
    alert(`导入失败：${(err as Error).message}`);
  }
  (e.target as HTMLInputElement).value = "";
};

// ---------- 快捷键 ----------
addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).closest("input, select, textarea")) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === "z") {
    e.preventDefault();
    if (e.shiftKey) store.undo.redo();
    else store.undo.undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && k === "y") {
    e.preventDefault();
    store.undo.redo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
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
    tools.clearMeasure();
  }
});

// 开发模式下暴露给控制台和测试脚本
if (import.meta.env.DEV) Object.assign(window, { sb: { view, store, tools, overlay, scenery, unitUI, room, setMode, openMap } });

// ---------- 启动 ----------
async function start() {
  const l = prefs.layers ?? {};
  if (l.base) $<HTMLSelectElement>("baseSel").value = l.base;
  if (l.grid !== undefined) $<HTMLInputElement>("lyGrid").checked = l.grid;
  if (l.contours !== undefined) $<HTMLInputElement>("lyContours").checked = l.contours;
  if (l.buildings !== undefined) $<HTMLInputElement>("lyBuildings").checked = l.buildings;
  if (l.trees !== undefined) $<HTMLInputElement>("lyTrees").checked = l.trees;
  if (l.shadows !== undefined) $<HTMLInputElement>("lyShadows").checked = l.shadows;
  if (l.objectives !== undefined) $<HTMLInputElement>("lyObjectives").checked = l.objectives;
  if (prefs.ringR) {
    tools.ringR = prefs.ringR;
    $<HTMLSelectElement>("ringSel").value = String(prefs.ringR);
  }
  setTool("pan");
  setColor(prefs.color ?? "own");
  if (prefs.miniScale) {
    minis.scale = prefs.miniScale;
    $<HTMLInputElement>("miniScale").value = String(prefs.miniScale);
    $("miniScaleVal").textContent = `×${prefs.miniScale}`;
  }

  $("loading").hidden = false;
  const [idx, , , hasLabels] = await Promise.all([loadIndex(), store.ready, unitUI.init(), initIcons()]);
  maps = idx;
  // 有游戏标牌（自己部署的版本）才显示切换；公开版本只有军标
  const iconSel = $<HTMLSelectElement>("iconSel");
  iconSel.hidden = !hasLabels;
  if (hasLabels && prefs.icons) setIconMode(prefs.icons);
  iconSel.value = iconMode;
  iconSel.onchange = () => {
    setIconMode(iconSel.value as IconMode);
    savePrefs({ icons: iconMode });
    unitUI.refresh();
    redrawMarks();
  };
  const sel = $<HTMLSelectElement>("mapSel");
  for (const m of maps) {
    const o = document.createElement("option");
    o.value = m.slug;
    o.textContent = `${m.nameZh}　${m.name}${m.caps ? "" : "（无占领点）"}`;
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
  if (mode === "3d") setMode("3d");
}

addEventListener("hashchange", () => {
  const h = readHash();
  if (h.room && h.room !== store.room?.key) room.join(h.room);
  if (h.map && h.map !== slug) openMap(h.map);
  if (h.view && h.view !== view.mode) setMode(h.view);
});

start().catch((err) => {
  console.error(err);
  $("loading").hidden = false;
  $("loading").textContent = `启动失败：${(err as Error).message}`;
});
