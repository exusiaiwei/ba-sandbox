import { Overlay } from "../overlay.ts";
import type { Mark } from "../scene-contract.ts";
import type { PreviewHost } from "./destruction-preview.ts";
import type { DesignController } from "./controller.ts";

// 只在外观页需要时创建第二层。样线不经过编辑器，不广播，也不参加擦除或保存。
export function setupInkPreview(host: PreviewHost, control: DesignController, button: HTMLButtonElement) {
  const { view } = host;
  let layer: Overlay | undefined;
  let map: typeof view.hf = null;
  let marks: Mark[] = [];
  let firstFrame = false;
  function clear() {
    map = null;
    marks = [];
    layer?.setMap(null);
    button.setAttribute("aria-pressed", "false");
  }
  function show() {
    if (!host.available() || !view.hf) return;
    if (!layer) {
      const root = document.createElement("div");
      root.className = "dg-ink-layer";
      view.el.append(root);
      layer = new Overlay(view, root);
      layer.setObjectivesVisible(false);
    }
    map = view.hf;
    const info = map.data.info;
    const [x, y] = (info.caps[1] ?? info.caps[0])?.c ?? [map.W / 2, map.H / 2];
    layer.setMap(map);
    const sample = (type: Mark["type"], color: Mark["color"], pts: Mark["pts"], r?: number): Mark => ({
      id: "sample-" + color, at: 0, type, color, map: info.slug, pts: pts.map(([a, b]) => [x + a, y + b]), r,
    });
    marks = [
      sample("arrow", "own", [[-165, 60], [-146, 47], [-131, 25], [-92, 12], [-59, -24], [21, -48]]),
      sample("pen", "warn", [[-162, -41], [-141, -76], [-132, -76], [-115, -93], [-96, -87], [-77, -108], [-45, -108]]),
      sample("area", "enemy", [[121, -47]], 39),
      sample("ring", "neutral", [[-119, 106]], 37),
      { ...sample("arrow", "route", [[-52, 124], [-31, 93], [25, 82], [74, 103], [143, 59]]),
        route: { mode: "fast", speed: [68, 42], legs: [
          { end: 2, roadFraction: 1, check: false }, { end: 4, roadFraction: .7, check: false },
        ] } },
    ];
    layer.setMarks(marks);
    firstFrame = true;
    // 左侧试验面板固定宽度，窄屏或画幅偏高时多留一点横向空间。
    const d = Math.max(1, 1.48 * view.viewportHeight / view.viewportWidth);
    view.flyTo({ mode: view.mode, t: [x - 60, y + 23], h: 395 * d, o: [0, 396 * d, 262 * d] }, true);
    button.setAttribute("aria-pressed", "true");
  }
  view.onBeforeRender(() => {
    const disabled = !host.available();
    if (button.disabled !== disabled) button.disabled = disabled;
    if (map && (map !== view.hf || button.disabled)) clear();
  });
  // 冷启动时相机就位和样线首次绘制可能同帧发生。静止页面只再画一次。
  view.onFrame(() => {
    if (!firstFrame) return;
    firstFrame = false;
    if (map) view.requestRender();
  });
  const unsubscribe = control.onFieldChange(() => { if (map) layer?.setMarks(marks); });
  if (import.meta.hot) import.meta.hot.dispose(unsubscribe);
  button.onclick = () => map ? clear() : show();
  if (new URLSearchParams(location.search).get("ink") === "1") show();
  return clear;
}
