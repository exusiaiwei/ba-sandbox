import "./gallery.css";
import { setupInkPreview } from "./ink-preview.ts";
import { getFieldPalette } from "../appearance.ts";
import { setupDestructionPreview, type PreviewHost } from "./destruction-preview.ts";
import { setupEnamelPreview } from "./enamel-preview.ts";
import { createPiece, type Piece } from "../board/renderer.ts";
import { unitIcon } from "../icons.ts";
import { renderOverviewCard } from "../shell/overview.ts";
import { packCrit } from "../unit-status.ts";
import type { UnitCatalog } from "../units.ts";
import type { DesignController, Selection } from "./controller.ts";

/** 与真实战报共用模板。示例用局部引用，不能抢走播放器查找的 ID。 */
function overview(host: HTMLElement, full = false) {
  const panel = document.createElement("div");
  panel.innerHTML = renderOverviewCard({ scope: full ? "full" : "live", teamA: "Alpha", teamB: "Bravo", showCaps: false });
  const put = (id: string, value: string) => panel.querySelector("#rp" + id)!.textContent = value;
  put("KdMeta", full ? "终场 · 30:00" : "第一阶段 · 08:15");
  put("Totals", full ? "双方合计　出动 86 · 在场 38 · 击毁 44" : "双方合计　出动 37 · 在场 22 · 击毁 14");
  const stats = full ?
    [[21, 3080, 25, 3710, 19, 3050, "42 / 2", "1.22", "55%"], [17, 2530, 19, 3050, 25, 3710, "44 / 2", "0.82", "45%"]] :
    [[12, 1630, 8, 1260, 6, 840, "19 / 1", "1.50", "60%"], [10, 1420, 6, 840, 8, 1260, "18 / 0", "0.67", "40%"]];
  const columns = ["Alive", "AlivePts", "Kills", "KillPts", "Losses", "LossPts", "Sorties", "Ratio", "Share"];
  stats.forEach((row, i) => row.forEach((value, j) => put("Team" + i + columns[j], value.toLocaleString("zh-CN"))));
  panel.querySelector<HTMLElement>("#rpKdBarA")!.style.width = full ? "55%" : "60%";
  panel.querySelector("#rpKdTrack")!.classList.remove("empty");
  panel.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
  panel.querySelectorAll<HTMLButtonElement>("[data-scope]").forEach(b => {
    b.onclick = () => overview(host, b.dataset.scope === "full");
  });
  host.replaceChildren(...panel.childNodes);
}

export function setupGallery(control: DesignController, catalog: UnitCatalog, host: PreviewHost, grove: () => boolean) {
  const gallery = document.createElement("aside");
  gallery.id = "designGallery";
  gallery.setAttribute("aria-label", "外观试验");
  gallery.innerHTML = `
    <header><button aria-expanded="true" data-fold>外观试验</button>
      <button data-reset>还原</button></header>
    <section>
      <div class="dg-switches">
        <button data-part="board">侧排棋子</button>
        <button data-part="vegetation">圆树冠</button>
        <button data-part="shell">象牙面板</button>
        <button data-part="effects" title="切换回放击毁样式，本机规划时可试放">经典击毁</button>
      </div>
      <div class="dg-stage"><div class="rlbl" style="--c:#73b2ff"></div><div class="rlbl" style="--c:#ff857c"></div></div>
      <div class="dg-switches dg-damage" role="group" aria-label="部件损伤位置">
        <button data-crit="above">血条上方</button><button data-crit="below">剪影下沿</button><button data-crit="name">名称下方</button>
      </div>
      <div class="dg-actions"><button data-damage>修复</button><button data-ink aria-pressed="false">标注样线</button><button data-camera>近看树林</button></div>
      <details class="dg-enamel"></details>
      <div class="dg-fx" role="group" aria-label="特效预览">
        <div class="dg-fx-head"><select aria-label="试放特效" data-fx-kind>
          <option value="burst">击毁爆燃</option><option value="nuclear">核爆</option><option value="skull">仅击毁标记</option><option value="fire">枪炮齐射</option>
          <option value="missile">导弹尾焰</option><option value="flare">热诱弹</option>
          <option value="dust">倒楼扬尘</option><option value="vehicle">车辆扬尘</option>
          <option value="rotor">旋翼下洗</option><option value="wake">水面航迹</option>
          <option value="smoke">烟幕展开</option></select><span data-fx-time></span><button data-fx-rate aria-label="切换试放速度">1×</button></div>
        <div class="dg-fx-controls">
          <button data-fx-play>试放</button>
          <input type="range" min="0" step="5" data-fx-seek aria-label="特效进度" />
          <button data-fx-restart>重播</button>
        </div>
        <span class="dg-fx-lock">仅在本机规划时试放</span>
      </div>
      <div data-overview></div>
      <output role="status"></output>
    </section>`;
  document.body.append(gallery);
  const preview = setupDestructionPreview(host, gallery.querySelector(".dg-fx")!);
  const enamel = setupEnamelPreview(host, catalog, gallery.querySelector(".dg-enamel")!);
  const buttons = Array.from(gallery.querySelectorAll<HTMLButtonElement>("[data-part]"));
  const button = (key: string) => gallery.querySelector<HTMLButtonElement>("[data-" + key + "]")!;
  const section = gallery.querySelector("section")!;
  const clearInk = setupInkPreview(host, control, button("ink"));
  const options = gallery.querySelectorAll<HTMLButtonElement>("[data-crit]");
  function position(value: string | null) {
    const pos = value === "above" || value === "name" ? value : "below";
    document.documentElement.dataset.critPosition = pos;
    for (const b of options) b.setAttribute("aria-pressed", String(b.dataset.crit === pos));
  }
  for (const b of options) b.onclick = () => position(b.dataset.crit!);
  position(new URLSearchParams(location.search).get("damage"));
  const status = gallery.querySelector("output")!;
  const info = "本机预览 · 示例数据";
  status.textContent = info;
  overview(gallery.querySelector("[data-overview]")!);

  const damageStates = [
    { hpPct: 100, stressPct: 0, crit: 0, next: "单件受损" },
    { hpPct: 81, stressPct: 18, crit: packCrit(0, 0, 1, 0), next: "四件受损" },
    { hpPct: 47, stressPct: 58, crit: packCrit(1, 2, 1, 2), next: "修复" },
  ];
  let damage = 2;
  let pieces: Piece[] = [];
  function update() {
    const { next, ...state } = damageStates[damage];
    button("damage").textContent = next;
    for (const piece of pieces) piece.update(state);
  }
  function draw() {
    enamel.draw();
    for (const piece of pieces) piece.dispose();
    pieces = Array.from(gallery.querySelectorAll<HTMLElement>(".rlbl"), (el, i) => {
      const unit = catalog.unitDef(i ? 235 : 245);
      const field = getFieldPalette();
      el.style.setProperty("--c", field.classic ? (i ? "#ff857c" : "#73b2ff") : i ? field.marks.enemy : field.marks.own);
      const icon = unit ? unitIcon(unit, i ? "enemy" : "own", 18, el.style.getPropertyValue("--c")) : "?";
      const piece = createPiece(el, { mode: "replay", icon, name: unit?.name ?? "?" });
      const { selectionPoint, layout } = piece.measure();
      el.style.left = (i ? 75 : 25) + "%";
      el.style.transform = "translate(" + (layout.left - layout.right) / 2 + "px," + (43 - selectionPoint.y) + "px)";
      return piece;
    });
    update();
  }
  draw();
  const unbindField = control.onFieldChange(draw);
  if (import.meta.hot) import.meta.hot.dispose(unbindField);
  for (const id of ["iconSel", "iconPalette"]) document.getElementById(id)?.addEventListener("change", draw);
  button("fold").onclick = () => {
    section.hidden = !section.hidden;
    button("fold").setAttribute("aria-expanded", String(!section.hidden));
  };
  button("damage").onclick = () => { damage = (damage + 1) % damageStates.length; update(); };
  button("camera").onclick = () => { clearInk(); preview.stop(); status.textContent = grove() ? info : "跟随中，暂不移动镜头"; };
  let saved: Selection = [];
  function reflect(parts: Selection) {
    for (const b of buttons) b.setAttribute("aria-pressed", String(parts.some(key => b.dataset.part === key)));
  }
  reflect(saved);
  async function change(parts: Selection, paused = false) {
    reflect(parts);
    status.textContent = "正在载入…";
    try {
      if (!await control.use(parts)) return;
      const start = parts.includes("effects") && !saved.includes("effects");
      saved = parts;
      if (start) preview.preview(paused);
      draw();
      status.textContent = info;
    } catch (error) {
      reflect(saved);
      status.textContent = "外观未切换，请检查配置";
      console.warn("外观试验", error);
    }
  }
  const example = new URLSearchParams(location.search).get("fx");
  if (example) preview.example(example);
  button("reset").onclick = () => { clearInk(); position("below"); preview.stop(); enamel.reset(); void change([]); };
  for (const b of buttons) b.onclick = () => {
    const parts = buttons.filter(x => (x === b) !== (x.getAttribute("aria-pressed") === "true"));
    void change(parts.map(x => x.dataset.part as Selection[number]));
  };
}
