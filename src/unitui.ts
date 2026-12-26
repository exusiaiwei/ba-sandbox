// 单位库面板、单位卡片、单位图标的拖动与选择。
import { formatDist, VIEWSHED_PRESETS, type Overlay, type ViewshedPreset } from "./overlay";
import { COLORS } from "./mark-colors.ts";
import type { Mark, MarkColor } from "./scene-contract.ts";
import type { EditorSession } from "./editor-session";
import type { Tools } from "./tools";
import { unitIcon } from "./icons";
import { CAT_ORDER, CAT_ZH, eyeHeight, hasCustomMods, NATION_ZH, specName, type UnitCatalog, type UnitDef } from "./units";
import { altitudeOf } from "./minis";
import type { BuildingHit } from "./scenery";
import { UI_ICONS } from "./ui-icons";
import { statIconSvg } from "./game-icons";
import type { View } from "./view";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export class UnitUI {
  private catalog!: UnitCatalog;
  private pending: number | null = null;
  private continuous = false;
  private opts: { rings: boolean; viewshed: boolean; preset: ViewshedPreset } = { rings: true, viewshed: true, preset: "dual" };
  private drag: { id: string; moved: boolean; dragId: string } | null = null;
  garrisonInfo: ((m: Mark) => BuildingHit | null) | null = null;
  /** 待放单位变化时通知主程序同步输入状态 */
  onPendingChange: (() => void) | null = null;
  /** 单次放完单位后退出放置工具（或关闭面板） */
  onExit: (() => void) | null = null;
  onRoute?: () => void;

  constructor(private view: View, private overlay: Overlay, private editor: EditorSession, private tools: Tools, private slug: () => string) {}

  init(catalog: UnitCatalog) {
    this.catalog = catalog;
    $("unitVersion").textContent = catalog.gameVersion;
    const haveCats = new Set(this.catalog.units.map((u) => u.cat));
    for (const c of CAT_ORDER) {
      if (!haveCats.has(c)) continue;
      const o = document.createElement("option");
      o.value = c;
      o.textContent = CAT_ZH[c] ?? c;
      $("unitCat").appendChild(o);
    }
    this.fillSpecs();
    $("unitNation").addEventListener("input", () => this.fillSpecs());
    for (const id of ["unitSearch", "unitNation", "unitCat", "unitSpec"]) $(id).addEventListener("input", () => this.renderList());
    $<HTMLInputElement>("unitCont").addEventListener("change", (e) => {
      this.continuous = (e.target as HTMLInputElement).checked;
      this.updateHint();
    });
    $("unitClose").addEventListener("click", () => {
      this.clearPending();
      this.onExit?.();
    });
    this.renderList();
    $("unitList").addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".uitem");
      if (!el) return;
      const id = Number(el.dataset.id);
      this.setPending(this.pending === id ? null : id);
    });

    // 单位图标：按下即选中，拖动移位；橡皮工具下点击删除
    $("labels").addEventListener("pointerdown", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".lbl.unit");
      if (this.editor.inReplay || !el || e.button !== 0 || el.classList.contains("preview")) return;
      e.preventDefault();
      e.stopPropagation();
      const id = el.dataset.id!;
      if (this.tools.tool === "eraser") return this.editor.remove([id]);
      this.select(id);
      // 选中会重绘图标，按下的元素随即被替换，所以拖动期间监听 window 而不是元素
      this.drag = { id, moved: false, dragId: crypto.randomUUID() };
    });
    addEventListener("pointermove", (e) => {
      if (!this.drag) return;
      const r = this.view.canvas.getBoundingClientRect();
      const p = this.view.pick(e.clientX - r.left, e.clientY - r.top);
      if (!p || !this.view.hf?.inside(...p)) return;
      if (!this.drag.moved) {
        this.drag.moved = true;
        this.overlay.select(this.drag.id, { ...this.opts, dragging: true });
      }
      const m = this.editor.get(this.drag.id);
      if (m?.unitId === undefined) return;
      const q = this.snapById(m.unitId, p);
      // 同一次按下到松开只占一个撤销步骤
      this.editor.update(this.drag.id, { pts: [[Math.round(q.p[0] * 10) / 10, Math.round(q.p[1] * 10) / 10]], roof: q.roof }, this.drag.dragId);
    });
    const end = () => {
      const d = this.drag;
      this.drag = null;
      if (d?.moved && this.overlay.selectedId === d.id) {
        this.overlay.select(d.id, { ...this.opts, dragging: false });
      }
    };
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);

    // 平移模式（或单位面板未选待放单位时）在空白处左键单击取消选择
    let down: [number, number] | null = null;
    this.view.canvas.addEventListener("pointerdown", (e) => {
      const idle = this.tools.tool === "pan" || (this.tools.tool === "unit" && this.pending === null);
      down = !this.editor.inReplay && e.button === 0 && !e.defaultPrevented && idle ? [e.clientX, e.clientY] : null;
    });
    this.view.canvas.addEventListener("pointerup", (e) => {
      if (down && e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this.select(null);
      down = null;
    });
    this.editor.onTargetChange(() => {
      this.drag = null;
      down = null;
      this.clearPending();
      if (this.overlay.selectedId) this.overlay.select(null);
      this.renderCard();
    });
    this.editor.onChange(() => this.renderCard());
  }

  /** 选中单位转 15°：dir = 1 逆时针，-1 顺时针 */
  rotate(dir: number) {
    const id = this.overlay.selectedId;
    const m = id ? this.editor.get(id) : undefined;
    if (!m || m.type !== "unit") return false;
    this.editor.update(id!, { yaw: (m.yaw ?? 0) + (dir * Math.PI) / 12 });
    return true;
  }

  /** 删除当前选中的单位 */
  deleteSelected() {
    const id = this.overlay.selectedId;
    const m = id ? this.editor.get(id) : undefined;
    if (!m || m.type !== "unit") return false;
    this.editor.remove([id!]);
    this.select(null);
    return true;
  }

  /** 复制当前选中的单位到附近 */
  duplicateSelected(author: string) {
    if (!this.editor.writable || this.editor.inReplay) return false;
    const id = this.overlay.selectedId;
    const m = id ? this.editor.get(id) : undefined;
    const u = m && this.catalog.unitDef(m.unitId);
    if (!m || m.type !== "unit" || !u) return false;
    const off = Math.max(15, Math.round(this.view.metersPerPixel() * 24));
    const raw: [number, number] = [m.pts[0][0] + off, m.pts[0][1] + off];
    const hf = this.view.hf;
    if (!hf) return false;
    if (!hf.inside(...raw)) {
      raw[0] = Math.max(0, m.pts[0][0] - off);
      raw[1] = Math.max(0, m.pts[0][1] - off);
    }
    const q = this.snapById(u.id, raw);
    const copy = this.editor.add({
      map: m.map, type: "unit", color: m.color,
      pts: [[Math.round(q.p[0] * 10) / 10, Math.round(q.p[1] * 10) / 10]],
      unitId: m.unitId, mods: m.mods ? { ...m.mods } : undefined,
      yaw: m.yaw, alt: m.alt, garrison: m.garrison, roof: q.roof, by: author,
    });
    this.select(copy.id);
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

  setPending(id: number | null) {
    if (this.pending === id || (id !== null && this.editor.inReplay)) return;
    this.pending = id;
    this.renderList();
    this.updateHint();
    this.onPendingChange?.();
  }

  clearPending() {
    this.setPending(null);
  }

  private updateHint() {
    const u = this.pending !== null ? this.catalog.unitDef(this.pending) : undefined;
    if (u) {
      $("unitHint").textContent = this.continuous
        ? `连续放置 ${u.name}（右键或 Esc 结束）`
        : `点击地图放置 ${u.name}（按住 Alt 可连放，右键/Esc 取消）`;
    } else {
      $("unitHint").textContent = "点选一个单位后在地图上放置（放完自动退出）";
    }
  }

  snapById(uid: number, p: [number, number]): { p: [number, number]; roof?: number } {
    return this.editor.planning.query({ type: "snap", unitId: uid, point: p });
  }

  placed(id: string, keepByKey: boolean) {
    this.select(id);
    if (!this.continuous && !keepByKey) {
      this.clearPending();
      this.onExit?.();
    }
  }

  setPanel(on: boolean) {
    $("unitPanel").hidden = !on;
  }

  select(id: string | null) {
    this.overlay.select(id, this.opts);
    this.overlay.setMarks(this.editor.forMap(this.slug()));
    this.renderCard();
  }

  /** 专精下拉框只列当前国家的专精 */
  private fillSpecs() {
    const nation = $<HTMLSelectElement>("unitNation").value;
    const sel = $<HTMLSelectElement>("unitSpec"), cur = sel.value;
    sel.innerHTML = `<option value="">全部专精</option>` + this.catalog.specs.filter((s) => !nation || s.nation === nation)
      .map((s) => `<option value="${s.id}">${NATION_ZH[s.nation]} · ${esc(specName(s.id, this.catalog.specs))}</option>`).join("");
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }

  private specLine(u: UnitDef) {
    return u.specs.map(id => specName(id, this.catalog.specs)).join(" / ");
  }

  private renderList() {
    const q = $<HTMLInputElement>("unitSearch").value.trim().toLowerCase();
    const nation = $<HTMLSelectElement>("unitNation").value, cat = $<HTMLSelectElement>("unitCat").value;
    const spec = Number($<HTMLSelectElement>("unitSpec").value) || 0;
    const rows = this.catalog.units.filter((u) => !u.hidden && (!nation || u.nation === nation) && (!cat || u.cat === cat) && (!spec || u.specs.includes(spec))
      && (!q || u.name.toLowerCase().includes(q) || (u.baseName?.toLowerCase().includes(q) ?? false)));
    $("unitList").innerHTML = rows
      .map((u) => `<div class="uitem${u.id === this.pending ? " on" : ""}" data-id="${u.id}">
        <span class="g">${unitIcon(u, "own", 18)}</span>
        <span>${esc(u.name)}<small>${NATION_ZH[u.nation] ?? ""} · ${CAT_ZH[u.cat] ?? u.cat} · ${esc(this.specLine(u))}</small></span>
        <span class="c">${u.cost}</span></div>`)
      .join("");
  }

  private lastCardId: string | null = null;

  syncCardPermissions() {
    const blocked = !this.editor.writable;
    $("unitCard").querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>(
      'select[data-mod], input[data-opt="garrison"], button[data-alt], button[data-rot], button[data-color], button[data-act]:not([data-act="close"])',
    ).forEach(control => { control.disabled = blocked; });
  }

  private renderCard() {
    const card = $("unitCard");
    const id = this.overlay.selectedId;
    const m = id ? this.editor.get(id) : undefined;
    const base = m && this.catalog.unitDef(m.unitId);
    if (!m || !base) {
      card.hidden = true;
      this.lastCardId = null;
      return;
    }
    const prevScroll = this.lastCardId === id ? card.scrollTop : 0;
    this.lastCardId = id;
    const u = this.editor.planning.query({ type: "unit", id: m.id });
    const modded = hasCustomMods(base, m.mods);
    const km = (v: number) => (v > 0 ? formatDist(v) : "—");
    const weapons = u.weapons
      .map((w) => {
        const air = Math.max(w.r[1], w.r[2]);
        return `<tr><td>${esc(w.n)}<br><span class="sub">${esc(w.a ?? "")}${w.g ? " · 制导" : ""}${w.at ? " · 攻顶" : ""}${w.pen ? ` · 穿深&nbsp;${w.pen}` : ""}</span></td>
          <td class="r">${w.r[0] ? `对地 ${km(w.r[0])}` : ""}${air ? `<br>对空 ${km(air)}` : ""}${w.min ? `<br>最小 ${km(w.min)}` : ""}</td></tr>`;
      })
      .join("");
    const colors = (Object.keys(COLORS) as MarkColor[])
      .map((c) => `<button class="swatch${m.color === c ? " on" : ""}" data-color="${c}" title="${COLORS[c].name}"><i style="background:${COLORS[c].hex}"></i></button>`)
      .join("");
    const canView = eyeHeight(u) !== null;
    const air = altitudeOf(u, m, this.view.hf);
    const heli = u.type === "Helicopter";
    const bld = u.type === "Infantry" ? (this.garrisonInfo?.(m) ?? null) : null;
    const gEye = bld ? (bld.canEnterNow ? bld.eye : 0) : (m.roof && m.roof > 2 ? m.roof : 0);
    const demolishedWreck = u.type === "Infantry" && !!bld && bld.destroyed && !bld.canEnterNow;
    // 固定翼仅展示预设高度，不参与规划通视。
    const obs = u.type === "Plane" ? { eye: air, inBuilding: false }
      : this.editor.planning.query({ type: "observer", id: m.id });
    const inB = u.type === "Infantry" && gEye > 0;
    const curAlt = m.alt ?? (u.type === "Plane" ? "high" : "low");
    const presetInfo = VIEWSHED_PRESETS.find((p) => p.id === this.opts.preset) ?? VIEWSHED_PRESETS[0];
    const presetOpts = VIEWSHED_PRESETS
      .map((p) => `<option value="${p.id}"${this.opts.preset === p.id ? " selected" : ""}>${esc(p.label)}</option>`)
      .join("");
    let eyeNote = "";
    if (obs?.inBuilding && bld) {
      if (bld.destroyed) {
        const dropTxt = Math.abs(bld.intactEye - bld.ruinEye) >= 0.5 ? `，原 ${bld.intactEye.toFixed(1)} m` : "";
        eyeNote = `（残骸内${dropTxt}${bld.cap ? ` · 容量 ${bld.cap}` : ""}）`;
      } else {
        eyeNote = `（驻楼，楼高 ${bld.intactH.toFixed(1)} m${bld.cap ? ` · 容量 ${bld.cap}` : ""}）`;
      }
    } else if (obs?.inBuilding) {
      eyeNote = "（驻楼观察）";
    } else if (demolishedWreck) {
      eyeNote = "（所在建筑彻底塌毁，已降回地面）";
    } else if (heli) {
      eyeNote = `（${curAlt === "low" ? "降高" : "升高"} · 飞行高度 ${air.toFixed(1)} m）`;
    } else if (air) {
      eyeNote = `（${curAlt === "low" ? "低空" : "高空"}飞行）`;
    }
    const airVis = u.vision[1] > 0 || u.vision[2] > 0
      ? `<small>空 ${km(u.vision[1])}/${km(u.vision[2])}</small>`
      : "";
    const eyeClass = bld?.destroyed ? "uc-eye ruined" : "uc-eye";
    const costTxt = u.cost !== base.cost ? `<b class="uc-cost-mod">${u.cost}</b>` : `${u.cost}`;
    const armHtml = u.arm || u.ab?.length
      ? `<div class="uc-armor">${u.arm ? `<span class="arm-v"><span>HP <b>${u.arm[0]}</b></span>${u.arm[1] || u.arm[2] ? `<span class="arm-face">${statIconSvg("kineticArmor", 10)}<b>${u.arm[1]}</b>/${statIconSvg("heatArmor", 10)}<b>${u.arm[2]}</b></span>` : ""}</span>` : ""}${u.ab?.length ? `<span class="uc-abs">${u.ab.map((t) => `<i class="uc-ab">${esc(t)}</i>`).join("")}</span>` : ""}</div>`
      : "";
    const modsHtml = base.mods?.length
      ? `<div class="uc-mods">
          <div class="uc-mod-head">
            <span>改装配置</span>
            ${modded ? `<button type="button" class="uc-mod-reset" data-act="resetMods">重置</button>` : ""}
          </div>
          ${base.mods.map((mod) => {
            const curOpt = m.mods?.[mod.id] ?? mod.def;
            const changed = curOpt !== mod.def;
            const optsHtml = mod.opts
              .map((o) => `<option value="${o.id}"${o.id === curOpt ? " selected" : ""}>${esc(o.n)}${o.c > 0 ? ` (+${o.c})` : ""}</option>`)
              .join("");
            return `<label class="uc-mod-row"><span>${esc(mod.slot)}</span><select data-mod="${mod.id}" class="${changed ? "changed" : ""}">${optsHtml}</select></label>`;
          }).join("")}
        </div>`
      : "";

    const eyeNoteClean = eyeNote.replace(/^（|）$/g, "");
    const visionNote = `${presetInfo.desc}。两点相距 90 m 以内免穿林衰减，更远时沿整条视线累计林厚，超过 42 m 后衰减递增。${inB ? "驻楼观察高度取自建筑数据，楼塌后随之降低。" : ""}`;
    const specLine = this.specLine(u);

    card.hidden = false;
    card.innerHTML = `<div class="uc-head">
        <span class="ms">${unitIcon(u, m.color, 18)}</span>
        <div class="uc-title">
          <div class="uc-title-top"><h3>${esc(u.name)}</h3><span class="uc-cost-pill">${costTxt} 点</span></div>
          <div class="sub" title="${esc(specLine)}">${NATION_ZH[u.nation] ?? ""} · ${CAT_ZH[u.cat] ?? u.cat}${specLine ? ` · ${esc(specLine)}` : ""}</div>
        </div>
        <button type="button" class="icon uc-close" data-act="close" aria-label="关闭卡片" title="关闭（Esc）">${UI_ICONS.close}</button>
      </div>
      <div class="uc-stats uc-stats-4">
        <div class="uc-stat"><span>机动</span><b>${u.speed[0]}/${u.speed[1]}</b><small>公/野</small></div>
        <div class="uc-stat"><span>隐蔽</span><b>${u.stealth}</b>${air ? "" : "<small>林楼×2</small>"}</div>
        <div class="uc-stat"><span>视野</span><b>${km(u.vision[0])}</b>${airVis}</div>
        <div class="uc-stat${bld?.destroyed ? " ruined" : ""}"><span>眼高</span><b>${obs ? `${obs.eye.toFixed(1)}m` : "—"}</b>${obs?.inBuilding ? `<small>${bld?.destroyed ? "残骸" : "驻楼"}</small>` : air ? `<small>${curAlt === "low" ? "低空" : "高空"}</small>` : "<small>地面</small>"}</div>
      </div>
      ${eyeNoteClean ? `<div class="${eyeClass} uc-eye-slim"><span class="eye-note">${esc(eyeNoteClean)}</span></div>` : ""}
      ${armHtml}
      ${modsHtml}
      <div class="uc-sec"><table class="uc-wpn-tbl">${weapons || `<tr><td class="sub">无武器</td></tr>`}</table></div>
      <div class="uc-foot">
        <div class="opts">
          <label class="chk"><input type="checkbox" data-opt="rings" ${this.opts.rings ? "checked" : ""}/>射程圈</label>
          <label class="chk"><input type="checkbox" data-opt="viewshed" ${this.opts.viewshed ? "checked" : ""} ${canView ? "" : "disabled"}/>视野</label>
          ${inB ? `<label class="chk"><input type="checkbox" data-opt="garrison" ${m.garrison ?? true ? "checked" : ""}/>${bld?.destroyed ? "残骸" : "驻楼"}</label>` : ""}
          ${air ? `<span class="seg"><button type="button" data-alt="low" class="${curAlt === "low" ? "on" : ""}">${heli ? "降高" : "低空"}</button><button type="button" data-alt="high" class="${curAlt === "high" ? "on" : ""}">${heli ? "升高" : "高空"}</button></span>` : ""}
          <span class="seg uc-rot-seg"><button type="button" data-rot="1" aria-label="逆时针转向" title="逆时针转 15°（Z）">${UI_ICONS.rotateCcw}</button><button type="button" data-rot="-1" aria-label="顺时针转向" title="顺时针转 15°（X）">${UI_ICONS.rotateCw}</button></span>
        </div>
        ${canView && this.opts.viewshed ? `<div class="vsrow"><span>目标</span><select data-opt="preset">${presetOpts}</select><span class="uc-tip-q" title="${esc(visionNote)}" tabindex="0" aria-label="视野说明">?</span></div>` : ""}
        <div class="btns">${colors}<span class="grow"></span><button type="button" data-act="dup" title="复制（Ctrl+D）">${UI_ICONS.copy}复制</button><button type="button" data-act="del" class="danger" title="删除（Delete）">${UI_ICONS.trash}删除</button></div>
      </div>`;
    card.querySelector<HTMLButtonElement>('[data-act="close"]')?.addEventListener("click", () => this.select(null));
    card.querySelector<HTMLButtonElement>('[data-act="resetMods"]')?.addEventListener("click", () => {
      this.editor.update(id!, { mods: undefined });
    });
    card.querySelectorAll<HTMLSelectElement>("select[data-mod]").forEach((sel) => {
      sel.addEventListener("change", () => {
        const modId = Number(sel.dataset.mod);
        const optId = Number(sel.value);
        const modDef = base.mods?.find((x) => x.id === modId);
        const next: Record<number, number> = { ...(m.mods ?? {}) };
        if (modDef && optId === modDef.def) delete next[modId];
        else next[modId] = optId;
        this.editor.update(id!, { mods: Object.keys(next).length ? next : undefined });
      });
    });
    card.querySelectorAll<HTMLInputElement>("input[data-opt]").forEach((el) =>
      el.addEventListener("change", () => {
        if (el.dataset.opt === "garrison") return this.editor.update(id!, { garrison: el.checked });
        this.opts[el.dataset.opt as "rings" | "viewshed"] = el.checked;
        this.overlay.select(id, this.opts);
        this.renderCard();
      }));
    card.querySelector<HTMLSelectElement>('select[data-opt="preset"]')?.addEventListener("change", (e) => {
      this.opts.preset = (e.target as HTMLSelectElement).value as ViewshedPreset;
      this.overlay.select(id, this.opts);
      this.renderCard();
    });
    card.querySelectorAll<HTMLButtonElement>("button[data-alt]").forEach((el) =>
      el.addEventListener("click", () => this.editor.update(id!, { alt: el.dataset.alt as "low" | "high" })));
    card.querySelectorAll<HTMLButtonElement>("button[data-rot]").forEach((el) =>
      el.addEventListener("click", () => this.rotate(Number(el.dataset.rot))));
    card.querySelectorAll<HTMLButtonElement>("button[data-color]").forEach((el) =>
      el.addEventListener("click", () => this.editor.update(id!, { color: el.dataset.color as MarkColor })));
    card.querySelector<HTMLButtonElement>('[data-act="dup"]')!.onclick = () => this.duplicateSelected(m.by ?? "我");
    card.querySelector<HTMLButtonElement>('[data-act="del"]')!.onclick = () => this.deleteSelected();
    this.syncCardPermissions();
    if (prevScroll > 0) card.scrollTop = prevScroll;
  }
}
