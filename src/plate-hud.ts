// 珐琅微缩兵棋状态标牌共享渲染层（回放模式实时状态 & 后续规划沙盘共用）
import { unpackCrit, type CritLevel, type DepletionTier, type IfvSupplyTier } from "./replay";

export const CRIT_NAMES = ["火控", "装填", "观瞄", "机动"] as const;

// 无盾微缩精雕 16×16 军工线稿部件图标（严格沿原版 V 弧序：火控 / 装填 / 观瞄 / 机动）
const CRIT_ICONS: readonly [string, string, string, string][] = [
  [
    "火控",
    "aim",
    `M8 3.2a4.8 4.8 0 1 0 .01 0M8 1v2.8M8 12.2V15M1 8h2.8M12.2 8H15`,
    `M8 7.3a.7.7 0 1 0 .01 0`,
  ],
  [
    "装填",
    "load",
    `M13.2 2.8c-1.8.2-3.4.9-4.7 2.2L4.2 9.3l2.5 2.5 4.3-4.3c1.3-1.3 2-2.9 2.2-4.7ZM3 10.5l2.5 2.5`,
    `M12.6 3.4c-1.4.2-2.7.8-3.8 1.9L5 9.1l1.9 1.9 3.8-3.8c1.1-1.1 1.7-2.4 1.9-3.8Z`,
  ],
  [
    "观瞄",
    "opt",
    `M4.7 10.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2ZM11.3 10.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2ZM6.8 6.4h2.4M7.3 8.4h1.4`,
    `M4.7 8.8a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8ZM11.3 8.8a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Z`,
  ],
  [
    "机动",
    "mob",
    `M6.9 2.6L9.1 2.6L9.3 4.5L10.4 5.2L12.1 4.3L13.2 6.3L11.6 7.4L11.6 8.6L13.2 9.7L12.1 11.7L10.4 10.8L9.3 11.5L9.1 13.4L6.9 13.4L6.7 11.5L5.6 10.8L3.9 11.7L2.8 9.7L4.4 8.6L4.4 7.4L2.8 6.3L3.9 4.3L5.6 5.2L6.7 4.5ZM8 6.3a1.7 1.7 0 1 0 .01 0`,
    `M6.9 2.6L9.1 2.6L9.3 4.5L10.4 5.2L12.1 4.3L13.2 6.3L11.6 7.4L11.6 8.6L13.2 9.7L12.1 11.7L10.4 10.8L9.3 11.5L9.1 13.4L6.9 13.4L6.7 11.5L5.6 10.8L3.9 11.7L2.8 9.7L4.4 8.6L4.4 7.4L2.8 6.3L3.9 4.3L5.6 5.2L6.7 4.5ZM8 6.3a1.7 1.7 0 1 1-.01 0Z`,
  ],
];

const BRASS_DEFS_SVG = `<svg id="ba-plate-defs" width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">
  <defs>
    <linearGradient id="ba-brass" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#fff6d6"/>
      <stop offset="52%" stop-color="#f0c786"/>
      <stop offset="100%" stop-color="#b58742"/>
    </linearGradient>
  </defs>
</svg>`;

export const BRASS_CLASP_SVG = `<svg class="mh-clasp" viewBox="0 0 64 36" fill="none" aria-hidden="true">
  <g stroke="#080b0a" stroke-width="3.2" stroke-linecap="square" stroke-linejoin="miter">
    <path d="M2 11V5.2L5.2 2H11M53 2H58.8L62 5.2V11M2 25V30.8L5.2 34H11M53 34H58.8L62 30.8V25"/>
  </g>
  <g stroke="url(#ba-brass)" stroke-width="1.45" stroke-linecap="square" stroke-linejoin="miter">
    <path d="M2 11V5.2L5.2 2H11M53 2H58.8L62 5.2V11M2 25V30.8L5.2 34H11M53 34H58.8L62 30.8V25"/>
  </g>
  <path d="M16 2h32M16 34h32" stroke="#f0c786" stroke-opacity=".28" stroke-width=".85"/>
  <path d="M32 .5 34 2 32 3.5 30 2Z" fill="#fff3ca" stroke="#080b0a" stroke-width=".7"/>
</svg>`;

export const MAN_ICON_SVG = `<svg viewBox="0 0 10 10" width="8" height="8" fill="currentColor" aria-hidden="true"><circle cx="5" cy="2.6" r="1.7"/><path d="M2 9.2c.2-2 1.4-3 3-3s2.8 1 3 3Z"/></svg>`;

/** 挂载一次共享黄铜渐变 defs，避免所有单位重复声明同一 SVG ID */
export function ensurePlateDefs() {
  if (typeof document === "undefined" || document.getElementById("ba-plate-defs")) return;
  document.body.insertAdjacentHTML("beforeend", BRASS_DEFS_SVG);
}

/** 构造标牌静态骨架（每单位入对象池时仅拼装一次） */
export function buildPlateInnerHtml(iconHtml: string, nameHtml: string): string {
  return `<span class="mh-stress-back" aria-hidden="true"></span><span class="ms">${iconHtml}</span><span class="mini-hud" aria-hidden="true"><span class="mh-hp"><i class="mh-hp-fill"></i></span>${BRASS_CLASP_SVG}<span class="mc-flank-l"></span><span class="mc-flank-r"></span><span class="mc-crits"></span></span><span class="nm">${nameHtml}</span>`;
}

// 左翼：林中隐蔽微雕冷翠松树（地面单位在林中且未进楼时显现）
const FOREST_ICON_HTML = `<span class="mc-tac mc-forest" title="林中隐蔽（×2）">
  <svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M8 2.2L4.6 7.4H6.5L3.8 11.7H12.2L9.5 7.4H11.4Z" fill="currentColor" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
    <path d="M8 11.7V14.3" stroke="#080c0a" stroke-width="3"/>
    <path d="M8 11.7V14.3" stroke="currentColor" stroke-width="1.4"/>
  </svg>
</span>`;

// 右翼：步战车随车步兵补给小包（1 绿充足 / 2 黄快吃完 / 3 红斜杠吃空）
function renderSupplyIconHtml(tier: IfvSupplyTier): string {
  if (!tier) return "";
  const title = tier === 1 ? "随车步兵补给充足" : tier === 2 ? "随车步兵补给偏低" : "随车步兵补给已空";
  const body = `M3.4 5.8h9.2a1.2 1.2 0 0 1 1.2 1.2v5.2a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V7a1.2 1.2 0 0 1 1.2-1.2Z`;
  const handle = `M6 5.8V4.3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5`;
  const seam = `M2.6 8.6h10.8M7.2 8.6v1.6h1.6V8.6`;
  const slash = tier === 3
    ? `<path d="M2.6 13.4L13.4 2.6" stroke="#080c0a" stroke-width="3.2"/><path d="M2.6 13.4L13.4 2.6" stroke="currentColor" stroke-width="1.45"/>`
    : "";
  return `<span class="mc-tac mc-supply sup-${tier}" title="${title}">
    <svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="${handle}" stroke="#080c0a" stroke-width="3"/>
      <path d="${handle}" stroke="currentColor" stroke-width="1.35"/>
      <path d="${body}" fill="${tier === 3 ? "#131715" : "currentColor"}" stroke="#080c0a" stroke-width="2.6" paint-order="stroke fill"/>
      ${tier === 3 ? `<path d="${body}" stroke="currentColor" stroke-width="1.3"/>` : `<path d="${seam}" stroke="#0b1510" stroke-width="1.15"/>`}
      ${slash}
    </svg>
  </span>`;
}

// 右翼：直升机 / 固定翼热诱状态（1 黄余量不足 / 2 红斜杠打光）
function renderFlareIconHtml(tier: DepletionTier): string {
  if (!tier) return "";
  const title = tier === 1 ? "热诱余量不足" : "热诱已打光";
  const rays = `M8 1.8V4.5M8 11.5V14.2M1.8 8H4.5M11.5 8H14.2M3.6 3.6L5.6 5.6M10.4 10.4L12.4 12.4M12.4 3.6L10.4 5.6M5.6 10.4L3.6 12.4`;
  const slash = tier === 2
    ? `<path d="M2.5 13.5L13.5 2.5" stroke="#080c0a" stroke-width="3.2"/><path d="M2.5 13.5L13.5 2.5" stroke="currentColor" stroke-width="1.45"/>`
    : "";
  return `<span class="mc-tac mc-flare flr-${tier}" title="${title}">
    <svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="${rays}" stroke="#080c0a" stroke-width="3"/>
      <path d="${rays}" stroke="currentColor" stroke-width="1.3"/>
      <circle cx="8" cy="8" r="1.9" fill="${tier === 1 ? "currentColor" : "#151212"}" stroke="#080c0a" stroke-width="1.4"/>
      ${slash}
    </svg>
  </span>`;
}

// 右翼：武器弹药耗尽（双竖弹：1 黄一实一空表示部分武器打光 / 2 红双空斜杠表示全部打光）
function renderAmmoIconHtml(tier: DepletionTier): string {
  if (!tier) return "";
  const title = tier === 1 ? "有武器弹药打光" : "全部武器弹药打光";
  const leftRound = `M3.8 13.2V6.8C3.8 4.8 4.6 3.2 5.4 2.5C6.2 3.2 7 4.8 7 6.8V13.2Z`;
  const rightRound = `M9 13.2V6.8C9 4.8 9.8 3.2 10.6 2.5C11.4 3.2 12.2 4.8 12.2 6.8V13.2Z`;
  const slash = tier === 2
    ? `<path d="M2.4 13.6L13.6 2.4" stroke="#080c0a" stroke-width="3.2"/><path d="M2.4 13.6L13.6 2.4" stroke="currentColor" stroke-width="1.45"/>`
    : "";
  return `<span class="mc-tac mc-ammo amm-${tier}" title="${title}">
    <svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="${leftRound}" fill="${tier === 1 ? "currentColor" : "#141615"}" stroke="#080c0a" stroke-width="2.8" paint-order="stroke fill"/>
      <path d="${rightRound}" fill="#141615" stroke="#080c0a" stroke-width="2.8" paint-order="stroke fill"/>
      <path d="${leftRound}" stroke="currentColor" stroke-width="1.25"/>
      <path d="${rightRound}" stroke="currentColor" stroke-width="1.25"/>
      ${slash}
    </svg>
  </span>`;
}

/** 根据林中隐蔽、随车补给、热诱与弹药耗尽档位生成左右翼微图标 HTML */
export function renderFlankIconsHtml(
  inForest: boolean,
  ifvSupplyTier: IfvSupplyTier,
  flareTier: DepletionTier,
  ammoTier: DepletionTier,
): { left: string; right: string } {
  const left = inForest ? FOREST_ICON_HTML : "";
  const right = renderSupplyIconHtml(ifvSupplyTier) + renderFlareIconHtml(flareTier) + renderAmmoIconHtml(ammoTier);
  return { left, right };
}

/** 根据打包四部件损伤位图生成 V 弧部件微图标 HTML */
export function renderCritIconsHtml(critBits: number): string {
  if (!critBits) return "";
  const parts = unpackCrit(critBits);
  let out = "";
  for (let i = 0; i < 4; i++) {
    const severity: CritLevel = parts[i];
    if (!severity) continue;
    const [name, key, strokePath, corePath] = CRIT_ICONS[i];
    out += `<span class="mc-crit mc-${key} sev-${severity}" title="${name}${severity === 1 ? "轻伤" : "重伤"}">
      <svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path class="mc-halo" d="${strokePath}" stroke="#080c0a" stroke-width="3.2"/>
        ${severity === 2 ? `<path class="mc-core" d="${corePath}" fill="currentColor" fill-rule="evenodd" stroke="#080c0a" stroke-width="1.6" paint-order="stroke fill"/>` : ""}
        <path class="mc-ink" d="${strokePath}" stroke="currentColor" stroke-width="1.35"/>
        ${severity === 1 && key !== "mob" ? `<path class="mc-dot" d="${corePath}" fill="currentColor"/>` : ""}
      </svg>
    </span>`;
  }
  return out;
}

/** 可读部件战损摘要（用于悬停提示与右侧单位详情卡） */
export function describeCrit(critBits: number): string {
  if (!critBits) return "";
  const parts = unpackCrit(critBits);
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    if (parts[i]) out.push(CRIT_NAMES[i] + (parts[i] === 1 ? "轻伤" : "重伤"));
  }
  return out.join(" · ");
}

export interface PlateStatusCache {
  hpBucket: number;
  stressTier: number;
  crit: number;
  flankBits: number;
  critsEl: HTMLElement | null;
  flankLEl: HTMLElement | null;
  flankREl: HTMLElement | null;
}

export interface TacticalFlankState {
  inForest: boolean;
  ifvSupplyTier: IfvSupplyTier;
  flareTier: DepletionTier;
  ammoTier: DepletionTier;
}

/** 60fps 零抖动状态增量更新：仅当血量档、压力档、部件位图或两翼战术状态变化时才写入 DOM */
export function applyPlateStatus(
  el: HTMLElement,
  hpPct: number,
  stressPct: number,
  critBits: number,
  cache: PlateStatusCache,
  allowCrits = true,
  flank?: TacticalFlankState,
) {
  const effectiveCrit = allowCrits ? critBits : 0;
  const clampedHp = Math.max(0, Math.min(100, hpPct));
  const hpBucket = clampedHp >= 99.5 ? 100 : Math.max(1, Math.round(clampedHp));
  const stressTier = stressPct >= 80 ? 2 : stressPct >= 50 ? 1 : 0;

  if (hpBucket !== cache.hpBucket) {
    cache.hpBucket = hpBucket;
    el.classList.toggle("has-hp", hpBucket < 100);
    if (hpBucket < 100) {
      el.style.setProperty("--life", hpBucket + "%");
      el.style.setProperty("--health", hpBucket > 60 ? "#7ee5a5" : hpBucket > 30 ? "#F4D42A" : "#ff5a47");
    }
  }
  if (stressTier !== cache.stressTier) {
    cache.stressTier = stressTier;
    el.classList.toggle("pressured", stressTier >= 1);
    el.classList.toggle("critical-stress", stressTier >= 2);
    if (stressTier >= 1) {
      el.style.setProperty("--pressure", stressTier >= 2 ? "#FF3326" : "#FFAD2E");
    }
  }
  if (effectiveCrit !== cache.crit) {
    cache.crit = effectiveCrit;
    el.classList.toggle("has-parts", effectiveCrit !== 0);
    if (cache.critsEl) {
      cache.critsEl.innerHTML = renderCritIconsHtml(effectiveCrit);
    }
  }
  const fForest = flank?.inForest ? 1 : 0;
  const fSup = flank?.ifvSupplyTier ?? 0;
  const fFlr = flank?.flareTier ?? 0;
  const fAmm = flank?.ammoTier ?? 0;
  const flankBits = fForest | (fSup << 1) | (fFlr << 3) | (fAmm << 5);
  if (flankBits !== cache.flankBits) {
    cache.flankBits = flankBits;
    const html = renderFlankIconsHtml(Boolean(fForest), fSup, fFlr, fAmm);
    if (cache.flankLEl) cache.flankLEl.innerHTML = html.left;
    if (cache.flankREl) cache.flankREl.innerHTML = html.right;
  }
}

export interface RoofSlot {
  /** 原输入数组中的下标 */
  idx: number;
  /** 相对屋顶锚点的水平偏移（px） */
  x: number;
  /** 相对最底排的向上抬升偏移（px） */
  rise: number;
}

/**
 * 同栋楼多队步兵展开排版（每行最多 3 队；4 队排成 2×2；≥3 队展开时将主队置中，零跳动）。
 * 返回各队相对锚点的 (x, rise) 及最底排托线跨度 span。
 */
export function layoutRoofSquads(
  widths: readonly number[],
  leadIdx: number,
  gap = 6,
  rowStep = 48,
): { slots: RoofSlot[]; span: number } {
  const n = widths.length;
  if (n === 0) return { slots: [], span: 0 };
  const order: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i !== leadIdx) order.push(i);
  }
  const firstRowCols = Math.ceil(n / Math.ceil(n / 3));
  const leadPos = n >= 3 ? Math.floor(firstRowCols / 2) : Math.min(leadIdx, order.length);
  order.splice(leadPos, 0, leadIdx);

  const slots: RoofSlot[] = [];
  let rise = 0;
  let bottomSpan = 0;
  for (let i = 0; i < n;) {
    const remaining = n - i;
    const cols = Math.ceil(remaining / Math.ceil(remaining / 3));
    let span = gap * (cols - 1);
    for (let j = 0; j < cols; j++) span += widths[order[i + j]];
    if (i === 0) bottomSpan = span;
    let x = -span / 2;
    for (let j = 0; j < cols; j++) {
      const idx = order[i + j];
      const w = widths[idx];
      slots.push({ idx, x: x + w / 2, rise });
      x += w + gap;
    }
    rise += rowStep;
    i += cols;
  }
  return { slots, span: Math.max(54, bottomSpan - 12) };
}
