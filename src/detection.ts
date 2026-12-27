// 规划和回放的单目标发现距离。地形遮挡、林厚与烟幕由同一场景的 HeightField 另行判定。
import { FOREST, type HeightField, type VisionRules } from "./heightfield.ts";

/** 固定翼目标按实际离地高度选观瞄档。没有该档数据时沿用另一档。 */
export function planeOptics(low: number, high: number, altitude: number) {
  return altitude > 65 ? high || low : low || high;
}

export function targetVisibility(
  hf: Pick<HeightField, "rules" | "cover">, x: number, y: number, stealth: number,
  airborne: boolean, inBuilding: boolean, firing: boolean,
): number {
  const rules = hf.rules;
  const cover = airborne ? 1 : inBuilding ? rules.buildingCover : hf.cover(x, y) === FOREST ? rules.forestCover : 1;
  // 单位表的 stealth 直接乘在发现距离上，如 0.8 对应开阔地 80% 的观瞄距离。
  return Math.min(rules.maxAntiVisible, stealth * (firing ? rules.firingReveal : 1) / cover);
}

export function detectionRange(rules: VisionRules, optics: number, visibility: number): number {
  return optics > 0 ? Math.max(rules.minDetectDist, optics * visibility) : 0;
}
