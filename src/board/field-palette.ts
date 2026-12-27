import { LABEL_COLORS, type LabelColors } from "../replay-colors.ts";
import type { MarkColor } from "../scene-contract.ts";
import { mapTabletopColor } from "./enamel.ts";

export const FIELD_PALETTES = ["classic", "enamel", "atlas", "bright"] as const;
export type FieldPalette = typeof FIELD_PALETTES[number];
export const ORIGINAL_MARKS: Readonly<Record<MarkColor, string>> = {
  own: "#3b8bf6", enemy: "#ef4444", warn: "#f5c518", route: "#22c55e", neutral: "#f1f1f1",
};

// 现版保留各处原有颜色；新方案中同一阵营在规划、实录、战报和部署点共用色源。
function palette(labels: LabelColors, brass: string, fill: number, classic = false) {
  const marks = classic ? ORIGINAL_MARKS : {
    own: labels.player, enemy: labels.enemies[0], warn: labels.enemies[1],
    route: labels.allies[0], neutral: ORIGINAL_MARKS.neutral,
  };
  // 显式选择「游戏原色」时只还原珐琅图标，保留玩家的配色设置。
  const original = new Map<string, string>([[labels.player, LABEL_COLORS.player],
    [labels.transferred, LABEL_COLORS.transferred]]);
  for (const role of ["allies", "enemies"] as const) {
    labels[role].forEach((hex, i) => original.set(hex, LABEL_COLORS[role][i]));
  }
  return { labels, marks, brass, fill, classic, original: (hex: string) => original.get(hex) ?? hex };
}

export const fieldPalettes = {
  classic: palette(LABEL_COLORS, "#ffe08a", .24, true),
  enamel: palette({
    player: mapTabletopColor(LABEL_COLORS.player), transferred: mapTabletopColor(LABEL_COLORS.transferred),
    allies: LABEL_COLORS.allies.map(mapTabletopColor), enemies: LABEL_COLORS.enemies.map(mapTabletopColor),
  }, "#e9c483", .125),
  atlas: palette({
    player: "#6796c6", transferred: "#87c2d4",
    allies: ["#71c6a9", "#45a5a4", "#c5d783", "#4c8a7a"],
    enemies: ["#cc6354", "#dda950", "#a94c64", "#e79a89", "#db8047"],
  }, "#d7bb8d", .09),
  bright: palette({
    player: "#418df5", transferred: "#63d8ff",
    allies: ["#35e69a", "#18bebc", "#bdee70", "#329471"],
    enemies: ["#f44e40", "#ffcb41", "#c33c61", "#ff938d", "#ff812b"],
  }, "#f4ce79", .155),
} as const;

/** 仅供贴地边界与填充使用。小圆角不移动中心，不改占点判定所用的原始多边形。 */
export function objectiveRim(poly: [number, number][]): [number, number][] {
  if (poly.length !== 4) return poly;
  const edge = (i: number) => {
    const a = poly[i], b = poly[(i + 1) % 4];
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  const lengths = poly.map((_, i) => edge(i));
  const radius = Math.min(20, Math.min(...lengths) * .06);
  if (radius < .1) return poly;
  const points: [number, number][] = [];
  poly.forEach(([x, y], i) => {
    const prev = (i + 3) % 4;
    const a = poly[prev], b = poly[(i + 1) % 4];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const u = radius * (1 - t) ** 2 / lengths[prev], v = radius * t ** 2 / lengths[i];
      points.push([x + (a[0] - x) * u + (b[0] - x) * v, y + (a[1] - y) * u + (b[1] - y) * v]);
    }
  });
  return points;
}
