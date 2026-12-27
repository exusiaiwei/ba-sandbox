import { getAppearance, miniature } from "../appearance.ts";
import {
  applyPlateStatus, BRASS_CLASP_SVG, buildPlateInnerHtml, ensurePlateDefs,
  type PlateStatusCache, type TacticalFlankState,
} from "../plate-hud.ts";
import { classicGeometry, sideGeometry, type BoardStyle, type PieceGeometry, type PieceMode } from "./piece-geometry.ts";

export type { PieceGeometry } from "./piece-geometry.ts";

export interface PieceContent {
  mode: PieceMode;
  /** 由宿主的图标解析器生成。名称和包字段不得作为 HTML 传入。 */
  icon: string;
  name: string;
  enterBuilding?: boolean;
}

/** 每次只传变化的字段，允许已选、框选、开火、淡出等状态同时出现。 */
export interface PieceState {
  /** 仅影响剪影和软影，不参与测量、投影、驻楼布局和点击。 */
  lift?: number;
  selected?: boolean;
  inBox?: boolean;
  preview?: boolean;
  ghost?: boolean;
  dimmed?: boolean;
  firing?: boolean;
  compact?: boolean;
  inRow?: boolean;
  hpPct?: number;
  stressPct?: number;
  crit?: number;
  flank?: TacticalFlankState;
}

export interface Piece {
  readonly name: string;
  measure(compact?: boolean, inRow?: boolean): PieceGeometry;
  update(state: Readonly<PieceState>): void;
  /** 归还宿主。位置、对象标识及同楼关系由调用方维护。 */
  dispose(): void;
}

type Renderer = (host: HTMLElement, data: Readonly<PieceContent>, style: BoardStyle) => Piece;

const classes = {
  selected: "sel", inBox: "in-box", preview: "preview", ghost: "unspotted",
  dimmed: "dim", firing: "fire", compact: "compact",
} as const;
const flags = Object.keys(classes) as (keyof typeof classes)[];

/** 两套 DOM 绘制器共享战术图标与状态增量缓存。其余绘制器只需实现 Piece。 */
function bindStatus(el: HTMLElement, name: string, full: PieceGeometry, compact: PieceGeometry,
  measureRow: (compact: boolean) => PieceGeometry): Piece {
  let row: PieceGeometry | undefined, rowCompact: PieceGeometry | undefined;
  let inRow = false;
  function setRow(active: boolean) {
    if (inRow === active) return;
    inRow = active;
    // 远景暂时隐藏名称，悬停显示时仍需使用相同宽度。
    const label = active ? (row ??= measureRow(false)).nameBounds : undefined;
    if (label) el.style.setProperty("--roof-name-width", label.width + "px");
    else el.style.removeProperty("--roof-name-width");
    el.classList.toggle("roof-tight", !!label && (full.nameBounds?.width ?? 0) > label.width);
  }
  const cache: PlateStatusCache = {
    hpBucket: 100, stressTier: 0, crit: 0, flankBits: 0,
    critsEl: el.querySelector(".mc-crits"),
    flankLEl: el.querySelector(".mc-flank-l"),
    flankREl: el.querySelector(".mc-flank-r"),
  };
  const flagsSet: PieceState = {};
  let hp = 100, stress = 0, crit = 0;
  let lift = 0;
  let flank: TacticalFlankState | undefined;
  let disposed = false;
  return {
    name,
    measure(short = flagsSet.compact, together = false) {
      if (!together) return short ? compact : full;
      if (short) return rowCompact ??= measureRow(true);
      return row ??= measureRow(false);
    },
    update(state) {
      if (disposed) return;
      if (state.lift !== undefined && state.lift !== lift) {
        lift = state.lift;
        if (lift) el.style.setProperty("--piece-rise", lift.toFixed(4));
        else el.style.removeProperty("--piece-rise");
        el.classList.toggle("piece-moving", !!lift);
      }
      if (state.inRow !== undefined) setRow(state.inRow);
      for (const key of flags) {
        const value = state[key];
        if (value === undefined || flagsSet[key] === value) continue;
        flagsSet[key] = value;
        el.classList.toggle(classes[key], value);
      }
      if (state.hpPct === undefined && state.stressPct === undefined && state.crit === undefined && state.flank === undefined) return;
      hp = state.hpPct ?? hp;
      stress = state.stressPct ?? stress;
      crit = state.crit ?? crit;
      flank = state.flank ?? flank;
      applyPlateStatus(el, hp, stress, crit, cache, true, flank);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      setRow(false);
      el.classList.remove("piece-moving");
      el.style.removeProperty("--piece-rise");
      el.replaceChildren();
      el.classList.remove(...Object.values(classes), "piece-side", "has-hp", "has-parts", "pressured", "critical-stress");
      for (const prop of ["--life", "--health", "--pressure", "--piece-name-width", "--piece-metal", "--piece-scale", "--piece-w", "--piece-hit-height"]) {
        el.style.removeProperty(prop);
      }
    },
  };
}

function fillName(el: HTMLElement, data: Readonly<PieceContent>, badgeHost?: HTMLElement) {
  const label = el.querySelector<HTMLElement>(".nm")!;
  label.textContent = data.name;
  if (data.enterBuilding) {
    const tag = document.createElement("small");
    tag.className = "roof";
    tag.textContent = "进楼";
    (badgeHost ?? label).appendChild(tag);
  }
}

const classic: Renderer = (el, data, style) => {
  ensurePlateDefs();
  el.innerHTML = buildPlateInnerHtml(data.icon, "");
  fillName(el, data);
  if (style.accent !== miniature.board.accent) el.style.setProperty("--piece-metal", style.accent);
  if (style.maxWidth !== miniature.board.maxWidth) el.style.setProperty("--piece-name-width", style.maxWidth - 4 + "px");
  // 读取宿主提供的原始尺寸，不在框选或动画过程中触发布局读取。
  const icon = el.querySelector<HTMLElement | SVGElement>(".ms > :first-child");
  const iconHeight = parseFloat(icon?.style.height || icon?.getAttribute("height") || "0");
  const metrics = { name: data.name, mode: data.mode, maxWidth: style.maxWidth, iconHeight };
  return bindStatus(el, data.name, classicGeometry(metrics, false), classicGeometry(metrics, true),
    compact => classicGeometry(metrics, compact, true));
};

const side: Renderer = (el, data, style) => {
  el.classList.add("piece-side");
  el.innerHTML = `<span class="mh-stress-back" aria-hidden="true"></span>
    <span class="ms">${data.icon}</span>
    <span class="side-frame" aria-hidden="true">
      ${BRASS_CLASP_SVG}
      <span class="mh-hp"><i class="mh-hp-fill"></i></span>
    </span>
    <span class="mc-crits"></span><span class="mc-flank-l"></span><span class="mc-flank-r"></span>
    <span class="nm"></span>`;
  fillName(el, data, el);
  const metrics = { name: data.name, mode: data.mode, maxWidth: style.maxWidth, iconHeight: 0 };
  const full = sideGeometry(metrics, false);
  el.style.setProperty("--piece-metal", style.accent);
  el.style.setProperty("--piece-name-width", full.hits[1].width + "px");
  el.style.setProperty("--piece-w", full.hits[0].width + "px");
  el.style.setProperty("--piece-hit-height", full.hits[0].height + "px");
  el.style.setProperty("--piece-scale", String(full.hits[0].width / (data.mode === "plan" ? 54 : 44)));
  return bindStatus(el, data.name, full, sideGeometry(metrics, true), compact => sideGeometry(metrics, compact, true));
};

const renderers: Record<BoardStyle["renderer"], Renderer> = { classic, side };

export function createPiece(el: HTMLElement, data: Readonly<PieceContent>, style = getAppearance().board): Piece {
  return renderers[style.renderer](el, data, style);
}
