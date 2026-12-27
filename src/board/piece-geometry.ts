import type { Appearance } from "../appearance.ts";

export type BoardStyle = Appearance["board"];
export type PieceMode = "plan" | "replay";
export interface PieceGeometry {
  /** 四边相对投影点的外扩量。投影点可以偏离外框中心。 */
  readonly layout: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number };
  /** 框选只认剪影的稳定中心。文字和战损标记不改变框选点。 */
  readonly selectionPoint: { readonly x: number; readonly y: number };
  /** 主点击区域，相对投影点。状态图标可额外显示提示。 */
  readonly hits: readonly { x: number; y: number; width: number; height: number }[];
  /** 独立棋子的名字可比驻楼占位更宽，用来计算深色模式下的名称避让。 */
  readonly nameBounds?: { x: number; y: number; width: number; height: number };
  readonly roofClearance: number;
  /** 名称收起后底托可向上靠拢的距离。剪影仍在同一投影点。 */
  readonly roofLift?: number;
  readonly stackOffset: { readonly x: number; readonly y: number };
}

export interface PieceMetrics {
  readonly mode: PieceMode;
  readonly name: string;
  readonly maxWidth: number;
  readonly iconHeight: number;
}

/** 对齐原有标牌的名称占位和行距。军标 SVG 自带高度，和游戏剪影不同。 */
export function classicGeometry(m: PieceMetrics, compact: boolean, inRow = false): PieceGeometry {
  const plan = m.mode === "plan";
  // 同楼并排固定为四字母短名的占位。间隔由排版层另外添加。
  const cell = plan ? 58 : 54;
  const width = inRow || (!plan && compact) ? cell : Math.max(cell, plan
    ? Math.min(m.maxWidth, m.name.length * 6.5 + 12)
    : Math.min(m.maxWidth - 8, m.name.length * 6.2 + 10));
  const below = inRow ? 16 : !plan && compact ? 5 : 5 + 2 + (plan ? 11 : 10.5) * 1.15;
  const h = plan ? 28 : 23;
  const y = -m.iconHeight - below + h / 2;
  const w = plan ? 54 : 44;
  const half = inRow ? cell / 2 : Math.max(24, Array.from(m.name).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 6 : 3.2), 6));
  return {
    layout: { left: width / 2, right: width / 2, top: plan ? 48 : 42, bottom: 0 },
    selectionPoint: { x: 0, y },
    nameBounds: compact ? undefined : { x: -half, y: -19, width: 2 * half, height: 19 },
    hits: [{ x: -w / 2, y: y - h / 2, width: w, height: h }],
    roofClearance: 26, roofLift: 13, stackOffset: { x: 6, y: -3.5 },
  };
}

/** 左侧预留四个部件，右侧留名称。收名和截断都不挪动剪影。 */
export function sideGeometry(m: PieceMetrics, compact: boolean, inRow = false): PieceGeometry {
  // 窄版先缩小剪影，至少给名称保留 28px。
  const w = Math.min(m.maxWidth - 19 - 6 - 28, m.mode === "plan" ? 54 : 44);
  const left = w / 2 + 19;
  const nameX = w / 2 + 6;
  const nameWidth = Math.min(m.maxWidth - left - nameX,
    inRow ? 4 * 7 + 12 : Array.from(m.name).reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 12 : 7), 12));
  const hits = [{ x: -w / 2, y: -47, width: w, height: 32 }];
  if (!compact) hits.push({ x: nameX, y: -40, width: nameWidth, height: 18 });
  return {
    layout: { left, right: compact && !inRow ? w / 2 + 4 : nameX + nameWidth, top: 62, bottom: 0 },
    selectionPoint: { x: 0, y: -31 },
    hits, nameBounds: hits[1], roofClearance: 24, stackOffset: { x: 7, y: -4 },
  };
}
