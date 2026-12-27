import "./replay-enamel.css";
import { getAppearance } from "../appearance.ts";
import { ENAMEL_FINISHES, type EnamelFinish } from "../board/enamel.ts";
import { refinishEnamel } from "../board/enamel-icons.ts";
import { iconMode } from "../icons.ts";
import type { ReplayPlayer } from "../replay-view.ts";
import type { Overlay } from "../overlay.ts";
import type { EditorSession } from "../editor-session.ts";
import { finishNames } from "./enamel-names.ts";

const options = ENAMEL_FINISHES.map((f, i) => `<option value="${f}">${i + 1} · ${finishNames[f]}</option>`).join("");

/** 开发版的真实回放对照。保持每个玩家原来的颜色，切换时不触发重新采样。 */
export function setupReplayEnamel(replay: Pick<ReplayPlayer, "active" | "enamelFinish">,
  board?: { overlay: Overlay; editor: EditorSession }) {
  const events = new AbortController();
  const { signal } = events;
  const rows: HTMLElement[] = [];
  const controls: (() => void)[] = [];
  const sync = () => controls.forEach(update => update());
  const overlay = board?.overlay;
  function paintBoard(finish: EnamelFinish) {
    if (!overlay) return;
    if (overlay.manualPieces) overlay.manualFinish = finish;
    else overlay.planFinish = finish;
    for (const id of ["labels", "unitCard", "unitList"]) refinishEnamel(document.getElementById(id)!, finish);
    sync();
  }
  function addRow(id: string, label: string, manual: boolean, current: () => EnamelFinish, paint: (f: EnamelFinish) => void) {
    const row = document.createElement("div");
    const shift = manual ? "Shift + " : "";
    row.className = "rp-colors dg-replay-enamel";
    row.innerHTML = `
      <label for="${id}">${label}</label>
      <button type="button" aria-label="上一种工艺" title="上一种工艺（${shift},）">‹</button>
      <select id="${id}" aria-label="${label}剪影工艺">${options}</select>
      <button type="button" aria-label="下一种工艺" title="下一种工艺（${shift}.）">›</button>
      <button type="button" title="与上次选择来回切换（${shift}\\）"></button>`;
    (rows.at(-1) ?? document.getElementById("rpColors")!).after(row);
    rows.push(row);
    const select = row.querySelector("select")!;
    const [prev, next, swap] = row.querySelectorAll("button");
    let other: EnamelFinish = manual ? "porcelain-rim" : "cloisonne";
    controls.push(() => {
      row.hidden = iconMode !== "enamel" || (manual && !overlay?.manualPieces);
      select.value = current();
      if (other === current()) other = manual ? (other === "ivory-wire" ? "porcelain-rim" : "ivory-wire") : "engraved";
      swap.textContent = "↔ " + finishNames[other];
    });
    function apply(finish: EnamelFinish) {
      if (!replay.active || row.hidden || current() === finish) return;
      other = current();
      paint(finish);
    }
    function step(delta: number) {
      const n = ENAMEL_FINISHES.length;
      apply(ENAMEL_FINISHES[(select.selectedIndex + delta + n) % n]);
    }
    prev.onclick = () => step(-1);
    next.onclick = () => step(1);
    swap.onclick = () => apply(other);
    select.onchange = () => {
      apply(ENAMEL_FINISHES[select.selectedIndex]);
      select.blur();
    };
    window.addEventListener("keydown", e => {
      if (!replay.active || row.hidden || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey ||
          e.altKey || e.shiftKey !== manual || document.querySelector("dialog[open]") ||
          (e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (e.code === "Comma") step(-1);
      else if (e.code === "Period") step(1);
      else if (e.code === "Backslash") apply(other);
      else return;
      e.preventDefault();
    }, { signal });
  }
  addRow("rpEnamel", "实录", false, () => replay.enamelFinish ?? getAppearance().board.finish, finish => {
    replay.enamelFinish = finish;
    for (const id of ["replayLabels", "replayCard", "replayDrawer"]) refinishEnamel(document.getElementById(id)!, finish);
    sync();
  });
  if (board && overlay) {
    addRow("rpManualEnamel", "手摆", true, () => overlay.manualFinish!, paintBoard);
    const lib = document.createElement("label");
    lib.className = "rp-colors dg-unit-finish";
    lib.innerHTML = `<span></span><select id="unitEnamel" aria-label="放置剪影工艺">${options}</select>`;
    document.getElementById("unitSearch")!.before(lib);
    rows.push(lib);
    const select = lib.querySelector("select")!;
    controls.push(() => {
      lib.hidden = iconMode !== "enamel";
      lib.querySelector("span")!.textContent = overlay.manualPieces ? "手摆" : "规划";
      select.value = overlay.unitFinish ?? getAppearance().board.finish;
    });
    select.onchange = () => {
      paintBoard(ENAMEL_FINISHES[select.selectedIndex]);
      select.blur();
    };
    board.editor.onTargetChange(sync);
  }
  document.getElementById("iconSel")!.addEventListener("change", sync, { signal });
  if (import.meta.hot) import.meta.hot.dispose(() => { events.abort(); rows.forEach(row => row.remove()); });
  sync();
  return sync;
}
