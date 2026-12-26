import { COVER_NAMES } from "./maps";
import { formatDist, UI_SCALE, type Overlay } from "./overlay";
import type { GridCell } from "./grid";
import type { Backdrop } from "./backdrop";
import type { Scenery } from "./scenery";
import type { Minis } from "./minis";
import type { ReplayPlayer } from "./replay-view";
import type { View, Layers } from "./view";
import { prefs, savePrefs } from "./preferences";
import { element as $ } from "./shell-ui";

export function setupDisplay(view: View, overlay: Overlay, scenery: Scenery, backdrop: Backdrop,
  minis: Minis, replay: ReplayPlayer) {
  function showStatus(p: [number, number] | null, cell: GridCell | null) {
    const hf = view.hf;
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

  const l = prefs.layers ?? {};
  if (l.base) $<HTMLSelectElement>("baseSel").value = l.base;
  if (l.forest !== undefined) $<HTMLInputElement>("lyForest").checked = l.forest;
  if (l.grid !== undefined) $<HTMLInputElement>("lyGrid").checked = l.grid;
  if (l.contours !== undefined) $<HTMLInputElement>("lyContours").checked = l.contours;
  if (l.buildings !== undefined) $<HTMLInputElement>("lyBuildings").checked = l.buildings;
  if (l.trees !== undefined) $<HTMLInputElement>("lyTrees").checked = l.trees;
  if (l.shadows !== undefined) $<HTMLInputElement>("lyShadows").checked = l.shadows;
  if (l.objectives !== undefined) $<HTMLInputElement>("lyObjectives").checked = l.objectives;
  if (prefs.miniScale) {
    minis.scale = prefs.miniScale;
    $<HTMLInputElement>("miniScale").value = String(prefs.miniScale);
    $("miniScaleVal").textContent = `×${prefs.miniScale}`;
  }

  function restoreExaggeration() {
    if (prefs.exag && prefs.exag !== 1) {
      $<HTMLInputElement>("exag").value = String(prefs.exag);
      $("exagVal").textContent = `×${prefs.exag}`;
      view.setExag(prefs.exag);
      scenery.setExag(prefs.exag);
      backdrop.setExag(prefs.exag);
    }
  }

  return { applyLayers, showStatus, restoreExaggeration };
}
