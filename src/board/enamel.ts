// 微缩珐琅标牌三通道母版（R=等宽抽壳骨线, G=连续空腔釉权, B=精细度自适应外墨边）前端实时染色参考实现。

export const ENAMEL_FINISHES = [
  "engraved", "airy", "bright-bone", "m1-soft", "ivory-token", "painted", "cloisonne", "white-bone",
  "glaze-thin", "glaze-medium", "glaze-rich",
  "ivory-wire", "porcelain-rim", "porcelain-wash",
] as const;
export type EnamelFinish = typeof ENAMEL_FINISHES[number];
export const GLAZE_STRENGTH = { "glaze-thin": .15, "glaze-medium": .30, "glaze-rich": .55 } as const;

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

const engravedFinishes = {
  engraved: ENGRAVED, airy: AIRY,
  "bright-bone": { rimOpacity: .98, rimTight: .24, glazeAlpha: .8, glazeTint: .42, boneLift: .2 },
};

interface Coat { color: RGB; alpha: number }
interface Recipe {
  rim: RGB;
  opacity: (halo: number) => number;
  // 透釉由空腔权重决定浓度，实心漆随高度变化。两者都保留母版原有的细孔。
  glaze?: (weight: number) => Coat;
  row(t: number): { line: RGB; fill?: Coat; wash?: Coat; innerRim?: RGB; openLine?: RGB };
}

function edge(start: number, span: number, opacity: number) {
  return (halo: number) => {
    const u = Math.max(0, Math.min(1, (halo - start) / span));
    return u * u * (3 - 2 * u) * opacity;
  };
}

function recipe(base: RGB, finish: EnamelFinish | EnamelRenderConfig): Recipe {
  const lum = base.r * .299 + base.g * .587 + base.b * .114;
  const pure = boostDarkPreservingChroma(base);
  const light = (k: number) => mixRgb(pure, WARM_IVORY, k);
  const dark = (k: number) => mixRgb(pure, DARK_INK, k);
  switch (finish) {
    case "glaze-thin":
    case "glaze-medium":
    case "glaze-rich": {
      // 精雕的黑边和分级底釉不变。只在有釉的部位罩一层手涂漆，骨线少量跟随顶光。
      const engraved = recipe(base, "engraved");
      const painted = recipe(base, "painted");
      const strength = GLAZE_STRENGTH[finish];
      return {
        ...engraved,
        row(t) {
          const brush = painted.row(t);
          return {
            line: mixRgb(engraved.row(t).line, brush.line, strength * .35),
            wash: { color: brush.fill!.color, alpha: strength },
          };
        },
      };
    }
    case "m1-soft": {
      const vivid = mixRgb(base, WARM_IVORY, lum < 50 ? .44 : lum < 95 ? .24 : lum < 140 ? .1 : 0);
      const top = mixRgb(vivid, WARM_IVORY, lum > 165 ? .12 : .3);
      const bottom = mixRgb(vivid, WARM_IVORY, lum > 165 ? 0 : .14);
      return {
        rim: DARK_INK, opacity: h => h * .93,
        glaze: w => ({
          color: mixRgb(DARK_INK, vivid, Math.min(.55, w * .62) * (lum > 140 ? .72 : 1)),
          alpha: Math.min(.92, .72 + w * .22),
        }),
        row: t => ({ line: mixRgb(top, bottom, t) }),
      };
    }
    case "ivory-token": {
      const top = light(.12), bottom = dark(.28), ink = dark(.52);
      return {
        rim: DARK_INK, opacity: edge(.06, .34, .88),
        row(t) {
          const ivory = mixRgb({ r: 253, g: 249, b: 237 }, { r: 214, g: 203, b: 180 }, t);
          return { line: ink, openLine: ivory, fill: { color: ivory, alpha: .98 }, innerRim: mixRgb(top, bottom, t) };
        },
      };
    }
    case "ivory-wire":
    case "porcelain-rim":
    case "porcelain-wash": {
      // 白瓷用队色勾出细节，细小开放线也要保留颜色。彩边款把队色移到外缘。
      const rimmed = finish === "porcelain-rim", washed = finish === "porcelain-wash";
      const top = rimmed ? { r: 242, g: 235, b: 217 } : WARM_IVORY;
      const shade = rimmed ? { r: 195, g: 184, b: 164 } : { r: 222, g: 212, b: 193 };
      const ridge = light(.10), foot = dark(washed ? .32 : .21);
      return {
        rim: DARK_INK, opacity: rimmed ? edge(.07, .35, .91) : edge(.22, .58, .96),
        row(t) {
          const ivory = mixRgb(top, shade, t);
          const wire = mixRgb(ridge, foot, t);
          const body = washed ? mixRgb(ivory, pure, .22 + .13 * t) : ivory;
          return {
            line: rimmed ? mixRgb(ivory, dark(.48), .66) : wire,
            fill: { color: body, alpha: .98 },
            innerRim: rimmed ? wire : washed ? dark(.25) : undefined,
            openLine: rimmed ? mixRgb(ivory, WARM_IVORY, .24) : wire,
          };
        },
      };
    }
    case "painted": {
      const bronze = { r: 28, g: 24, b: 19 };
      const top = light(.28), shade = mixRgb(pure, bronze, .38);
      const brush = light(.54), wash = dark(.62);
      return {
        rim: bronze, opacity: edge(.16, .68, .98),
        row(t) {
          const body = t < .45 ? mixRgb(top, pure, t / .45) : mixRgb(pure, shade, (t - .45) / .55);
          const line = t < .36 ? mixRgb(body, brush, .62) : mixRgb(body, wash, .48);
          return { line, fill: { color: body, alpha: .98 } };
        },
      };
    }
    case "cloisonne": {
      const top = light(.24), bottom = dark(.26), ridge = light(.56), foot = light(.34);
      return {
        rim: BLACK_RIM, opacity: edge(.22, .66, .96),
        row: t => ({ line: mixRgb(ridge, foot, t), fill: { color: mixRgb(top, bottom, t ** 1.1), alpha: .96 } }),
      };
    }
    case "white-bone": {
      const top = dark(.12), bottom = dark(.44);
      const silver = mixRgb(WARM_IVORY, pure, .2), foot = mixRgb(WARM_IVORY, pure, .32);
      return {
        rim: dark(.56), opacity: edge(.24, .62, .95),
        row: t => ({ line: mixRgb(silver, foot, t), fill: { color: mixRgb(top, bottom, t), alpha: .94 } }),
      };
    }
  }
  const cfg = typeof finish === "string" ? engravedFinishes[finish] : finish;
  const top = light(lum > 165 ? cfg.boneLift * .45 : cfg.boneLift);
  const bottom = light(lum > 165 ? 0 : cfg.boneLift * .35);
  return {
    rim: BLACK_RIM, opacity: edge(cfg.rimTight, Math.max(.18, .88 - cfg.rimTight), cfg.rimOpacity),
    glaze: w => ({
      color: mixRgb(DARK_INK, pure, Math.min(.65, w * cfg.glazeTint * 1.45) * (lum > 145 ? .68 : 1)),
      alpha: Math.min(.95, cfg.glazeAlpha * .78 + w * cfg.glazeAlpha * .28),
    }),
    row: t => ({ line: mixRgb(top, bottom, t) }),
  };
}

/** 同一份 CV v2 母版只解码一次。所有工艺共用通道、阈值与合成顺序。 */
export function renderEnamelMaster(
  srcData: Uint8ClampedArray,
  w: number,
  h: number,
  hex: string,
  finish: EnamelFinish | EnamelRenderConfig = ENGRAVED,
  useTabletopPalette = true,
): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(w * h * 4);
  const base = hexToRgb(useTabletopPalette ? mapTabletopColor(hex) : hex);
  const paint = recipe(base, finish);
  const rim = Float64Array.from({ length: 256 }, (_, i) => paint.opacity(i / 255));
  const glaze = paint.glaze;
  const coats = glaze && Array.from({ length: 256 }, (_, i) => glaze(i / 255));
  const inner = edge(.34, .44, .98);

  for (let y = 0; y < h; y++) {
    const t = y / Math.max(1, h - 1);
    const { line, fill, wash, innerRim, openLine } = paint.row(t);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const o = (row + x) * 4;
      const bone = srcData[o] / 255;
      const weight = srcData[o + 1], halo = srcData[o + 2];
      const filled = weight / 255 > .04;
      let a = rim[halo];
      let r = paint.rim.r * a, g = paint.rim.g * a, b = paint.rim.b * a;
      if (innerRim && (halo / 255 - .34) / .44 > .01) {
        const ra = inner(halo / 255);
        r = innerRim.r * ra + r * (1 - ra);
        g = innerRim.g * ra + g * (1 - ra);
        b = innerRim.b * ra + b * (1 - ra);
        a = ra + a * (1 - ra);
      }
      if (filled) {
        const { color: gc, alpha: ga } = fill ?? coats![weight];
        r = gc.r * ga + r * (1 - ga);
        g = gc.g * ga + g * (1 - ga);
        b = gc.b * ga + b * (1 - ga);
        a = ga + a * (1 - ga);
        if (wash) {
          r += (wash.color.r - r) * wash.alpha;
          g += (wash.color.g - g) * wash.alpha;
          b += (wash.color.b - b) * wash.alpha;
          a += (1 - a) * wash.alpha;
        }
      }

      if (bone > 0.01) {
        const lineC = !filled && openLine ? openLine : line;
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
