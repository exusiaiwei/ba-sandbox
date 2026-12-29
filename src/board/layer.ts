import { getAppearance } from "../appearance.ts";
import { MAN_ICON_SVG, ROOF_CQC_ICON_SVG, ROOF_EXIT_ICON_SVG } from "../plate-hud.ts";
import { layoutRoof, roofNames } from "./layout.ts";
import type { Piece } from "./renderer.ts";

interface Placed<Id> {
  id: Id;
  el: HTMLElement;
  piece: Piece;
}

export interface RoofMember<Id> extends Placed<Id> {
  selected: boolean;
  color: string;
  men: number;
  maxMen?: number;
  dimmed?: boolean;
  ghost?: boolean;
  firing?: boolean;
  alert?: boolean;
  contested?: boolean;
  leaving?: boolean;
}

interface RoofBadge {
  el: HTMLElement;
  pill: HTMLElement;
  stack: boolean;
  signature: string;
}

const translate = (x: number, y: number) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;

/** 规划与复盘共用的屏幕投影结果。坐标相对于标签层，业务输入不依赖绘制器内部 DOM。 */
export class BoardLayer<Id extends string | number> {
  private projected = new Map<HTMLElement, { item: Placed<Id>; x: number; y: number; stacked: boolean }>();
  private highlighted = new Set<Piece>();
  private badges = new Map<string, RoofBadge>();
  private visible = new Set<string>();
  private ceilings = new Map<number, number>();
  private pinned = new Set<string>();
  private hovered: string | null = null;
  private timer?: number;

  /** 画布上由宿主做拾取时，将指针对应的成员交给同一套驻楼展开逻辑。 */
  hover(key?: string) {
    if (key) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (this.hovered === key) return;
      this.hovered = key;
      this.redraw();
    } else if (this.hovered && this.timer === undefined) {
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        this.hovered = null;
        this.redraw();
      }, 220);
    }
  }

  constructor(private root: HTMLElement, private redraw: () => void) {
    const roofKey = (target: EventTarget | null) =>
      target instanceof Element ? target.closest<HTMLElement>("[data-roof-key]")?.dataset.roofKey : undefined;
    root.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !(e.target instanceof Element) || !e.target.closest("button.roof-pill")) return;
      const key = roofKey(e.target);
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      if (!this.pinned.delete(key)) this.pinned.add(key);
      this.redraw();
    });
    root.addEventListener("pointerover", e => {
      const key = roofKey(e.target);
      if (key) this.hover(key);
    });
    root.addEventListener("pointerout", e => {
      if (!roofKey(e.relatedTarget)) this.hover();
    });
  }

  clear() {
    this.beginFrame();
    for (const badge of this.badges.values()) badge.el.remove();
    this.badges.clear();
    this.highlighted.clear();
    this.pinned.clear();
    this.hovered = null;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  beginFrame() {
    this.projected.clear();
    this.visible.clear();
    this.ceilings.clear();
  }

  endFrame() {
    for (const [key, badge] of this.badges) {
      if (this.visible.has(key)) continue;
      badge.el.remove();
      this.badges.delete(key);
      if (this.hovered === key) this.hovered = null;
    }
  }

  /** 使用浏览器的实际点击对象定位登记的外层节点，内部可换为任意 HTML、SVG 或画布。 */
  target(event: PointerEvent) {
    for (const node of event.composedPath()) {
      if (node === this.root) break;
      if (!(node instanceof HTMLElement)) continue;
      const hit = this.projected.get(node);
      if (hit && !hit.stacked) return hit.item.id;
    }
  }

  inRect(left: number, top: number, right: number, bottom: number) {
    const hit = new Set<Id>();
    for (const { item, x, y } of this.projected.values()) {
      if (x >= left && x <= right && y >= top && y <= bottom) hit.add(item.id);
    }
    return hit;
  }

  highlight(hit: ReadonlySet<Id>) {
    // 框选只更新发生变化的项。平移出画面的棋子也应在松手后撤掉预选高亮。
    const next = new Set<Piece>();
    for (const { item } of this.projected.values()) {
      if (!hit.has(item.id)) continue;
      if (!this.highlighted.has(item.piece)) item.piece.update({ inBox: true });
      next.add(item.piece);
    }
    for (const piece of this.highlighted) if (!next.has(piece)) piece.update({ inBox: false });
    this.highlighted = next;
  }

  has(el: HTMLElement) {
    return this.projected.has(el);
  }

  place(item: Placed<Id>, x: number, y: number, { compact = false, solo = false } = {}) {
    const { el, piece } = item;
    el.style.display = "";
    el.style.transform = translate(x, y);
    if (el.classList.contains("roof-member")) {
      piece.update({ inRow: false });
      el.classList.remove("roof-member", "roof-lead", "roof-stacked", "roof-named", "roof-shared");
      el.style.removeProperty("--roof-name-span");
      el.style.removeProperty("--stack-idx");
      delete el.dataset.roofKey;
    }
    el.classList.toggle("roof-solo", solo);
    const point = piece.measure(compact, solo).selectionPoint;
    this.projected.set(el, { item, x: x + point.x, y: y + point.y, stacked: false });
  }

  placeRoof(key: string, building: number, x: number, y: number, items: RoofMember<Id>[]) {
    const gap = getAppearance().board.gap;
    const stack = items.length >= 3;
    const selected = items.findIndex(it => it.selected);
    if (!stack) this.pinned.delete(key);
    const reveal = this.hovered === key || this.pinned.has(key) || selected >= 0;
    const folded = stack && !reveal;
    const dimmed = items.every(it => it.dimmed);
    // 同楼的几何永远按相同的列宽与行高计算。选中只改高亮，不能重排队伍。
    const geometry = items.map(it => it.piece.measure(false, true));
    const layout = layoutRoof(geometry, 0, folded, gap);
    const names = reveal ? roofNames(layout.slots, items.map(it => it.piece.name)) : undefined;
    // 多组共用一栋楼时，以上一组实际最上沿定位，避免不同高度、展开行数互相覆盖。
    y = Math.min(y, this.ceilings.get(building) ?? Infinity);
    this.ceilings.set(building, y - layout.height - gap);
    const point = geometry[0].selectionPoint;
    for (const slot of layout.slots) {
      const item = items[slot.index];
      const { el, piece } = item;
      const px = x + slot.x, py = y + slot.y;
      const selection = folded ? point : geometry[slot.index].selectionPoint;
      this.projected.set(el, {
        item, x: (folded ? x : px) + selection.x, y: (folded ? y + layout.slots[0].y : py) + selection.y,
        stacked: slot.stack > 0,
      });
      el.classList.toggle("roof-solo", false);
      el.classList.toggle("roof-member", true);
      el.classList.toggle("roof-lead", slot.index === 0);
      el.classList.toggle("roof-stacked", slot.stack > 0);
      if (el.dataset.roofKey !== key) el.dataset.roofKey = key;
      const span = names?.get(slot.index);
      el.classList.toggle("roof-named", span !== undefined);
      el.classList.toggle("roof-shared", !!span);
      if (span) el.style.setProperty("--roof-name-span", span + "px");
      else el.style.removeProperty("--roof-name-span");
      el.style.display = slot.stack > 2 ? "none" : "";
      if (slot.stack > 2) continue;
      el.style.transform = translate(px, py);
      if (slot.stack) el.style.setProperty("--stack-idx", String(slot.stack));
      else el.style.removeProperty("--stack-idx");
      piece.update({
        inRow: true, selected: item.selected, firing: !!item.firing && !slot.stack, compact: false,
        ghost: !!item.ghost, dimmed: folded ? dimmed : !!item.dimmed,
      });
    }
    this.visible.add(key);
    const badge = this.badge(key, stack);
    const { el, pill } = badge;
    el.style.setProperty("--c", items[Math.max(0, selected)].color);
    el.style.setProperty("--roof-lift", (geometry[0].roofLift ?? 0) + "px");
    el.classList.toggle("show-names", reveal);
    el.style.setProperty("--roof-span", `${Math.round(layout.span)}px`);
    el.style.transform = translate(x, y);
    el.classList.toggle("sel", selected >= 0);
    el.classList.toggle("expanded", stack && !folded);
    el.classList.toggle("dim", dimmed);
    el.classList.toggle("unspotted", items.every(it => it.ghost));
    pill.classList.toggle("has-alert", folded && items.some((it, i) => i !== 0 && it.alert));
    const men = items.reduce((sum, it) => sum + it.men, 0);
    const max = items.reduce((sum, it) => sum + (it.maxMen ?? 0), 0);
    const cqc = items.some(it => it.contested);
    const leaving = items.some(it => it.leaving);
    const signature = `${items.length}|${men}|${max}|${cqc}|${leaving}`;
    if (signature === badge.signature) return;
    badge.signature = signature;
    const count = `<b>×${items.length}</b>`;
    el.classList.toggle("contested", cqc);
    const states = (cqc ? '<i class="roof-cqc">' + ROOF_CQC_ICON_SVG + '</i>' : "")
      + (leaving ? '<i class="roof-cqc">' + ROOF_EXIT_ICON_SVG + '</i>' : "");
    pill.innerHTML = states + (men || max ? `${stack ? count + "<i></i>" : ""}<span>${MAN_ICON_SVG}${men}</span>` : count);
    pill.title = `同楼 ${items.length} 队` + (men || max ? ` · 总兵力 ${men}${max ? "/" + max : ""} 人` : "")
      + (stack ? " · 悬停展开，点击固定/收起" : "");
  }

  private badge(key: string, stack: boolean) {
    const old = this.badges.get(key);
    if (old?.stack === stack) return old;
    old?.el.remove();
    const el = document.createElement("div");
    el.className = "rroof";
    const pill = document.createElement(stack ? "button" : "span");
    el.dataset.roofKey = key;
    if (stack) pill.setAttribute("type", "button");
    pill.className = "roof-pill";
    el.appendChild(pill);
    this.root.appendChild(el);
    const badge = { el, pill, stack, signature: "" };
    this.badges.set(key, badge);
    return badge;
  }
}
