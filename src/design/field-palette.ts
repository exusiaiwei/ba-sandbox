import "./field-palette.css";
import { FIELD_PALETTES, fieldPalettes, type FieldPalette } from "../board/field-palette.ts";
import { syncFieldColors } from "../mark-colors.ts";
import type { DesignController } from "./controller.ts";

const names: Record<FieldPalette, string> = { classic: "现版", enamel: "珐琅", atlas: "军图", bright: "亮釉" };

/** 回放与规划共用一项临时设置。切换经过外观控制器，鼠标拖动期间延迟应用。 */
export async function setupFieldPalette(control: DesignController) {
  const events = new AbortController();
  const form = document.createElement("label");
  form.className = "pop-row";
  form.innerHTML = `<span>战场配色</span><select id="fieldPalette">
    ${FIELD_PALETTES.map(f => `<option value="${f}">${names[f]}</option>`).join("")}</select>`;
  document.getElementById("paletteRow")!.after(form);
  const select = form.querySelector("select")!;
  const row = document.createElement("div");
  row.id = "rpFieldPalette";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "战场配色");
  row.title = form.title = "切换棋子、阵营与占点配色（− / =）";
  row.innerHTML = FIELD_PALETTES.map(key => {
    const { labels } = fieldPalettes[key];
    return `<button type="button" data-field="${key}" style="--blue:${labels.player};--red:${labels.enemies[0]}">
      <i aria-hidden="true"></i>${names[key]}</button>`;
  }).join("");
  document.getElementById("rpColors")!.after(row);
  const buttons = row.querySelectorAll("button");
  const current = () => control.current().board.fieldPalette;
  const sync = () => {
    const key = current();
    select.value = key;
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.field === key));
    syncFieldColors();
  };
  const unsubscribe = control.onFieldChange(sync);
  const choose = (key: FieldPalette) => control.setFieldPalette(key);
  buttons.forEach((b, i) => b.onclick = () => { void choose(FIELD_PALETTES[i]); b.blur(); });
  select.onchange = () => { void choose(FIELD_PALETTES[select.selectedIndex]); select.blur(); };
  window.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
        (e.code !== "Minus" && e.code !== "Equal") || document.querySelector("dialog[open]") ||
        (e.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    const i = FIELD_PALETTES.indexOf(current()), n = FIELD_PALETTES.length;
    void choose(FIELD_PALETTES[(i + (e.code === "Minus" ? -1 : 1) + n) % n]);
  }, { signal: events.signal });
  if (import.meta.hot) import.meta.hot.dispose(() => {
    events.abort();
    unsubscribe();
    form.remove();
    row.remove();
  });
  const requested = new URLSearchParams(location.search).get("field");
  const initial = FIELD_PALETTES.find(f => f === requested) ?? current();
  if (initial !== current()) await choose(initial);
  else sync();
}
