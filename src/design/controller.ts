import { appearanceController, getAppearance, type Appearance } from "../appearance.ts";

type Part = keyof Appearance;
export type Selection = readonly Part[];
interface Host {
  refreshBoard(finishChanged: boolean): void;
  refreshEffects(): void;
  refreshVegetation(): void;
}

const equal = (a: object, b: object) => a === b || JSON.stringify(a) === JSON.stringify(b);
const files = {
  effects: "/experiments/appearance/effects.json",
  board: "/experiments/appearance/board.json",
  shell: "/experiments/appearance/shell.json",
  vegetation: "/experiments/appearance/vegetation.json",
};

async function readPack(part: Part, signal: AbortSignal) {
  if (!Object.hasOwn(files, part)) throw new Error("未知的外观部位");
  const response = await fetch(files[part], { signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("无法读取外观包");
  const source = await response.text();
  if (source.length > 8192) throw new Error("外观包过大");
  const pack = JSON.parse(source);
  if (!pack?.[part] || Object.keys(files).some(key => key !== part && Object.hasOwn(pack, key))) {
    throw new Error("外观包与选定的部位不符");
  }
  return pack;
}

/** 开发期入口。外观只属于当前页面，重绘时始终使用最新地图、录像和选区。 */
export function bindAppearance(host: Host) {
  const events = new AbortController();
  const controller = appearanceController((next, previous) => {
    if (!equal(next.shell, previous.shell)) {
      const root = document.documentElement;
      root.dataset.surface = next.shell.surface;
      root.style.setProperty("--shell-accent", next.shell.accent);
      root.style.setProperty("--shell-radius", next.shell.radius + "px");
    }
    if (!equal(next.board, previous.board)) host.refreshBoard(next.board.finish !== previous.board.finish);
    if (!equal(next.effects, previous.effects)) host.refreshEffects();
    if (!equal(next.vegetation, previous.vegetation)) host.refreshVegetation();
  });
  const capture = { capture: true, signal: events.signal };
  window.addEventListener("pointerdown", e => controller.hold(e.pointerId), capture);
  window.addEventListener("pointerup", e => controller.release(e.pointerId), capture);
  window.addEventListener("pointercancel", e => controller.release(e.pointerId), capture);
  // 子控件失焦时指针可能仍按着，只有窗口失焦才取消所有等待。
  window.addEventListener("blur", () => controller.release(), { signal: events.signal });
  if (import.meta.hot) import.meta.hot.dispose(() => events.abort());
  return {
    current: getAppearance,
    use: (parts: Selection) => controller.switchTo(signal => Promise.all(parts.map(part => readPack(part, signal)))),
  };
}

export type DesignController = ReturnType<typeof bindAppearance>;
