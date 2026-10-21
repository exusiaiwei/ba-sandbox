// 单位库面板、单位卡片、单位图标的拖动与选择。
import { formatDist, type Overlay } from "./overlay";
import { COLORS, type MarkColor, type Store } from "./store";
import type { Tools } from "./tools";
import { unitIcon } from "./icons";
import { airEnvelope, isAirDefense, CAT_ZH, eyeHeight, loadUnits, NATION_ZH, observer, SPECS, specName, unitDef, type UnitDef } from "./units";
import { altitudeOf } from "./minis";
import type { View } from "./view";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export class UnitUI {
  private units: UnitDef[] = [];
  private pending: number | null = null;
  private opts = { rings: true, viewshed: true };
  private drag: { id: string; moved: boolean } | null = null;
  /** 对空计算参数改动后通知主程序保存 */
  onAirChange: ((a: { low: number; high: number; forest: boolean }) => void) | null = null;
  /** 位置吸附（步兵进楼），由主程序提供 */
  snap: ((u: UnitDef, p: [number, number]) => { p: [number, number]; roof?: number }) | null = null;

  constructor(private view: View, private overlay: Overlay, private store: Store, private tools: Tools, private slug: () => string) {}

  async init() {
    this.units = await loadUnits();
    const cats = [...new Set(this.units.map((u) => u.cat))];
    for (const c of cats) {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = CAT_ZH[c] ?? c;
      $("unitCat").appendChild(o);
    }
    this.fillSpecs();
    $("unitNation").addEventListener("input", () => this.fillSpecs());
    for (const id of ["unitSearch", "unitNation", "unitCat", "unitSpec"]) $(id).addEventListener("input", () => this.renderList());
    this.renderList();
    $("unitList").addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".uitem");
      if (!el) return;
      this.pending = Number(el.dataset.id);
      this.renderList();
      const u = unitDef(this.pending)!;
      $("unitHint").textContent = `点地图放置 ${u.name}（当前颜色 = 阵营，可连续放）`;
    });

    // 单位图标：按下即选中，拖动移位；橡皮工具下点击删除
    $("labels").addEventListener("pointerdown", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".lbl.unit");
      if (!el || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const id = el.dataset.id!;
      if (this.tools.tool === "eraser") return this.store.remove([id]);
      this.select(id);
      // 选中会重绘图标，按下的元素随即被替换，所以拖动期间监听 window 而不是元素
      this.drag = { id, moved: false };
      this.overlay.setDragging(id);
    });
    addEventListener("pointermove", (e) => {
      if (!this.drag) return;
      const r = this.view.canvas.getBoundingClientRect();
      const p = this.view.pick(e.clientX - r.left, e.clientY - r.top);
      if (!p) return;
      this.drag.moved = true;
      const m = this.store.marks.get(this.drag.id), u = m && unitDef(m.unitId);
      const q = u && this.snap ? this.snap(u, p) : { p };
      // 连续更新会被 UndoManager 按 300 ms 合并成一步
      this.store.update(this.drag.id, { pts: [[Math.round(q.p[0] * 10) / 10, Math.round(q.p[1] * 10) / 10]], roof: q.roof });
    });
    const end = () => {
      if (!this.drag) return;
      this.drag = null;
      this.overlay.setDragging(null); // 松手后按全精度重算视野和警戒区
      this.renderCard();
    };
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);

    // 平移工具下在空白处单击（没有拖动）取消选择
    let down: [number, number] | null = null;
    this.view.canvas.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
    this.view.canvas.addEventListener("pointerup", (e) => {
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4 && this.tools.tool === "pan") this.select(null);
      down = null;
    });
    this.store.onChange(() => this.renderCard());
  }

  /** 选中单位转 15°：dir = 1 逆时针，-1 顺时针 */
  rotate(dir: number) {
    const id = this.overlay.selectedId;
    const m = id ? this.store.marks.get(id) : undefined;
    if (!m || m.type !== "unit") return false;
    this.store.update(id!, { yaw: (m.yaw ?? 0) + (dir * Math.PI) / 12 });
    return true;
  }

  /** 图标样式切换后重画列表和卡片 */
  refresh() {
    this.renderList();
    this.renderCard();
  }

  pendingUnit() {
    return this.pending;
  }

  placed(id: string) {
    const m = this.store.marks.get(id), u = m && unitDef(m.unitId);
    if (m && u && this.snap) {
      const q = this.snap(u, m.pts[0]);
      if (q.roof !== undefined) this.store.update(id, { pts: [[Math.round(q.p[0] * 10) / 10, Math.round(q.p[1] * 10) / 10]], roof: q.roof });
    }
    this.select(id);
  }

  setPanel(on: boolean) {
    $("unitPanel").hidden = !on;
  }

  select(id: string | null) {
    this.overlay.select(id, this.opts);
    this.overlay.setMarks(this.store.forMap(this.slug()));
    this.renderCard();
  }

  /** 专精下拉框只列当前国家的专精 */
  private fillSpecs() {
    const nation = $<HTMLSelectElement>("unitNation").value;
    const sel = $<HTMLSelectElement>("unitSpec"), cur = sel.value;
    sel.innerHTML = `<option value="">全部专精</option>` + SPECS.filter((s) => !nation || s.nation === nation)
      .map((s) => `<option value="${s.id}">${NATION_ZH[s.nation]} · ${esc(s.nameZh)}</option>`).join("");
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }

  private renderList() {
    const q = $<HTMLInputElement>("unitSearch").value.trim().toLowerCase();
    const nation = $<HTMLSelectElement>("unitNation").value, cat = $<HTMLSelectElement>("unitCat").value;
    const spec = Number($<HTMLSelectElement>("unitSpec").value) || 0;
    const rows = this.units.filter((u) => (!nation || u.nation === nation) && (!cat || u.cat === cat) && (!spec || u.specs.includes(spec))
      && (!q || u.name.toLowerCase().includes(q)));
    $("unitList").innerHTML = rows
      .slice(0, 400)
      .map((u) => `<div class="uitem${u.id === this.pending ? " on" : ""}" data-id="${u.id}">
        <span class="g">${unitIcon(u, "own", 18)}</span>
        <span>${esc(u.name)}<small>${NATION_ZH[u.nation] ?? ""} · ${CAT_ZH[u.cat] ?? u.cat} · ${u.specs.map(specName).join(" / ")}</small></span>
        <span class="c">${u.cost}</span></div>`)
      .join("");
  }

  private renderCard() {
    const card = $("unitCard");
    const id = this.overlay.selectedId;
    const m = id ? this.store.marks.get(id) : undefined;
    const u = m && unitDef(m.unitId);
    if (!m || !u) {
      card.hidden = true;
      return;
    }
    const km = (v: number) => (v > 0 ? formatDist(v) : "—");
    const weapons = u.weapons
      .map((w) => {
        const air = Math.max(w.r[1], w.r[2]);
        return `<tr><td>${esc(w.n)}<br><span class="sub">${esc(w.a ?? "")}${w.g ? " · 制导" : ""}${w.at ? " · 攻顶" : ""}${w.pen ? ` · 穿深 ${w.pen}` : ""}</span></td>
          <td class="r">${w.r[0] ? `对地 ${km(w.r[0])}` : ""}${air ? `<br>对空 ${km(air)}` : ""}${w.min ? `<br>最小 ${km(w.min)}` : ""}</td></tr>`;
      })
      .join("");
    const colors = (Object.keys(COLORS) as MarkColor[])
      .map((c) => `<button class="swatch${m.color === c ? " on" : ""}" data-color="${c}" title="${COLORS[c].name}"><i style="background:${COLORS[c].hex}"></i></button>`)
      .join("");
    const canView = eyeHeight(u) !== null;
    const air = altitudeOf(u, m);
    const obs = this.view.hf ? observer(u, this.view.hf, m.pts[0], m.garrison ?? true, air > 0 ? air : undefined, m.roof) : null;
    const inB = u.type === "Infantry" && (m.roof ?? 0) > 2;
    const curAlt = m.alt ?? (u.type === "Plane" ? "high" : "low");
    // 防空：雷达开关、常显警戒区、两层包线和覆盖比例
    const radarOn = m.radar ?? true;
    const env = airEnvelope(u, radarOn);
    const st = this.overlay.aaStats.get(m.id);
    const aaHTML = env ? `<div class="aa">
      <div class="aah"><b>防空警戒区</b>
        ${u.radar ? `<label class="chk"><input type="checkbox" data-aa="radar" ${radarOn ? "checked" : ""}/>雷达${u.radar.fixed ? "（需停车）" : ""}</label>` : ""}
        <label class="chk"><input type="checkbox" data-aa="zone" ${m.aaZone ?? isAirDefense(u) ? "checked" : ""}/>常显</label></div>
      <div class="aap">目标离地高度 低空 <input type="number" data-air="low" min="5" max="2000" step="5" value="${this.overlay.air.low}"/> m
        高空 <input type="number" data-air="high" min="5" max="3000" step="10" value="${this.overlay.air.high}"/> m
        <label class="chk"><input type="checkbox" data-air="forest" ${this.overlay.air.forest ? "checked" : ""}/>林地遮挡对空</label></div>
      <table>${(["low", "high"] as const).map((k) => env[k].weapon > 0 ? `<tr><td><span class="dot ${k}"></span>${k === "low" ? "低空" : "高空"}</td>
        <td class="r">射程 ${km(env[k].weapon)}</td><td class="r">探测 ${km(env[k].detect)}</td>
        <td class="r">${st ? `覆盖 <b>${Math.round(st[k] * 100)}%</b>` : ""}</td></tr>` : "").join("")}</table>
      <div class="note">圆锥模型：每个方向越过最高遮挡物形成遮蔽线，线以上全可见。地面颜色 = 目标至少要飞多高才看得见（青 = 贴地可见 → 紫 = 要到高空），
        覆盖 = 射程内、按上面设定的目标高度能被看到的面积比例。拖动时先粗略估算，松手后精确计算。${u.radar ? `雷达倍率：低空 ×${u.radar.w[0]}、高空 ×${u.radar.w[1]}。` : ""}</div>
    </div>` : "";
    card.hidden = false;
    card.innerHTML = `<h3><span class="ms">${unitIcon(u, m.color, 26)}</span>${esc(u.name)}</h3>
      <div class="sub">${NATION_ZH[u.nation] ?? ""} · ${CAT_ZH[u.cat] ?? u.cat} · ${esc(u.role ?? "")} · ${u.cost} 点</div>
      <div class="sub">专精：${u.specs.map(specName).join("、") || "无"}</div>
      <dl>
        <dt>速度</dt><dd>公路 ${u.speed[0]} · 越野 ${u.speed[1]} km/h</dd>
        <dt>隐蔽</dt><dd>${u.stealth}</dd>
        <dt>视野</dt><dd>对地 ${km(u.vision[0])} · 低空 ${km(u.vision[1])} · 高空 ${km(u.vision[2])}</dd>
        ${obs ? `<dt>观察高度</dt><dd>离地 ${obs.eye.toFixed(1)} m${obs.inBuilding ? "（在建筑内，取楼高）" : air ? `（${curAlt === "low" ? "低空" : "高空"}飞行）` : ""}</dd>` : ""}
      </dl>
      <table>${weapons || `<tr><td class="sub">无武器</td></tr>`}</table>
      ${aaHTML}
      <div class="opts">
        <label class="chk"><input type="checkbox" data-opt="rings" ${this.opts.rings ? "checked" : ""}/>射程圈</label>
        <label class="chk"><input type="checkbox" data-opt="viewshed" ${this.opts.viewshed ? "checked" : ""} ${canView ? "" : "disabled"}/>地形视野</label>
        ${inB ? `<label class="chk"><input type="checkbox" data-opt="garrison" ${m.garrison ?? true ? "checked" : ""}/>楼顶观察</label>` : ""}
        ${air ? `<span class="seg"><button data-alt="low" class="${curAlt === "low" ? "on" : ""}">低空</button><button data-alt="high" class="${curAlt === "high" ? "on" : ""}">高空</button></span>` : ""}
        <span class="seg"><button data-rot="1" title="逆时针转 15°（Z）">⟲</button><button data-rot="-1" title="顺时针转 15°（X）">⟳</button></span>
      </div>
      <div class="btns">${colors}<span class="grow"></span><button data-act="del" class="danger">删除</button></div>
      <div class="note">距离为游戏界面值（数据值 × 2）。地形视野：按对地视野距离，计算地形、林地（15 m）、建筑的遮挡，
        目标按离地 2 m 算；步兵在建筑里时观察高度取楼高。不含隐蔽值和侦察加成，只看"视线能不能到"。</div>`;
    card.querySelectorAll<HTMLInputElement>("input[data-opt]").forEach((el) =>
      el.addEventListener("change", () => {
        if (el.dataset.opt === "garrison") return this.store.update(id!, { garrison: el.checked });
        this.opts[el.dataset.opt as "rings" | "viewshed"] = el.checked;
        this.overlay.select(id, this.opts);
        this.renderCard();
      }));
    card.querySelectorAll<HTMLInputElement>("input[data-air]").forEach((el) =>
      el.addEventListener("change", () => {
        const k = el.dataset.air as "low" | "high" | "forest";
        if (k === "forest") this.overlay.setAir({ forest: el.checked });
        else {
          const v = Number(el.value);
          if (v > 0) this.overlay.setAir({ [k]: v });
        }
        this.onAirChange?.(this.overlay.air);
        this.renderCard();
      }));
    card.querySelectorAll<HTMLInputElement>("input[data-aa]").forEach((el) =>
      el.addEventListener("change", () => this.store.update(id!, el.dataset.aa === "radar" ? { radar: el.checked } : { aaZone: el.checked })));
    card.querySelectorAll<HTMLButtonElement>("button[data-alt]").forEach((el) =>
      el.addEventListener("click", () => this.store.update(id!, { alt: el.dataset.alt as "low" | "high" })));
    card.querySelectorAll<HTMLButtonElement>("button[data-rot]").forEach((el) =>
      el.addEventListener("click", () => this.rotate(Number(el.dataset.rot))));
    card.querySelectorAll<HTMLButtonElement>("button[data-color]").forEach((el) =>
      el.addEventListener("click", () => this.store.update(id!, { color: el.dataset.color as MarkColor })));
    card.querySelector<HTMLButtonElement>('[data-act="del"]')!.onclick = () => {
      this.store.remove([id!]);
      this.select(null);
    };
  }
}
