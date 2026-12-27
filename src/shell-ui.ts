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
// 由按钮的 aria-controls 关联浮层。聊天等常驻面板即使有触发器也不参与互斥。
const popovers = new Map<HTMLButtonElement, HTMLElement>();
let previousInput: HTMLElement | null = null;

export const hasPopover = () => [...popovers.values()].some(panel => !panel.hidden);

export function closePopovers(exceptPanel?: string) {
  for (const [button, panel] of popovers) {
    if (panel.id === exceptPanel) continue;
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
  }
  if (!exceptPanel) previousInput = null;
}

function dismissPopover() {
  const input = previousInput;
  closePopovers();
  // 用户主动合上临时浮层才返回编辑，不抢夺切图、选单位或点空白后的焦点。
  if (input?.isConnected && !input.closest("[hidden]")) input.focus({ preventScroll: true });
}

// 只在常驻栏尺寸变化时更新边界。聊天和详情无需知道时间轴在小屏上折成了几行。
function observeEdges() {
  const edges = new Map<Element, string>([
    [$("bar"), "--bar-height"],
    [$("replayDock"), "--dock-height"],
    [$("followBar"), "--follow-height"],
  ]);
  const observer = new ResizeObserver(entries => {
    for (const { target, borderBoxSize } of entries) {
      document.body.style.setProperty(edges.get(target)!, `${Math.ceil(borderBoxSize[0].blockSize)}px`);
    }
  });
  for (const node of edges.keys()) observer.observe(node, { box: "border-box" });
}

export function setupPopovers(view: View, openGrid: () => void) {
  observeEdges();
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[aria-controls]")) {
    const panel = $(button.getAttribute("aria-controls")!);
    if (!panel?.classList.contains("popover")) continue;
    popovers.set(button, panel);
    button.addEventListener("click", e => {
      // room.ts 会先切换房间面板并在打开时刷新列表。
      const opening = panel.id === "roomPanel" ? !panel.hidden : panel.hidden;
      if (!opening) return dismissPopover();
      closePopovers(panel.id);
      panel.hidden = false;
      button.setAttribute("aria-expanded", "true");
      if (panel.id === "gridPanel") openGrid();
      if (panel.id === "layersPanel") {
        const left = Math.max(64, Math.min(button.getBoundingClientRect().left, innerWidth - panel.offsetWidth - 12));
        panel.style.left = `${Math.round(left)}px`;
      }
      if (panel.id !== "roomPanel") e.stopPropagation();
    });
    panel.querySelectorAll(".pop-close").forEach(close => close.addEventListener("click", dismissPopover));
  }
  addEventListener("pointerdown", e => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const trigger = target.closest("button");
    if (trigger && popovers.has(trigger)) {
      if (!hasPopover()) previousInput = document.querySelector("#rightRail :is(input, textarea):focus");
      return;
    }
    if (!target.closest(".popover")) closePopovers();
  });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || e.isComposing || !hasPopover() || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    e.stopPropagation();
    dismissPopover();
  }, true);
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
