import type { View } from "./view";

export const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const $ = element;

// ---------- 文字输入框 ----------
export function askLabel(view: View, sx: number, sy: number, initial: string): Promise<string | null> {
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
  { btn: "memberBtn", panel: "memberPanel" },
  { btn: "roomBtn", panel: "roomPanel" },
  { btn: "hintBtn", panel: "hintPanel" },
  { btn: "gridBtn", panel: "gridPanel" },
];
export function closePopovers(exceptPanel?: string) {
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

export const hasPopover = () => POPOVERS.some(p => !$(p.panel).hidden);

export function setupPopovers(view: View, openGrid: () => void) {
  for (const id of ["layersPanel", "planPanel", "hintPanel", "gridPanel", "memberPanel"]) {
    const entry = POPOVERS.find((p) => p.panel === id)!;
    $(entry.btn).addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover(id);
      if (id === "gridPanel" && !$(id).hidden) openGrid();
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
    if (t.closest(".popover, #layersBtn, #planBtn, #memberBtn, #roomBtn, #hintBtn, #gridBtn")) return;
    closePopovers();
  });
  // 防止点击顶栏按钮后残留焦点，导致按空格平移时误触按钮
  $("bar").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b) b.blur();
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
}
