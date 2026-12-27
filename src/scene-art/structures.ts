import type { BuildingData, BuildingType } from "../buildings.ts";

// 由 scripts/build_structures.mjs 离线生成，构建时只注入来源完全相符的站点地图。
declare const __SCENIC_BLOCKS__: Record<string, number[]>;
const site = typeof __SCENIC_BLOCKS__ === "undefined" ? {} : __SCENIC_BLOCKS__;

export function siteStructures(slug: string) { return site[slug]; }

/** 仅传给绘制批次。不要将外观扩展写回 BuildingIndex 或作为驻军、拆楼目标。 */
export function scenicStructures(data: BuildingData, extra?: number[]): BuildingData {
  if (!extra?.length) return data;
  const { src, types, count } = data;
  const merged = new Float32Array(src.length + extra.length);
  merged.set(src);
  merged.set(extra, src.length);
  for (let i = src.length + 7; i < merged.length; i += 8) merged[i] += types.length;
  const blocks: BuildingType[] = (["box", "cyl"] as const).map(shape => ({
    name: "scenery", shape, cls: "industrial", enterable: false, boxes: [[0, .5, 0, .5, .5, .5]],
  }));
  return { src: merged, types: [...types, ...blocks], count: count + extra.length / 8 };
}
