// 断箭全站共享战术图标与光标库（对齐游戏原版语义造型，融入微缩珐琅精雕质感；纯矢量零外链）

export type OrderIconKey =
  | "attack"
  | "fast"
  | "reverse"
  | "stop"
  | "forceFire"
  | "sprint"
  | "smoke"
  | "holdFire"
  | "holdFireOn"
  | "weaponsOn"
  | "weaponsOff"
  | "load"
  | "unload"
  | "fireMission"
  | "smokePosition"
  | "aps"
  | "radar"
  | "radarOff"
  | "laser"
  | "flares"
  | "sneak"
  | "afterburner"
  | "supply"
  | "resupply"
  | "repair"
  | "heal"
  | "backToBase"
  | "airdrop"
  | "bombingRun"
  | "strafingRun"
  | "precisionStrike"
  | "altUp"
  | "altDown"
  | "sight";

export type StatIconKey =
  | "cqc"
  | "house"
  | "topAttack"
  | "kineticArmor"
  | "heatArmor"
  | "penetration"
  | "optics"
  | "stealth"
  | "aps"
  | "radar"
  | "laser"
  | "skull"
  | "ammo"
  | "fire"
  | "fuel"
  | "cargoInf"
  | "cargoVeh"
  | "cargoSup"
  | "man";

export type CursorKind =
  | "default"
  | "attack"
  | "fast"
  | "reverse"
  | "fire"
  | "smoke"
  | "house"
  | "houseEnemy"
  | "forest"
  | "cover"
  | "load"
  | "unload"
  | "laser"
  | "resupply"
  | "impossible";

// ---------------------------------------------------------------------------
// 1. 标牌微雕 16×16 部件与战术状态图标（暗珐琅描边衬底 + 金属/烤漆高光前景）
// ---------------------------------------------------------------------------

/** 四部件 V 弧损伤微图标定义（严格对应原版 LabelIcon_AimShoot / AmmoLoad / Optics / Mobility） */
export const CRIT_ICON_SPECS: readonly {
  name: string;
  key: "aim" | "load" | "opt" | "mob";
  render: (severity: 1 | 2) => string;
}[] = [
  {
    name: "火控",
    key: "aim",
    // LabelIcon_AimShoot：分段战术准星（四向刻线 + 圆环 + 中心点）
    render(severity) {
      const ring = `M8 3.1a4.9 4.9 0 1 0 .01 0M8 1v2.9M8 12.1V15M1 8h2.9M12.1 8H15`;
      return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path class="mc-halo" d="${ring}" stroke="#080c0a" stroke-width="3.2"/>
        ${severity === 2 ? `<circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="#080c0a" stroke-width="1.5"/>` : ""}
        <path class="mc-ink" d="${ring}" stroke="currentColor" stroke-width="1.35"/>
        ${severity === 1 ? `<circle cx="8" cy="8" r="1.15" fill="currentColor"/>` : ""}
      </svg>`;
    },
  },
  {
    name: "装填",
    key: "load",
    // LabelIcon_AmmoLoad：三枚并排竖立炮弹（与缺弹的「三横弹」一眼区分）
    render(severity) {
      const s1 = `M2.5 13.4V7.2C2.5 5.3 3.1 3.7 3.8 2.9C4.5 3.7 5.1 5.3 5.1 7.2V13.4Z`;
      const s2 = `M6.7 13.4V7.2C6.7 5.3 7.3 3.7 8 2.9C8.7 3.7 9.3 5.3 9.3 7.2V13.4Z`;
      const s3 = `M10.9 13.4V7.2C10.9 5.3 11.5 3.7 12.2 2.9C12.9 3.7 13.5 5.3 13.5 7.2V13.4Z`;
      const all = `${s1}${s2}${s3}`;
      const fill = severity === 2 ? "currentColor" : "color-mix(in srgb, currentColor 72%, #1a1d1b)";
      return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="${all}" fill="${fill}" stroke="#080c0a" stroke-width="2.5" paint-order="stroke fill"/>
        <path d="${all}" stroke="currentColor" stroke-width="0.9"/>
        <path d="M2.6 10.6h2.4M6.8 10.6h2.4M11 10.6h2.4" stroke="#080c0a" stroke-width="1.05"/>
      </svg>`;
    },
  },
  {
    name: "观瞄",
    key: "opt",
    // LabelIcon_Optics：双筒望远镜
    render(severity) {
      const body = `M4.5 10.8a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4ZM11.5 10.8a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4ZM6.6 6.2h2.8M7.2 8.4h1.6`;
      const core = `M4.5 9.1a1 1 0 1 0 0-2 1 1 0 0 0 0 2ZM11.5 9.1a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z`;
      return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path class="mc-halo" d="${body}" stroke="#080c0a" stroke-width="3.1"/>
        ${severity === 2 ? `<path d="M4.5 10.6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM11.5 10.6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" fill="currentColor"/>` : ""}
        <path class="mc-ink" d="${body}" stroke="currentColor" stroke-width="1.35"/>
        <path d="${core}" fill="${severity === 2 ? "#080c0a" : "currentColor"}"/>
      </svg>`;
    },
  },
  {
    name: "机动",
    key: "mob",
    // LabelIcon_Mobility：原版精密六角螺母（厚实六边外廓 + 内圆孔，12px 下极锐利）
    render(severity) {
      const hex = `M8 2.1L13.1 5.05V10.95L8 13.9L2.9 10.95V5.05Z`;
      const hole = `M8 6.05a1.95 1.95 0 1 1-.01 0Z`;
      const fill = severity === 2 ? "currentColor" : "color-mix(in srgb, currentColor 82%, #181c19)";
      return `<svg viewBox="0 0 16 16" fill="none" stroke-linejoin="round" aria-hidden="true">
        <path d="${hex}" fill="#080c0a" stroke="#080c0a" stroke-width="2.5"/>
        <path d="${hex} ${hole}" fill="${fill}" fill-rule="evenodd" stroke="currentColor" stroke-width="0.9"/>
        <circle cx="8" cy="8" r="1.95" stroke="#080c0a" stroke-width="1.15"/>
      </svg>`;
    },
  },
];

/** 左翼：LabelIcon_ForestCover 原版双松树（冷翠微雕） */
export const PLATE_FOREST_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M10.4 2.1L7.6 6.7h1.4L6.8 10.7h7.2L11.8 6.7h1.4Z" fill="color-mix(in srgb, currentColor 76%, #0d2b1d)" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
  <path d="M10.4 10.7V13.4" stroke="#080c0a" stroke-width="2.6"/><path d="M10.4 10.7V13.4" stroke="currentColor" stroke-width="1.2"/>
  <path d="M5.7 3.4L2.9 7.9h1.4L2.1 11.9h7.2L7.1 7.9h1.4Z" fill="currentColor" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
  <path d="M5.7 11.9V14.4" stroke="#080c0a" stroke-width="2.8"/><path d="M5.7 11.9V14.4" stroke="currentColor" stroke-width="1.35"/>
</svg>`;

/** 左翼：LabelIcon_Sprint 原版奔跑持枪小人（疾跑状态） */
export const PLATE_SPRINT_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M1.4 5.2h2.8M1.8 8h2.2M1.5 10.8h2.6" stroke="#080c0a" stroke-width="2.6"/>
  <path d="M1.4 5.2h2.8M1.8 8h2.2M1.5 10.8h2.6" stroke="currentColor" stroke-width="1.15" opacity=".82"/>
  <circle cx="9.6" cy="3.1" r="1.45" fill="currentColor" stroke="#080c0a" stroke-width="2" paint-order="stroke fill"/>
  <path d="M6.4 7.4l2.4-2.1 2.2 1.1 2.7-1.5M8.8 5.4l-.8 3.6 3.1 2 .5 2.7M8 9l-2.6 2.2-1.5 2.1" stroke="#080c0a" stroke-width="3.2"/>
  <path d="M6.4 7.4l2.4-2.1 2.2 1.1 2.7-1.5M8.8 5.4l-.8 3.6 3.1 2 .5 2.7M8 9l-2.6 2.2-1.5 2.1" stroke="currentColor" stroke-width="1.5"/>
</svg>`;

/** 左翼：LabelIcon_Radar 原版雷达碟（防空开启雷达） */
export const PLATE_RADAR_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3.6 11.5A5.8 5.8 0 0 1 11.5 3.6Z" fill="currentColor" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
  <path d="M5.2 13.8h5.2L8.4 10.4Z" fill="currentColor" stroke="#080c0a" stroke-width="2" paint-order="stroke fill"/>
  <path d="M10.4 3.4a4.2 4.2 0 0 1 2.2 2.2M11.6 1.8a6.2 6.2 0 0 1 2.6 2.6" stroke="#080c0a" stroke-width="2.6"/>
  <path d="M10.4 3.4a4.2 4.2 0 0 1 2.2 2.2M11.6 1.8a6.2 6.2 0 0 1 2.6 2.6" stroke="currentColor" stroke-width="1.25"/>
</svg>`;

/** 左翼：LabelIcon_HoldFire / WeaponsOff（mode: "hold" 仅还击琥珀 / "off" 停火全关猩红） */
export function plateFireControlSvg(mode: "hold" | "off"): string {
  if (mode === "hold") {
    return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="5.6" fill="#131614" stroke="#080c0a" stroke-width="2.8" paint-order="stroke fill"/>
      <path d="M5.4 7.1h5.1v1.4H8.6l-.6 2.1H6.6l.5-2.1H5.4Z" fill="currentColor"/>
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.35"/>
      <path d="M4.2 4.2L11.8 11.8" stroke="#080c0a" stroke-width="2.8"/>
      <path d="M4.2 4.2L11.8 11.8" stroke="currentColor" stroke-width="1.35"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.6" fill="#180d0d" stroke="#080c0a" stroke-width="2.8" paint-order="stroke fill"/>
    <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.5"/>
    <path d="M4.1 11.9L11.9 4.1" stroke="#080c0a" stroke-width="3"/>
    <path d="M4.1 11.9L11.9 4.1" stroke="currentColor" stroke-width="1.65"/>
  </svg>`;
}

/** 右翼：Ability_Supply / Label_SupplyIcon 原版斜角军用补给箱（1 绿充足 / 2 黄偏低 / 3 红斜杠吃空） */
export function plateSupplySvg(tier: 1 | 2 | 3): string {
  const top = `M2.2 6.8L8.1 3.6L13.8 6.4L7.9 9.6Z`;
  const left = `M2.2 6.8L7.9 9.6V12.8L2.2 10Z`;
  const right = `M7.9 9.6L13.8 6.4V9.6L7.9 12.8Z`;
  const outline = `M2.2 6.8L8.1 3.6L13.8 6.4V9.6L7.9 12.8L2.2 10Z`;
  const slash = tier === 3
    ? `<path d="M2.4 13.6L13.6 2.4" stroke="#080c0a" stroke-width="3.2"/><path d="M2.4 13.6L13.6 2.4" stroke="currentColor" stroke-width="1.45"/>`
    : "";
  return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${outline}" fill="${tier === 3 ? "#151212" : "currentColor"}" stroke="#080c0a" stroke-width="2.7" paint-order="stroke fill"/>
    ${tier === 3
      ? `<path d="${outline}" stroke="currentColor" stroke-width="1.25"/><path d="M2.2 6.8L7.9 9.6L13.8 6.4M7.9 9.6V12.8" stroke="currentColor" stroke-width="1" opacity=".7"/>`
      : `<path d="${top}" fill="color-mix(in srgb, currentColor 82%, #ffffff)"/><path d="${left}" fill="currentColor"/><path d="${right}" fill="color-mix(in srgb, currentColor 68%, #0a140e)"/><path d="M2.2 6.8L7.9 9.6L13.8 6.4M7.9 9.6V12.8" stroke="#0a120d" stroke-width="1"/>`}
    ${slash}
  </svg>`;
}

/** 右翼：LabelIcon_Flares 原版扇形弯曲尾迹热诱弹（1 黄偏低 / 2 红斜杠打光） */
export function plateFlareSvg(tier: 1 | 2): string {
  const trails = `M3 5.4Q7.4 3.4 11.4 4.2M3.6 8.2Q7.8 6.8 11.8 8.8M4.6 10.6Q7.2 10.6 8.6 13.1`;
  const stars = `M12.2 3.1v2.4M11 4.3h2.4M12.5 8.1v2.4M11.3 9.3h2.4M8.8 12.1v2.2M7.7 13.2h2.2M5.5 2.4v2M4.5 3.4h2`;
  const slash = tier === 2
    ? `<path d="M2.4 13.6L13.6 2.4" stroke="#080c0a" stroke-width="3.2"/><path d="M2.4 13.6L13.6 2.4" stroke="currentColor" stroke-width="1.45"/>`
    : "";
  return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${trails}" stroke="#080c0a" stroke-width="2.9"/>
    <path d="${trails}" stroke="currentColor" stroke-width="1.25"/>
    <path d="${stars}" stroke="#080c0a" stroke-width="2.5"/>
    <path d="${stars}" stroke="currentColor" stroke-width="1.15"/>
    ${slash}
  </svg>`;
}

/** 右翼：LabelIcon_Ammo 原版三横弹（1 黄部分打光：两实一空 / 2 红全部打光：全空+斜杠） */
export function plateAmmoSvg(tier: 1 | 2): string {
  const r1 = `M2.6 2.8h6.4c1.9 0 3.3.55 4.2 1.3-.9.75-2.3 1.3-4.2 1.3H2.6Z`;
  const r2 = `M2.6 6.7h6.4c1.9 0 3.3.55 4.2 1.3-.9.75-2.3 1.3-4.2 1.3H2.6Z`;
  const r3 = `M2.6 10.6h6.4c1.9 0 3.3.55 4.2 1.3-.9.75-2.3 1.3-4.2 1.3H2.6Z`;
  const slash = tier === 2
    ? `<path d="M2.4 13.8L13.6 2.2" stroke="#080c0a" stroke-width="3.2"/><path d="M2.4 13.8L13.6 2.2" stroke="currentColor" stroke-width="1.45"/>`
    : "";
  return `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${r1}" fill="${tier === 1 ? "currentColor" : "#151212"}" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
    <path d="${r2}" fill="${tier === 1 ? "currentColor" : "#151212"}" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
    <path d="${r3}" fill="#151212" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
    <path d="${r1}${r2}${r3}" stroke="currentColor" stroke-width="1.05"/>
    <path d="M8.8 3.2v1.8M8.8 7.1v1.8" stroke="#080c0a" stroke-width="1"/>
    ${slash}
  </svg>`;
}

/** 载员提示：Label_Cargo_InfantryMix 原版头盔步兵（步战车/运兵车载有步兵时显示，适配上下车） */
export const PLATE_CARGO_INF_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M3.2 6.8a3.6 3.6 0 0 1 7.2 0v.6H3.2Z" fill="currentColor" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill"/>
  <path d="M2.4 13.6c.2-2.5 1.8-3.9 4.4-3.9s4.2 1.4 4.4 3.9Z" fill="currentColor" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill"/>
  <path d="M12.6 4.4v3.4M10.9 6.1h3.4" stroke="#080c0a" stroke-width="2.6"/>
  <path d="M12.6 4.4v3.4M10.9 6.1h3.4" stroke="#fff3c4" stroke-width="1.35"/>
</svg>`;

/** 建筑争夺：BuildingLabel_HouseCQC 原版爆裂星芒 */
export const PLATE_HOUSE_CQC_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linejoin="round" aria-hidden="true">
  <path d="M8 1.4L9.7 6.2L13.9 3.6L11.4 7.9L14.8 10.1L11 10.6L12.6 13.8H3.4L5 10.6L1.2 10.1L4.6 7.9L2.1 3.6L6.3 6.2Z" fill="currentColor" stroke="#080c0a" stroke-width="2.3" paint-order="stroke fill"/>
  <path d="M8 5.2L9.2 8.4L11.4 9.5L9.4 11.4H6.6L4.6 9.5L6.8 8.4Z" fill="#fff3c4"/>
</svg>`;

/** 出楼 / 下车倒计时：Order_Unload 微型撤离箭 */
export const PLATE_EXIT_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M8.5 3H3.5v10h5" stroke="#080c0a" stroke-width="3.2"/>
  <path d="M8.5 3H3.5v10h5" stroke="currentColor" stroke-width="1.5"/>
  <path d="M7.5 5.1L13.2 8L7.5 10.9Z" fill="currentColor" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill"/>
</svg>`;

/** 燃料告警：LabelIcon_Fuel 原版油桶油滴 */
export const PLATE_FUEL_SVG = `<svg viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="4" y="2.4" width="8" height="11.2" rx="1.4" fill="currentColor" stroke="#080c0a" stroke-width="2.4" paint-order="stroke fill"/>
  <path d="M3.6 5.4h8.8M3.6 10.6h8.8" stroke="#080c0a" stroke-width="1.2"/>
  <path d="M8 6.4c.9 1.1 1.4 1.8 1.4 2.3a1.4 1.4 0 0 1-2.8 0c0-.5.5-1.2 1.4-2.3Z" fill="#080c0a"/>
</svg>`;

// ---------------------------------------------------------------------------
// 2. 指令栏 & 能力 & 支援 24×24 图标（严格对齐原版 Order_* 与 Ability_* 造型）
// ---------------------------------------------------------------------------

const ORDER_BODIES: Record<OrderIconKey, string> = {
  // Order_Attack：四向缺口战术准星
  attack: `<circle cx="12" cy="12" r="6.8" stroke="currentColor" stroke-width="2"/>
    <path d="M12 2.2v4.1M12 17.7v4.1M2.2 12h4.1M17.7 12h4.1" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>
    <circle cx="12" cy="12" r="1.5" fill="currentColor"/>`,
  // Order_FastMove：透视高速路 + 中线虚线
  fast: `<path d="M8.6 4.2L4.2 20h3.1l3.1-15.8ZM15.4 4.2L19.8 20h-3.1l-3.1-15.8Z" fill="currentColor"/>
    <path d="M12 5.2v2.4M12 10.2v3.1M12 16v3.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
  // Order_Reverse：坦克剪影 + 上方粗左指倒车箭
  reverse: `<path d="M19.5 7.4H10V4.6L4.2 8.7L10 12.8V10h9.5Z" fill="currentColor"/>
    <path d="M6.8 17.2l1.6-2.2h4.8l1.2-1.2h3.4l.8 1.2h3.4v1.1h-3.6l.8 1.1H6.8Z" fill="currentColor"/>
    <rect x="6.4" y="17.5" width="10.4" height="2.6" rx="1.3" fill="currentColor"/>`,
  // Order_Stop：八角停车牌 + 张开手掌
  stop: `<path d="M8.2 3h7.6L21 8.2v7.6L15.8 21H8.2L3 15.8V8.2Z" fill="currentColor" opacity=".16" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M9 12.4V7.8a.9.9 0 0 1 1.8 0v3.3m0-4.3a.9.9 0 0 1 1.8 0v4.3m0-3.7a.9.9 0 0 1 1.8 0v4.3m0-2.6a.9.9 0 0 1 1.8 0v4.4c0 2.3-1.6 3.8-3.9 3.8H11c-1.8 0-3.1-1-3.8-2.6l-1.1-2.5a.9.9 0 0 1 1.5-.9L9 13.6" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Order_ForceFire：三发横飞弹丸直射立面靶环
  forceFire: `<ellipse cx="18.2" cy="12" rx="2.6" ry="7.4" stroke="currentColor" stroke-width="2"/>
    <path d="M6.2 6.8h4.2c1.2 0 2.2.45 2.9 1.1-.7.65-1.7 1.1-2.9 1.1H6.2Z" fill="currentColor"/>
    <path d="M3.2 10.7h5.8c1.6 0 2.9.55 3.8 1.3-.9.75-2.2 1.3-3.8 1.3H3.2Z" fill="currentColor"/>
    <path d="M5.4 15.4h3.6c1.1 0 2 .4 2.6 1-.6.6-1.5 1-2.6 1H5.4Z" fill="currentColor"/>`,
  // Ability_Sprint：奔跑持枪步兵 + 速度线
  sprint: `<path d="M2.8 7.5h4.2M3.2 11.4h3.4M2.8 15.3h3.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" opacity=".78"/>
    <circle cx="14.6" cy="5.4" r="2.1" fill="currentColor"/>
    <path d="M9.6 11.3l3.6-3.1 3.1 1.5 4.2-2.2M13.2 8.4l-1.1 5 4.3 2.8.8 4.1M12.1 13.4l-3.7 3.1-2 3.4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Ability_Smoke：斜置烟幕弹罐 + 翻涌烟团
  smoke: `<path d="M12.2 11.2l3.8 3.6c.7.7.7 1.8 0 2.5l-1.2 1.2c-.7.7-1.8.7-2.5 0l-3.8-3.6" fill="currentColor"/>
    <path d="M7.6 14.3a3.6 3.6 0 0 1-.8-6.9A4.4 4.4 0 0 1 14.8 6a3.9 3.9 0 0 1 3.6 5.9 3.4 3.4 0 0 1-2.5 2.4" fill="currentColor" opacity=".9"/>
    <path d="M11.6 13.4l2.9 2.8" stroke="#131716" stroke-width="1.35" stroke-linecap="round"/>`,
  // Order_HoldFire（未启用态：中性手枪 + 淡禁止环）
  holdFire: `<circle cx="12" cy="12" r="8.4" stroke="currentColor" stroke-width="1.8" opacity=".48"/>
    <path d="M7.4 9.2h8.8v2.5h-2.9l-.9 4h-2.3l.8-4H7.4Z" fill="currentColor"/>
    <path d="M6.4 6.4L17.6 17.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".52"/>`,
  // Order_HoldFireOn（激活仅还击态：醒目禁止环 + 彩色手枪）
  holdFireOn: `<path d="M7.4 9.2h8.8v2.5h-2.9l-.9 4h-2.3l.8-4H7.4Z" fill="var(--ico-accent, #f4b942)"/>
    <circle cx="12" cy="12" r="8.4" stroke="currentColor" stroke-width="2.1"/>
    <path d="M6.2 6.2L17.8 17.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>`,
  // Ability_AutoFire_On（武器开启态：双弹下落命中靶环 + 绿 A 角标）
  weaponsOn: `<ellipse cx="10.2" cy="18.2" rx="5.2" ry="2.2" stroke="currentColor" stroke-width="1.6" opacity=".75"/>
    <path d="M6.2 10.6l1.7 5.2 1.2-4.8-1-2.4Z" fill="currentColor" opacity=".7"/>
    <path d="M10.4 7.6l1.4 8.2 1.6-7.6-.8-2.8Z" fill="currentColor"/>
    <circle cx="18" cy="7.2" r="4.2" fill="rgba(74,222,128,.16)" stroke="#4ade80" stroke-width="1.6"/>
    <path d="M16.5 9.1L18 5.3l1.5 3.8M17 8h2" stroke="#4ade80" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Ability_AutoFire（停火关闭态：双弹 + 猩红禁止环）
  weaponsOff: `<ellipse cx="10.2" cy="18.2" rx="5.2" ry="2.2" stroke="currentColor" stroke-width="1.6" opacity=".52"/>
    <path d="M6.2 10.6l1.7 5.2 1.2-4.8-1-2.4Z" fill="currentColor" opacity=".52"/>
    <path d="M10.4 7.6l1.4 8.2 1.6-7.6-.8-2.8Z" fill="currentColor" opacity=".68"/>
    <circle cx="17.8" cy="7.4" r="4.3" fill="rgba(239,68,68,.18)" stroke="#f87171" stroke-width="1.8"/>
    <path d="M15.1 10.1l5.4-5.4" stroke="#f87171" stroke-width="1.8" stroke-linecap="round"/>`,
  // 登车 / 装载（对应 CursorLoad：门框 + 向内箭头）
  load: `<path d="M11 4.5h7.5v15H11" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>
    <path d="M4.2 12h7.6M9 8.2L12.8 12 9 15.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Order_Unload：下车 / 卸载（门框 + 向外三角）
  unload: `<path d="M13 4.5H5.5v15H13" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>
    <path d="M11.2 8.2L18.8 12l-7.6 3.8Z" fill="currentColor"/>`,
  // Order_FireMission：三发高抛弹落入同心靶环
  fireMission: `<ellipse cx="12" cy="18.2" rx="6.6" ry="2.6" stroke="currentColor" stroke-width="1.7"/>
    <path d="M7.5 6.4l1.2 5.4 1.3-5.2Z M11.3 4.2l1.2 7.2 1.4-6.9Z M15.4 7l.9 5 1.3-4.8Z" fill="currentColor"/>`,
  // Order_SmokePosition：烟幕炮击
  smokePosition: `<path d="M11.8 17.5a3.5 3.5 0 0 1-3.3-4.6 4.4 4.4 0 0 1 7.6-3.1 3.7 3.7 0 0 1 1 7.1c-.9.4-3.4.6-5.3.6Z" fill="currentColor"/>
    <path d="M9.6 17.4c-.6 1.5-1.1 2.4-1.8 3.2 1.8-.3 3.2-1.1 4.1-2.6" fill="currentColor"/>`,
  // Ability_Aps：拦截箭 + 竖盾 + 爆点
  aps: `<path d="M18.6 3.5v17" stroke="currentColor" stroke-width="2.4" stroke-linecap="square"/>
    <path d="M16.2 12H12.4M14 9.6L11.6 12l2.4 2.4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M9.4 6.2l-1.5 3.2L4.5 8l2 3.1-2.9 1.6 3.1.9-1.1 3.3 2.9-2 1.9 2.7.5-3.4 2-.8-2.2-1.6.9-3.1-2.2 1.2Z" fill="currentColor"/>`,
  // Ability_Radar：防空雷达开
  radar: `<path d="M5.6 16.6A8.2 8.2 0 0 1 16.6 5.6Z" fill="currentColor"/>
    <path d="M8.8 19.6h7.4l-3.1-5.2Z" fill="currentColor"/>
    <path d="M15.4 5.2a5.5 5.5 0 0 1 3.4 3.4M16.8 2.8a8.4 8.4 0 0 1 4.4 4.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  // Ability_RadarOff：防空雷达关
  radarOff: `<path d="M5.6 16.6A8.2 8.2 0 0 1 16.6 5.6Z" fill="currentColor" opacity=".68"/>
    <path d="M8.8 19.6h7.4l-3.1-5.2Z" fill="currentColor" opacity=".68"/>
    <circle cx="17.8" cy="6.6" r="4.2" fill="rgba(239,68,68,.18)" stroke="#f87171" stroke-width="1.8"/>
    <path d="M15.1 9.3l5.4-5.4" stroke="#f87171" stroke-width="1.8" stroke-linecap="round"/>`,
  // Ability_LaserDesignation：激光照射星芒
  laser: `<path d="M3 12h7.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
    <path d="M14.2 4.2l.9 5.3 4.4-3.1-2.5 4.6 4.8 1-4.8 1 2.5 4.6-4.4-3.1-.9 5.3-.9-5.3-4.4 3.1 2.5-4.6-3.6-1 3.6-1-2.5-4.6 4.4 3.1Z" fill="currentColor"/>`,
  // Ability_Flares：扇形尾迹热诱
  flares: `<path d="M4.2 8.5Q10.5 5.5 16.4 6.6M5 12.6Q11.2 10.6 17.2 13.6M6.4 16Q10.4 16.2 12.6 19.8" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>
    <path d="M18.2 5v3.2M16.6 6.6h3.2M18.6 12.2v3.2M17 13.8h3.2M13.2 18.2v3M11.7 19.7h3M8.2 3.8v2.6M6.9 5.1h2.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  // Ability_Sneak：静默隐蔽
  sneak: `<path d="M4.5 9.2h3.6l4.6-3.8v13.2l-4.6-3.8H4.5Z" fill="currentColor"/>
    <path d="M15.8 9.2l4.4 4.4m0-4.4l-4.4 4.4" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>`,
  // Ability_Afterburner：战机加力
  afterburner: `<path d="M19.5 4.5l-5.2 9.4-2.8-1.4-1.4-2.8Z" fill="currentColor"/>
    <path d="M14.4 8.2L7.5 6.8l2.2 2.9M15.8 9.6l1.4 6.9-2.9-2.2" fill="currentColor"/>
    <path d="M9.6 14.4l-5.2 5.2M11.6 15.8l-3.4 3.4M8.2 12.4l-3.4 3.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>`,
  // Ability_Supply：军用补给箱
  supply: `<path d="M3.5 10.2L12.2 5.4L20.5 9.6L11.8 14.4Z" fill="currentColor"/>
    <path d="M3.5 10.2L11.8 14.4v4.8L3.5 15Z" fill="currentColor" opacity=".82"/>
    <path d="M11.8 14.4L20.5 9.6v4.8l-8.7 4.8Z" fill="currentColor" opacity=".64"/>`,
  // Ability_SupplyRearm：三竖弹补弹
  resupply: `<path d="M5.2 19.2v-7.8c0-2.4.8-4.5 1.8-5.6 1 1.1 1.8 3.2 1.8 5.6v7.8Z M10.2 19.2v-7.8c0-2.4.8-4.5 1.8-5.6 1 1.1 1.8 3.2 1.8 5.6v7.8Z M15.2 19.2v-7.8c0-2.4.8-4.5 1.8-5.6 1 1.1 1.8 3.2 1.8 5.6v7.8Z" fill="currentColor"/>`,
  // Ability_SupplyRepair：扳手 + 螺母维修
  repair: `<path d="M14.8 4.4a4.2 4.2 0 0 0-5.4 5.4l-5 5a1.6 1.6 0 0 0 2.3 2.3l5-5a4.2 4.2 0 0 0 5.4-5.4l-2.1 2.1-2.3-2.3Z" fill="currentColor"/>
    <path d="M6.2 4.2L8.4 5.5V8L6.2 9.3 4 8V5.5Z" fill="currentColor" opacity=".8"/>`,
  // Ability_SupplyHeal：急救箱
  heal: `<rect x="4" y="7" width="16" height="12.5" rx="2" fill="currentColor"/>
    <path d="M8.8 7V5.2c0-.7.5-1.2 1.2-1.2h4c.7 0 1.2.5 1.2 1.2V7" stroke="currentColor" stroke-width="2"/>
    <path d="M12 10v6.5M8.8 13.2h6.4" stroke="#141817" stroke-width="2.2" stroke-linecap="square"/>`,
  // Order_BackToBase：返航基地
  backToBase: `<path d="M7.5 18.8a6.8 6.8 0 0 1 13 0Z" fill="currentColor"/>
    <path d="M14 14.5H5.2V6.8M5.2 11.2l3.8-3.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Order_Airdrop：降落伞空投
  airdrop: `<path d="M4.2 12a7.8 7.8 0 0 1 15.6 0Z" fill="currentColor"/>
    <path d="M5.2 12l6.8 8.2L18.8 12M12 12v8.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  // Order_BombingRun：航弹轰炸
  bombingRun: `<path d="M7.2 4.8l10 10c1.4 1.4 1.8 3.2 1.4 4.2-1 .4-2.8 0-4.2-1.4l-10-10 1.2-1.2-.8-2.2 2.2.8Z" fill="currentColor"/>`,
  // Order_StrafingRun：三弹扫射
  strafingRun: `<path d="M6 5l6 6M10.5 4l6.5 6.5M5 10l6.5 6.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>`,
  // Order_PrecisionStrike：精确制导打击
  precisionStrike: `<path d="M19.5 4.5l-7.2 7.2" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/>
    <path d="M8.6 11.4l1.1 3.6 3.5-1.1-2.1 2.9 2.9 1.6-3.6.3.8 3.1-2.6-2-2.6 2 .8-3.1-3.6-.3 2.9-1.6-2.1-2.9 3.5 1.1Z" fill="currentColor"/>`,
  // 升高度
  altUp: `<path d="M12 4l4.5 5h-3v11h-3V9h-3Z" fill="currentColor"/>`,
  // 降高度
  altDown: `<path d="M12 20l4.5-5h-3V4h-3v11h-3Z" fill="currentColor"/>`,
  // I / Alt 视野工具
  sight: `<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" stroke="currentColor" stroke-width="1.8"/>
    <circle cx="12" cy="12" r="2.8" fill="currentColor"/>`,
};

export function orderIconSvg(key: OrderIconKey, size = 20): string {
  return `<svg class="gi gi-${key}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">${ORDER_BODIES[key]}</svg>`;
}

// ---------------------------------------------------------------------------
// 3. 战斗属性 / 事件微图标（16×16，用于战况卡片与交战反馈）
// ---------------------------------------------------------------------------

const STAT_BODIES: Record<StatIconKey, string> = {
  cqc: `<path d="M8 1.5L9.7 6.2L14 3.5L11.4 7.9L14.8 10L11 10.6L12.6 13.8H3.4L5 10.6L1.2 10L4.6 7.9L2 3.5L6.3 6.2Z" fill="currentColor"/>`,
  house: `<path d="M8 2.2L2 7.4h1.8V13.8h3.1v-3.6h2.2v3.6h3.1V7.4H14Z" fill="currentColor"/>`,
  topAttack: `<path d="M12.8 2.2L9 6l.9.9 3.8-3.8Z M8.6 6.4l.8-2.2 1.4 1.4Z" fill="currentColor"/>
    <path d="M2.2 11.4l1.5-2h3.4l.9-1h2.4l.6 1h2.8v1H10.6l.6 1H2.2Z" fill="currentColor"/>
    <rect x="2.2" y="11.8" width="8.6" height="2" rx="1" fill="currentColor"/>`,
  kineticArmor: `<path d="M8.5 2.2L13.6 3.8v4.3c0 3.1-2.1 5.3-5.1 6.3-3-1-5.1-3.2-5.1-6.3V3.8Z" fill="currentColor" opacity=".22" stroke="currentColor" stroke-width="1.35"/>
    <path d="M2 3.2l5.6 5.6M6.8 6.4l1.4 2.4-2.4-1.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>`,
  heatArmor: `<path d="M8.5 2.2L13.6 3.8v4.3c0 3.1-2.1 5.3-5.1 6.3-3-1-5.1-3.2-5.1-6.3V3.8Z" fill="currentColor" opacity=".22" stroke="currentColor" stroke-width="1.35"/>
    <path d="M5.6 5.2l1.6 1.8 1.8-1.4-.7 2.2 2 1-2.2.7.5 2.1-1.9-1.3-1.8 1.2.6-2.1-1.8-1.1 2.1-.6Z" fill="currentColor"/>`,
  penetration: `<path d="M8 2L3 3.6v4.3c0 3.1 2 5.3 5 6.3l-.9-3.1 1.6-1.9L7.1 7l1.3-2.5L8 2Z" fill="currentColor"/>
    <path d="M9.6 2.5L13 3.6v4.3c0 2.8-1.6 4.9-4.1 5.9l1.3-3-1.6-1.8 1.7-2.2Z" fill="currentColor" opacity=".75"/>`,
  optics: `<circle cx="4.8" cy="8.4" r="2.6" stroke="currentColor" stroke-width="1.5"/><circle cx="11.2" cy="8.4" r="2.6" stroke="currentColor" stroke-width="1.5"/><path d="M7.2 7.2h1.6" stroke="currentColor" stroke-width="1.5"/>`,
  stealth: `<path d="M2.2 8s2.2-3.6 5.8-3.6S13.8 8 13.8 8s-2.2 3.6-5.8 3.6S2.2 8 2.2 8Z" stroke="currentColor" stroke-width="1.4"/><path d="M3 13L13 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>`,
  aps: `<path d="M13 2.2v11.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M2.2 8h5.2M5.6 6.2L7.8 8 5.6 9.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M9.8 5l1.6 2.1L10 8l1.4 1.1L9.8 11" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"/>`,
  radar: `<path d="M4.2 11.8A5.6 5.6 0 0 1 11.8 4.2Z" fill="currentColor"/><path d="M6.4 12.2l1.6-2 2.2 3.2H5.6Z" fill="currentColor"/><path d="M10.4 3.4a4.2 4.2 0 0 1 2.2 2.2M11.6 1.8a6.2 6.2 0 0 1 2.6 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>`,
  laser: `<path d="M8 2.2v2.6M8 11.2v2.6M2.2 8h2.6M11.2 8h2.6M4 4l1.8 1.8M10.2 10.2L12 12M12 4l-1.8 1.8M5.8 10.2L4 12" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/>`,
  skull: `<path d="M8 2.1c-3.1 0-5.2 2-5.2 4.8 0 1.6.7 2.8 1.7 3.6v2.1h7v-2.1c1-.8 1.7-2 1.7-3.6 0-2.8-2.1-4.8-5.2-4.8Z" fill="currentColor"/><circle cx="6.2" cy="7.4" r="1.15" fill="#131614"/><circle cx="9.8" cy="7.4" r="1.15" fill="#131614"/><path d="M6.4 11.2v1.6M8 11.2v1.6M9.6 11.2v1.6" stroke="#131614" stroke-width="1"/>`,
  ammo: `<path d="M2.6 3h6.4c1.8 0 3.2.5 4 1.2-.8.7-2.2 1.2-4 1.2H2.6ZM2.6 6.8h6.4c1.8 0 3.2.5 4 1.2-.8.7-2.2 1.2-4 1.2H2.6ZM2.6 10.6h6.4c1.8 0 3.2.5 4 1.2-.8.7-2.2 1.2-4 1.2H2.6Z" fill="currentColor"/>`,
  fire: `<path d="M8.6 1.8c.4 2.5-1.5 3.8-1.5 5.4 0 .9.6 1.6 1.3 1.8.2-1 .9-1.9 1.6-2.4 1.4 1.2 2.2 2.9 2.2 4.5 0 2.3-1.8 3.7-4.2 3.7s-4.2-1.5-4.2-3.9c0-2.6 1.8-4.7 3.4-6.3.6-.6 1.2-1.5 1.4-2.8Z" fill="currentColor"/>`,
  fuel: `<rect x="4" y="2.4" width="8" height="11.2" rx="1.4" fill="currentColor"/><path d="M3.6 5.4h8.8M3.6 10.6h8.8" stroke="#131614" stroke-width="1.1"/><path d="M8 6.4c.9 1.1 1.4 1.8 1.4 2.3a1.4 1.4 0 0 1-2.8 0c0-.5.5-1.2 1.4-2.3Z" fill="#131614"/>`,
  cargoInf: `<path d="M3.2 6.8a3.6 3.6 0 0 1 7.2 0v.6H3.2ZM2.4 13.6c.2-2.5 1.8-3.9 4.4-3.9s4.2 1.4 4.4 3.9Z" fill="currentColor"/><path d="M12.6 4.4v3.4M10.9 6.1h3.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>`,
  cargoVeh: `<path d="M2 10.5l1.2-3.5h5.6l1.2 3.5v2H2Z" fill="currentColor"/><circle cx="3.8" cy="12.5" r="1.3" fill="#131614"/><circle cx="8.2" cy="12.5" r="1.3" fill="#131614"/><path d="M12.6 4.6v3.4M10.9 6.3h3.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>`,
  cargoSup: `<path d="M2.2 6.8L8.1 3.6L13.8 6.4V9.6L7.9 12.8L2.2 10Z" fill="currentColor"/><path d="M2.2 6.8L7.9 9.6L13.8 6.4M7.9 9.6V12.8" stroke="#131614" stroke-width="1.1"/>`,
  man: `<circle cx="8" cy="4.4" r="2.5" fill="currentColor"/><path d="M3.2 14c.3-3.1 2.1-4.6 4.8-4.6s4.5 1.5 4.8 4.6Z" fill="currentColor"/>`,
};

export function statIconSvg(key: StatIconKey, size = 14): string {
  return `<svg class="gi-stat gi-stat-${key}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" aria-hidden="true">${STAT_BODIES[key]}</svg>`;
}

// ---------------------------------------------------------------------------
// 4. 战术光标全集（32×32 SVG data-URI，严格遵循原版「折角军用指针 + 右下角微徽章」）
// ---------------------------------------------------------------------------

const POINTER_MARKUP = `<path d="M2 2L14 9.5L8.6 10.6L6.6 15.6Z" fill="#070a09" stroke="#070a09" stroke-width="2.1" stroke-linejoin="round"/>
  <path d="M2 2L8.6 10.6L6.6 15.6Z" fill="#f8f5ec"/>
  <path d="M2 2L14 9.5L8.6 10.6Z" fill="#c9cec8"/>`;

const CURSOR_BADGES: Record<CursorKind, string> = {
  default: "",
  attack: `<g transform="translate(13 13)">
    <circle cx="8" cy="8" r="5.6" fill="#0a0e0c" fill-opacity=".65" stroke="#080c0a" stroke-width="2.6"/>
    <circle cx="8" cy="8" r="5.2" stroke="#ff3b30" stroke-width="1.8"/>
    <path d="M8 0.8v3M8 12.2v3M0.8 8h3M12.2 8h3" stroke="#080c0a" stroke-width="2.8"/>
    <path d="M8 0.8v3M8 12.2v3M0.8 8h3M12.2 8h3" stroke="#ff3b30" stroke-width="1.6"/>
    <circle cx="8" cy="8" r="1.4" fill="#ff3b30"/>
  </g>`,
  fast: `<g transform="translate(13 13)">
    <path d="M5.4 1.5L1.8 14.5h12.4L10.6 1.5Z" fill="#080c0a" fill-opacity=".85" stroke="#080c0a" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M5.4 2.2L2.5 14h2.1L7 2.2ZM10.6 2.2L13.5 14h-2.1L9 2.2Z" fill="#f7f4eb"/>
    <path d="M8 3.2v2M8 7v2.4M8 11.2v2.2" stroke="#f0c786" stroke-width="1.4" stroke-linecap="round"/>
  </g>`,
  reverse: `<g transform="translate(12 13)">
    <path d="M16 4.8H8.4V2.4L3.2 6l5.2 3.6V7.2H16Z" fill="#f8f5ec" stroke="#080c0a" stroke-width="2.1" paint-order="stroke fill"/>
    <path d="M4.2 12.6l1.3-1.8h4.2l1-1h2.6l.6 1h2.4v1h-2.6l.5.8Z" fill="#f8f5ec" stroke="#080c0a" stroke-width="1.8" paint-order="stroke fill"/>
    <rect x="4" y="12.8" width="9" height="2" rx="1" fill="#f0c786" stroke="#080c0a" stroke-width="1.4" paint-order="stroke fill"/>
  </g>`,
  fire: `<g transform="translate(13 13)">
    <path d="M8 1L9.9 6.2L14.5 3.4L11.7 8.1L15.4 10.6L11.2 11.1L12.8 14.4H3.2L4.8 11.1L0.6 10.6L4.3 8.1L1.5 3.4L6.1 6.2Z" fill="#ff9f43" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill" stroke-linejoin="round"/>
    <path d="M8 5.2L9.3 8.8L11.5 10L9.5 12H6.5L4.5 10L6.7 8.8Z" fill="#fff7d6"/>
  </g>`,
  smoke: `<g transform="translate(13 13)">
    <path d="M4.8 12.4a3.2 3.2 0 0 1-.4-6.3A3.9 3.9 0 0 1 11.4 4.9a3.4 3.4 0 0 1 1.6 6.4c-.9.7-2.2 1.1-3.6 1.1Z" fill="#e6efee" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill"/>
  </g>`,
  house: `<g transform="translate(13 13)">
    <path d="M8 1.5L1.2 7.2h2V14.4h3.2v-3.8h3.2v3.8h3.2V7.2h2Z" fill="#3ee07a" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill" stroke-linejoin="round"/>
  </g>`,
  houseEnemy: `<g transform="translate(13 13)">
    <path d="M8 1.5L1.2 7.2h2V14.4h3.2v-3.8h3.2v3.8h3.2V7.2h2Z" fill="#ff3b30" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill" stroke-linejoin="round"/>
  </g>`,
  forest: `<g transform="translate(13 13)">
    <path d="M10.4 2L7.4 6.8h1.5L6.6 11h7.6l-2.3-4.2h1.5Z" fill="#2cc268" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill" stroke-linejoin="round"/>
    <path d="M5.6 3.5L2.6 8.2h1.5L1.8 12.4h7.6L7.1 8.2h1.5Z" fill="#4fe689" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill" stroke-linejoin="round"/>
  </g>`,
  cover: `<g transform="translate(13 13)">
    <path d="M8 1.6L13.6 3.5v4.6c0 3.3-2.2 5.6-5.6 6.7C4.6 13.7 2.4 11.4 2.4 8.1V3.5Z" fill="#3ee07a" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill" stroke-linejoin="round"/>
  </g>`,
  load: `<g transform="translate(13 13)">
    <path d="M7.5 2.4H13.5v11.2H7.5" stroke="#080c0a" stroke-width="3.4" stroke-linecap="square"/>
    <path d="M7.5 2.4H13.5v11.2H7.5" stroke="#eef5f0" stroke-width="1.8" stroke-linecap="square"/>
    <path d="M1.6 8h6.4M5.8 5.2L9 8l-3.2 2.8" stroke="#080c0a" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M1.6 8h6.4M5.8 5.2L9 8l-3.2 2.8" stroke="#4fe689" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`,
  unload: `<g transform="translate(13 13)">
    <path d="M8.5 2.4H2.5v11.2h6" stroke="#080c0a" stroke-width="3.4" stroke-linecap="square"/>
    <path d="M8.5 2.4H2.5v11.2h6" stroke="#eef5f0" stroke-width="1.8" stroke-linecap="square"/>
    <path d="M7.2 5.2L13.6 8L7.2 10.8Z" fill="#f0c786" stroke="#080c0a" stroke-width="2.1" paint-order="stroke fill"/>
  </g>`,
  laser: `<g transform="translate(13 13)">
    <path d="M8 1.4v3M8 11.6v3M1.4 8h3M11.6 8h3M3.4 3.4l2.2 2.2M10.4 10.4l2.2 2.2M12.6 3.4l-2.2 2.2M5.6 10.4l-2.2 2.2" stroke="#080c0a" stroke-width="2.8" stroke-linecap="round"/>
    <path d="M8 1.4v3M8 11.6v3M1.4 8h3M11.6 8h3M3.4 3.4l2.2 2.2M10.4 10.4l2.2 2.2M12.6 3.4l-2.2 2.2M5.6 10.4l-2.2 2.2" stroke="#ff3b30" stroke-width="1.6" stroke-linecap="round"/>
    <circle cx="8" cy="8" r="2" fill="#ff3b30" stroke="#080c0a" stroke-width="1.2"/>
  </g>`,
  resupply: `<g transform="translate(13 13)">
    <path d="M1.8 6.8L8.1 3.4L14.2 6.4V9.8L7.9 13.2L1.8 10.2Z" fill="#d9f2e1" stroke="#080c0a" stroke-width="2.2" paint-order="stroke fill"/>
    <path d="M1.8 6.8L7.9 9.8L14.2 6.4M7.9 9.8V13.2" stroke="#080c0a" stroke-width="1.1"/>
  </g>`,
  impossible: `<g transform="translate(13 13)">
    <circle cx="8" cy="8" r="5.6" fill="#180d0d" fill-opacity=".75" stroke="#080c0a" stroke-width="2.8"/>
    <circle cx="8" cy="8" r="5.5" stroke="#ff3b30" stroke-width="2"/>
    <path d="M4.2 11.8L11.8 4.2" stroke="#ff3b30" stroke-width="2" stroke-linecap="round"/>
  </g>`,
};

const cursorCache = new Map<CursorKind, string>();

/** 返回带热点的 CSS cursor 值（缓存，零重复序列化） */
export function tacticalCursorCss(kind: CursorKind): string {
  const hit = cursorCache.get(kind);
  if (hit) return hit;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none">${POINTER_MARKUP}${CURSOR_BADGES[kind]}</svg>`;
  const value = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 2, ${kind === "default" ? "default" : "crosshair"}`;
  cursorCache.set(kind, value);
  return value;
}

export function cursorSvgMarkup(kind: CursorKind, size = 32): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true">${POINTER_MARKUP}${CURSOR_BADGES[kind]}</svg>`;
}
