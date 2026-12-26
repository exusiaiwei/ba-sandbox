// 规划图和本地试验使用相同的战场输入，独立于 UI、回放和房间。
import type { SmokePuff } from "./heightfield.ts";
import type { Mark } from "./scene-contract.ts";

/** 默认单团烟幕半径（引擎 m，界面直径 180 m） */
export const DEFAULT_SMOKE_R = 45;

/** 把烟幕标注（单点或拖拽烟墙线段）展开成若干重叠烟团 */
export function smokePuffs(pts: [number, number][], r = DEFAULT_SMOKE_R): SmokePuff[] {
  if (!pts.length) return [];
  if (pts.length === 1) return [{ x: pts[0][0], y: pts[0][1], r }];
  const out: SmokePuff[] = [];
  const step = Math.max(r * 0.85, 10);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(len / step));
    const start = i === 1 ? 0 : 1;
    for (let k = start; k <= n; k++) {
      const t = k / n;
      out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, r });
    }
  }
  return out;
}

type Buildings = {
  hasBuilding(index: number): boolean;
  findBuilding(x: number, y: number, radius: number, options: {
    includeNonEnterable: boolean;
    includeDestroyed: boolean;
  }): { idx: number } | null | undefined;
};

/** 旧方案可能没有建筑编号，恢复建筑时与生成遮挡时使用同一个坐标回退。 */
export function rubbleIndex(mark: Mark, buildings: Buildings) {
  return mark.bldIdx !== undefined && buildings.hasBuilding(mark.bldIdx)
    ? mark.bldIdx
    : buildings.findBuilding(...mark.pts[0], 25, { includeNonEnterable: true, includeDestroyed: true })?.idx;
}

/** 仅处理本场景的标记。空列表也要产生空输入，以便撤销最后一团烟或一栋废墟。 */
export function planningInputs(marks: readonly Mark[], buildings?: Buildings) {
  const smokes: SmokePuff[] = [];
  const rubbleIds: number[] = [];
  for (const mark of marks) {
    if (mark.type === "smoke") {
      for (const puff of smokePuffs(mark.pts, mark.r ?? DEFAULT_SMOKE_R)) smokes.push(puff);
    } else if (mark.type === "rubble") {
      if (!buildings) throw new Error("缺少该地图的建筑索引，无法解析废墟");
      const idx = rubbleIndex(mark, buildings);
      if (idx !== undefined) rubbleIds.push(idx);
    }
  }
  return { smokes, rubbleIds };
}
