import type { GridUI } from "./grid-ui";
import type { Room } from "./room";
import type { RoomChat } from "./chat";
import type { Store } from "./store";
import type { EditorSession } from "./editor-session";
import type { Overlay } from "./overlay";
import type { View, ViewMode } from "./view";
import type { ReplayPlayer } from "./replay-view";
import type { UnitUI } from "./unitui";
import type { RouteUI } from "./route-ui";
import { COLORS } from "./mark-colors.ts";
import type { MarkColor } from "./scene-contract.ts";
import { TOOLS, type Tool, type Tools } from "./tools";
import { TOOL_ICONS } from "./ui-icons";
import { prefs, savePrefs } from "./preferences";
import { closePopovers, element as $, hasPopover } from "./shell-ui";

interface Controls {
  store: Store;
  editor: EditorSession;
  tools: Tools;
  unitUI: UnitUI;
  overlay: Overlay;
  route: RouteUI;
  view: View;
  replay: ReplayPlayer;
  chat: RoomChat;
  room: Room;
  grid: GridUI;
  setMode(mode: ViewMode): void;
}

export function setupEditorControls({ store, editor, tools, unitUI, overlay, route, view, replay, chat,
  room, grid, setMode }: Controls) {
  function updateLectureControls() {
    $<HTMLSelectElement>("mapSel").disabled = replay.locked || !!store.table?.activity?.replay;
    $<HTMLButtonElement>("replayBtn").disabled = !!store.room && replay.locked;
    view.requestRender();
  }
  store.onLecture(updateLectureControls);
  store.onActivity(updateLectureControls);
  function updateUndoButtons() {
    $<HTMLButtonElement>("undoBtn").disabled = ((store.readOnly || store.switchingReplay) && !editor.privateReplay) || !route.last && !editor.undo.canUndo();
    $<HTMLButtonElement>("redoBtn").disabled = ((store.readOnly || store.switchingReplay) && !editor.privateReplay) || !editor.undo.canRedo();
  }
  // ---------- 工具栏 ----------
  function blockedTool(t: Tool) {
    return ((store.readOnly || store.switchingReplay) && !editor.privateReplay && t !== "pan" && t !== "measure") ||
      (replay.active && (t === "demolish" || (t === "unit" && !editor.unitToolsEnabled) || t === "route"));
  }

  function updateEditingControls() {
    const viewOnly = (store.readOnly || store.switchingReplay) && !editor.privateReplay;
    if (blockedTool(tools.tool)) setTool("pan");
    $("planBtn").title = editor.privateReplay ? "本机批注仅在本次复盘期间保留" : replay.active ? "批注仅在本次共享复盘中同步" : "管理战术方案";
    $<HTMLButtonElement>("clearBtn").disabled = viewOnly;
    for (const b of $("toolBtns").querySelectorAll<HTMLButtonElement>("button")) {
      b.disabled = blockedTool(b.dataset.t as Tool);
      b.title = !b.disabled ? b.dataset.normalTitle ?? "" : viewOnly ? "房间只读" : "退出复盘后可在规划图使用";
    }
    updateUndoButtons();
    updateLectureControls();
  }

  const refreshPermissions = () => { updateEditingControls(); unitUI.syncCardPermissions(); };
  store.onStatus(refreshPermissions);
  store.onActivity(refreshPermissions);
  store.onDocChange(() => { setTool("pan"); unitUI.select(null); tools.clearMeasure(); });
  let restoreDrawer = false;
  function setTool(t: Tool) {
    if (blockedTool(t)) return;
    closePopovers();
    if (t !== "unit") unitUI.clearPending();
    if (replay.active && t === "unit" && tools.tool !== "unit") {
      restoreDrawer = !$("replayDrawer").hidden;
      replay.setDrawerOpen(false);
    } else if (t !== "unit" && tools.tool === "unit") {
      if (restoreDrawer && replay.active) replay.setDrawerOpen(true);
      restoreDrawer = false;
    }
    if (tools.tool === "route") {
      if (t === "route") return;
      route.close();
    }
    unitUI.cancelGesture();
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
      $("toolBannerHint").textContent = replay.active && t === "unit"
        ? (editor.privateReplay ? "手摆单位仅在本次复盘中保留" : "全房可见，不计入战报") : replay.active && t === "smoke"
        ? "烟幕仅作批注，不改变录像中的视野判定" : def.hint;
    }
  }
  $("toolBannerExit").onclick = () => cancelAction();

  /** 统一取消：先关弹层 → 待放单位 → 退出当前绘图工具回到平移 → 取消单位选中 */
  function cancelAction() {
    if (hasPopover()) return closePopovers();
    if (unitUI.cancelGesture()) return;
    if (unitUI.pendingUnit() !== null) return unitUI.clearPending();
    if (tools.tool !== "pan") return setTool("pan");
    if (overlay.selectedIds.length) return unitUI.select(null);
    if (replay.active && replay.clearInspect()) return;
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
  $("undoBtn").onclick = () => route.last ? route.back() : editor.undo.undo();
  $("redoBtn").onclick = () => editor.undo.redo();
  $("clearBtn").onclick = () => {
    closePopovers();
    const slug = view.hf?.data.info.slug;
    if (!slug) return;
    const n = editor.forMap(slug).length;
    if (n && confirm(`删除当前地图的 ${n} 条标注？可以用撤销恢复。`)) editor.clearMap(slug);
  };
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
    if ((store.readOnly || store.switchingReplay) && !editor.privateReplay && (e.ctrlKey || e.metaKey) && ["z", "y", "d"].includes(k)) return;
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
    if (k === "/" && view.hf) {
      e.preventDefault();
      if ($("gridPanel").hidden) $("gridBtn").click();
      else grid.open();
      return;
    }
    if (k === "y" && view.hf) return grid.report(e.shiftKey);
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

  if (prefs.ringR) {
    ringMeters.value = String(prefs.ringR);
    if (!ringMeters.validity.valid) ringMeters.value = "2000";
    updateRing();
  }
  setTool("pan");
  setColor(prefs.color ?? "own");

  route.onChange = updateUndoButtons;
  return { setTool, cancelAction, updateEditingControls, updateUndoButtons };
}
