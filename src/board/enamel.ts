// 微缩珐琅标牌三通道母版（R=等宽抽壳骨线, G=连续空腔釉权, B=精细度自适应外墨边）前端实时染色参考实现。

export interface EnamelRenderConfig {
  /** 纯黑紧包边不透明度（0..1），定稿 0.97 */
  rimOpacity: number;
  /** 外黑边紧度阈值（越大越细紧），定稿 0.28 */
  rimTight: number;
  /** 内腔釉面不透明度（0..1），定稿 0.78 */
  glazeAlpha: number;
  /** 内腔着阵营色浓度（0..0.65），定稿 0.38 */
  glazeTint: number;
  /** 骨线顶部微提亮（0..0.35），定稿 0.12（仅顶光轻提，不洗粉原色） */
  boneLift: number;
}

/** 定稿配方：黑边·精雕（配合 CSS `filter: drop-shadow(0 1px 1.4px rgba(4, 6, 5, 0.72))`） */
export const ENGRAVED: Readonly<EnamelRenderConfig> = {
  rimOpacity: 0.97,
  rimTight: 0.28,
  glazeAlpha: 0.78,
  glazeTint: 0.38,
  boneLift: 0.12,
};

/** 备选配方：黑边·清透（大兵团更透气版本） */
export const AIRY: Readonly<EnamelRenderConfig> = {
  rimOpacity: 0.95,
  rimTight: 0.36,
  glazeAlpha: 0.58,
  glazeTint: 0.24,
  boneLift: 0.10,
};

/**
 * 10 人回放「战棋珐琅统一色板」映射（严格保留原版 10 个报点色相槽位，
 * 统一明度与烤漆质感，并把 4 个友军绿微微往翡翠/孔雀青绿偏冷，避开暖草地与低模树撞色）。
 */
export const TABLETOP_COLOR_MAP: Readonly<Record<string, string>> = {
  "#0023da": "#4e88e0", // 本人蓝 → 战棋群青蓝
  "#46d2ff": "#5cc6e0", // 移交天青
  "#00ff66": "#38d698", // 友1 亮绿 → 翡翠薄荷绿
  "#008f0e": "#26b092", // 友2 中绿 → 孔雀青绿
  "#b9fa74": "#bce86e", // 友3 浅绿 → 清柠亮绿
  "#062b00": "#3b8f82", // 友4 深绿 → 深青松绿
  "#e52c23": "#df4f42", // 敌1 正红 → 朱砂砖红
  "#ffb606": "#f0be42", // 敌2 亮黄 → 琥珀金黄
  "#6a0400": "#b8495a", // 敌3 暗红 → 勃艮第酒红
  "#dc7a76": "#eb8a84", // 敌4 淡粉 → 珊瑚玫瑰粉
  "#fe5403": "#f07c36", // 敌5 亮橙 → 暖烤漆橘
  // 规划沙盘默认 4 色
  "#3b8bf6": "#4e88e0",
  "#ef4444": "#df4f42",
  "#f5c518": "#f0be42",
  "#22c55e": "#38d698",
};

interface RGB { r: number; g: number; b: number }

const WARM_IVORY: RGB = { r: 253, g: 249, b: 239 }; // 对齐标牌文字 --paper: #fdf9ef
const DARK_INK: RGB = { r: 10, g: 14, b: 11 };      // 对齐标牌名字描边 rgba(10, 14, 11, 0.9)
const BLACK_RIM: RGB = { r: 6, g: 8, b: 7 };

export function normalizeHex(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return "#4e88e0";
}

function hexToRgb(hex: string): RGB {
  const n = parseInt(normalizeHex(hex).slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
  };
}

/** 将游戏原版 Hex 映射到战棋珐琅统一色板（保留原色相槽位） */
export function mapTabletopColor(rawHex: string): string {
  const norm = normalizeHex(rawHex);
  return TABLETOP_COLOR_MAP[norm] ?? norm;
}

/** 仅对极暗原色（lum < 82，如原版 #0023DA / #062B00 / #6A0400）保饱和度拉明度，不掺白洗粉 */
export function boostDarkPreservingChroma(c: RGB): RGB {
  const lum = c.r * 0.299 + c.g * 0.587 + c.b * 0.114;
  if (lum >= 82) return c;
  const r = c.r / 255, g = c.g / 255, b = c.b / 255;
  const max = Math.max(r, g, b);
  const targetMax = Math.max(max, lum < 45 ? 0.94 : 0.86);
  const scale = max > 1e-4 ? targetMax / max : 1;
  let nr = Math.min(1, r * scale), ng = Math.min(1, g * scale), nb = Math.min(1, b * scale);
  const newLum = (nr * 0.299 + ng * 0.587 + nb * 0.114) * 255;
  if (newLum < 96) {
    const need = (96 - newLum) / 255;
    if (nb >= nr && nb >= ng) { ng = Math.min(1, ng + need * 0.65); nr = Math.min(1, nr + need * 0.28); }
    else if (nr >= ng && nr >= nb) { ng = Math.min(1, ng + need * 0.42); nb = Math.min(1, nb + need * 0.16); }
    else { nr = Math.min(1, nr + need * 0.22); nb = Math.min(1, nb + need * 0.24); }
  }
  return { r: Math.round(nr * 255), g: Math.round(ng * 255), b: Math.round(nb * 255) };
}

/**
 * 将 208×108 三通道标准母版（RGBA ImageData：R=bone, G=glaze, B=halo）合成为最终染好色的 RGBA ImageData。
 */
export function renderEnamelMaster(
  srcData: Uint8ClampedArray,
  w: number,
  h: number,
  hex: string,
  cfg: EnamelRenderConfig = ENGRAVED,
  useTabletopPalette = true,
): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(w * h * 4);
  const base = hexToRgb(useTabletopPalette ? mapTabletopColor(hex) : hex);
  const lum = base.r * 0.299 + base.g * 0.587 + base.b * 0.114;
  const pure = boostDarkPreservingChroma(base);

  const topLift = lum > 165 ? cfg.boneLift * 0.45 : cfg.boneLift;
  const botLift = lum > 165 ? 0 : cfg.boneLift * 0.35;
  const lineTop = mixRgb(pure, WARM_IVORY, topLift);
  const lineBot = mixRgb(pure, WARM_IVORY, botLift);
  const brightScale = lum > 145 ? 0.68 : 1.0;
  const spanRim = Math.max(0.18, 0.88 - cfg.rimTight);

  for (let y = 0; y < h; y++) {
    const t = y / Math.max(1, h - 1);
    const lineC = mixRgb(lineTop, lineBot, t);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const o = (row + x) * 4;
      const bone = srcData[o] / 255;
      const glaze = srcData[o + 1] / 255;
      const halo = srcData[o + 2] / 255;

      // 1. 锐利纯黑紧包边
      const u = Math.max(0, Math.min(1, (halo - cfg.rimTight) / spanRim));
      let a = u * u * (3 - 2 * u) * cfg.rimOpacity;
      let r = BLACK_RIM.r * a;
      let g = BLACK_RIM.g * a;
      let b = BLACK_RIM.b * a;

      // 2. 三级连续空腔釉面（小孔洞 glaze≈0 自动透暗空）
      if (glaze > 0.04) {
        const gs = Math.min(0.65, glaze * cfg.glazeTint * 1.45) * brightScale;
        const gc = mixRgb(DARK_INK, pure, gs);
        const ga = Math.min(0.95, cfg.glazeAlpha * 0.78 + glaze * cfg.glazeAlpha * 0.28);
        r = gc.r * ga + r * (1 - ga);
        g = gc.g * ga + g * (1 - ga);
        b = gc.b * ga + b * (1 - ga);
        a = ga + a * (1 - ga);
      }

      // 3. 顶层等宽纯正原色骨线
      if (bone > 0.01) {
        const ba = Math.min(1, bone);
        r = lineC.r * ba + r * (1 - ba);
        g = lineC.g * ba + g * (1 - ba);
        b = lineC.b * ba + b * (1 - ba);
        a = ba + a * (1 - ba);
      }

      if (a > 0.002) {
        const inv = 1 / a;
        dst[o] = Math.min(255, Math.round(r * inv));
        dst[o + 1] = Math.min(255, Math.round(g * inv));
        dst[o + 2] = Math.min(255, Math.round(b * inv));
        dst[o + 3] = Math.min(255, Math.round(a * 255));
      }
    }
  }
  return dst;
}
