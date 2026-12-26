// 珐琅微缩兵棋状态标牌共享渲染层（回放模式、规划沙盘、战斗模拟三端共用）
import { unpackCrit, type CritLevel, type DepletionTier, type IfvSupplyTier } from "./replay";
import {
  CRIT_ICON_SPECS,
  PLATE_CARGO_INF_SVG,
  PLATE_EXIT_SVG,
  PLATE_FOREST_SVG,
  PLATE_FUEL_SVG,
  PLATE_HOUSE_CQC_SVG,
  PLATE_RADAR_SVG,
  PLATE_SPRINT_SVG,
  plateAmmoSvg,
  plateFireControlSvg,
  plateFlareSvg,
  plateSupplySvg,
} from "./game-icons";

export const CRIT_NAMES = ["火控", "装填", "观瞄", "机动"] as const;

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

export const ROOF_CQC_ICON_SVG = PLATE_HOUSE_CQC_SVG;
export const ROOF_EXIT_ICON_SVG = PLATE_EXIT_SVG;

/** 挂载一次共享黄铜渐变 defs，避免所有单位重复声明同一 SVG ID */
export function ensurePlateDefs() {
  if (typeof document === "undefined" || document.getElementById("ba-plate-defs")) return;
  document.body.insertAdjacentHTML("beforeend", BRASS_DEFS_SVG);
}

/** 构造标牌静态骨架（每单位入对象池时仅拼装一次） */
export function buildPlateInnerHtml(iconHtml: string, nameHtml: string): string {
  return `<span class="mh-stress-back" aria-hidden="true"></span><span class="ms">${iconHtml}</span><span class="mini-hud" aria-hidden="true"><span class="mh-hp"><i class="mh-hp-fill"></i></span>${BRASS_CLASP_SVG}<span class="mc-flank-l"></span><span class="mc-flank-r"></span><span class="mc-crits"></span></span><span class="nm">${nameHtml}</span>`;
}

// 左翼：林中隐蔽（双松树）、雷达开、疾跑（奔跑持枪小人）、仅还击 / 武器全关
const FOREST_ICON_HTML = `<span class="mc-tac mc-forest" title="林中隐蔽（×2）">${PLATE_FOREST_SVG}</span>`;
const RADAR_ICON_HTML = `<span class="mc-tac mc-radar" title="雷达开启">${PLATE_RADAR_SVG}</span>`;
const SPRINT_ICON_HTML = `<span class="mc-tac mc-sprint" title="步兵疾跑中（移速×2）">${PLATE_SPRINT_SVG}</span>`;
const HOLD_FIRE_ICON_HTML = `<span class="mc-tac mc-hold-fire" title="仅还击（H）">${plateFireControlSvg("hold")}</span>`;
const WEAPONS_OFF_ICON_HTML = `<span class="mc-tac mc-weapons-off" title="关闭武器 / 停火（K）">${plateFireControlSvg("off")}</span>`;
// 右翼：载员提示（适配步战车/运兵车上下车）与低油告警
const CARGO_INF_ICON_HTML = `<span class="mc-tac mc-cargo" title="车内载有步兵">${PLATE_CARGO_INF_SVG}</span>`;
const LOW_FUEL_ICON_HTML = `<span class="mc-tac mc-fuel" title="燃油偏低">${PLATE_FUEL_SVG}</span>`;

// 右翼：步战车随车步兵补给（原版斜角补给箱：1 绿充足 / 2 黄偏低 / 3 红斜杠吃空）
function renderSupplyIconHtml(tier: IfvSupplyTier): string {
  if (!tier) return "";
  const title = tier === 1 ? "随车步兵补给充足" : tier === 2 ? "随车步兵补给偏低" : "随车步兵补给已空";
  return `<span class="mc-tac mc-supply sup-${tier}" title="${title}">${plateSupplySvg(tier)}</span>`;
}

// 右翼：直升机 / 固定翼热诱状态（原版扇形尾迹星芒：1 黄余量不足 / 2 红斜杠打光）
function renderFlareIconHtml(tier: DepletionTier): string {
  if (!tier) return "";
  const title = tier === 1 ? "热诱余量不足" : "热诱已打光";
  return `<span class="mc-tac mc-flare flr-${tier}" title="${title}">${plateFlareSvg(tier)}</span>`;
}

// 右翼：武器弹药耗尽（原版三横弹：1 黄部分武器打光 / 2 红斜杠全部打光）
function renderAmmoIconHtml(tier: DepletionTier): string {
  if (!tier) return "";
  const title = tier === 1 ? "有武器弹药打光" : "全部武器弹药打光";
  return `<span class="mc-tac mc-ammo amm-${tier}" title="${title}">${plateAmmoSvg(tier)}</span>`;
}

export interface CombatFlankExtras {
  forestCover?: number;
  sprintActive?: boolean;
  holdFire?: boolean;
  weaponsOff?: boolean;
  radarActive?: boolean;
  cargoInfantry?: boolean;
  lowFuel?: boolean;
}

/** 根据林中隐蔽、战斗态与右翼补给/热诱/弹药/载员档位生成左右翼微图标 HTML */
export function renderFlankIconsHtml(
  inForest: boolean,
  ifvSupplyTier: IfvSupplyTier,
  flareTier: DepletionTier,
  ammoTier: DepletionTier,
  extras?: CombatFlankExtras,
): { left: string; right: string } {
  let left = "";
  if (inForest) left += FOREST_ICON_HTML.replace("×2", `×${extras?.forestCover ?? 2}`);
  if (extras?.radarActive) left += RADAR_ICON_HTML;
  if (extras?.sprintActive) left += SPRINT_ICON_HTML;
  if (extras?.weaponsOff) left += WEAPONS_OFF_ICON_HTML;
  else if (extras?.holdFire) left += HOLD_FIRE_ICON_HTML;
  let right = renderSupplyIconHtml(ifvSupplyTier) + renderFlareIconHtml(flareTier) + renderAmmoIconHtml(ammoTier);
  if (extras?.cargoInfantry) right += CARGO_INF_ICON_HTML;
  if (extras?.lowFuel) right += LOW_FUEL_ICON_HTML;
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
    const spec = CRIT_ICON_SPECS[i];
    out += `<span class="mc-crit mc-${spec.key} sev-${severity}" title="${spec.name}${severity === 1 ? "轻伤" : "重伤"}">${spec.render(severity)}</span>`;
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

export interface TacticalFlankState extends CombatFlankExtras {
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
  const forestCover = flank?.forestCover ?? 2;
  const fSup = flank?.ifvSupplyTier ?? 0;
  const fFlr = flank?.flareTier ?? 0;
  const fAmm = flank?.ammoTier ?? 0;
  const fSprint = flank?.sprintActive ? 1 : 0;
  const fHold = flank?.holdFire ? 1 : 0;
  const fOff = flank?.weaponsOff ? 1 : 0;
  const fRadar = flank?.radarActive ? 1 : 0;
  const fCargo = flank?.cargoInfantry ? 1 : 0;
  const fFuel = flank?.lowFuel ? 1 : 0;
  const flankBits = fForest | (fSup << 1) | (fFlr << 3) | (fAmm << 5) | (fSprint << 7) | (fHold << 8) | (fOff << 9) | (fRadar << 10) | (fCargo << 11) | (fFuel << 12) | (Math.round(forestCover * 10) << 13);
  if (flankBits !== cache.flankBits) {
    cache.flankBits = flankBits;
    const html = renderFlankIconsHtml(Boolean(fForest), fSup, fFlr, fAmm, {
      forestCover,
      sprintActive: Boolean(fSprint),
      holdFire: Boolean(fHold),
      weaponsOff: Boolean(fOff),
      radarActive: Boolean(fRadar),
      cargoInfantry: Boolean(fCargo),
      lowFuel: Boolean(fFuel),
    });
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
