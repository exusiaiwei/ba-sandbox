import { ENAMEL_FINISHES, type EnamelFinish } from "../board/enamel.ts";
import { finishNames as names } from "./enamel-names.ts";
import { createPiece, type Piece } from "../board/renderer.ts";
import { iconMode, unitIcon } from "../icons.ts";
import { COLORS } from "../mark-colors.ts";
import type { UnitCatalog } from "../units.ts";
import type { PreviewHost } from "./destruction-preview.ts";

const presets = [
  ["规划", "cloisonne"], ["回放", "glaze-medium"], ["手摆", "ivory-wire"],
] as const;
const samples = [
  [245, "M1A2", "own"], [238, "T-90M", "enemy"],
  [57, "机步", "own"], [400, "Kord", "enemy"],
] as const;
const pair = [samples[0], samples[3]];
type Sample = typeof samples[number];

function shuffled() {
  const slots = presets.map((_, i) => i);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  return slots;
}

/** 固定在屏幕上的对照样本。与盘面共用染色缓存和标牌，不进入规划、拾取或房间。 */
export function setupEnamelPreview(host: PreviewHost, catalog: UnitCatalog, root: HTMLDetailsElement) {
  const options = ENAMEL_FINISHES.map(f => `<option value="${f}">${names[f]}</option>`).join("");
  root.innerHTML = `
    <summary>珐琅剪影</summary>
    <div class="dg-enamel-settings">
      <select aria-label="对照方式" data-compare>
        <option value="modes">三种模式</option><option value="all">全部工艺</option><option value="mix">混排辨认</option>
      </select>
      <select aria-label="标牌尺寸" data-size><option value="replay">44 px</option><option value="plan">54 px</option></select>
      <button type="button" data-reveal>揭晓</button>
    </div>
    <div class="dg-enamel-modes">${presets.map(([label]) => `<label>${label}<select>${options}</select></label>`).join("")}</div>
    <span data-enamel-hint></span>`;
  const grid = document.createElement("div");
  grid.className = "dg-enamel-map";
  grid.setAttribute("aria-hidden", "true");
  grid.inert = true;
  host.view.canvas.parentElement!.append(grid);
  const compare = root.querySelector<HTMLSelectElement>("[data-compare]")!;
  const size = root.querySelector<HTMLSelectElement>("[data-size]")!;
  const reveal = root.querySelector<HTMLButtonElement>("[data-reveal]")!;
  const choices = root.querySelector<HTMLElement>(".dg-enamel-modes")!;
  const picks = Array.from(choices.querySelectorAll("select"));
  const hint = root.querySelector<HTMLElement>("[data-enamel-hint]")!;
  const pieces: Piece[] = [];

  function group(title: string, finish: EnamelFinish, units: readonly Sample[]) {
    const box = document.createElement("div");
    const caption = document.createElement("span");
    caption.textContent = title;
    box.append(caption);
    const plan = size.value === "plan";
    for (const [id, name, side] of units) {
      const def = catalog.unitDef(id);
      if (!def) continue;
      const el = document.createElement("div");
      el.className = plan ? "lbl unit" : "rlbl";
      el.style.setProperty("--c", COLORS[side].hex);
      const icon = unitIcon(def, side, plan ? 22 : 18, undefined, finish);
      pieces.push(createPiece(el, { mode: plan ? "plan" : "replay", icon, name }));
      box.append(el);
    }
    grid.append(box);
  }

  let order = samples.map(shuffled);
  let available = false;
  function draw() {
    for (const piece of pieces.splice(0)) piece.dispose();
    grid.replaceChildren();
    available = host.available();
    const all = compare.value === "all";
    const mix = compare.value === "mix";
    reveal.hidden = !mix;
    reveal.textContent = "揭晓";
    grid.classList.toggle("mix", mix);
    grid.classList.toggle("blind", mix);
    choices.hidden = all;
    grid.classList.toggle("all", all);
    hint.textContent = !available ? "仅在本机规划时预览" : iconMode !== "enamel" ? "请先启用珐琅剪影" : "";
    grid.hidden = !root.open || !!hint.textContent;
    if (grid.hidden) return;
    function byMode(i: number, units: readonly Sample[]) {
      const f = ENAMEL_FINISHES[picks[i].selectedIndex];
      group(`${presets[i][0]} · ${names[f]}`, f, units);
    }
    if (all) ENAMEL_FINISHES.forEach((f, i) => group(`${i + 1} · ${names[f]}`, f, pair));
    else if (mix) order.forEach((row, i) => row.forEach(j => byMode(j, [samples[i]])));
    else presets.forEach((_, i) => byMode(i, samples));
    if (grid.querySelectorAll("ba-enamel").length !== (all ? pair.length * ENAMEL_FINISHES.length : samples.length * presets.length)) {
      grid.hidden = true;
      hint.textContent = "对照所需的珐琅剪影不全";
    }
  }
  reveal.onclick = () => {
    if (grid.classList.contains("blind")) {
      grid.classList.remove("blind");
      reveal.textContent = "重新打乱";
    } else {
      order = samples.map(shuffled);
      draw();
    }
  };
  function reset() {
    picks.forEach((pick, i) => pick.value = presets[i][1]);
    compare.value = "modes";
    size.value = "replay";
    root.open = false;
    draw();
  }
  reset();
  root.ontoggle = root.onchange = draw;
  host.view.onBeforeRender(() => {
    if (root.open && available !== host.available()) draw();
  });
  const example = new URLSearchParams(location.search).get("enamel");
  if (example === "modes" || example === "all" || example === "mix") {
    compare.value = example;
    root.open = true;
    if (host.available() && host.view.hf?.data.info.slug === "black-coast") {
      host.use3D();
      host.view.flyTo({ mode: "3d", t: [3715, 2830], o: [0, 390, 335] }, true);
    }
  }
  return { draw, reset };
}
