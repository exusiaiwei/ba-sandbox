// 迁移与本机旧档恢复共用位置核对。只读实例表，不需要加载地表和导航。
import { buildingTop, type BuildingData } from "./buildings.ts";
import type { Environment } from "./environment.ts";
import type { Mark } from "./scene-contract.ts";

export function usesBuilding(mark: Mark) {
  return mark.type === "rubble" || mark.bldIdx !== undefined || mark.roof !== undefined || !!mark.garrison;
}

export function locationProblem(mark: Mark, [w, h]: [number, number], site: Environment) {
  if (mark.pts.some(([x, y]) => x < 0 || y < 0 || x > w || y > h)) return "位置超出地图范围";
  if (mark.type === "unit" && (mark.garrison || mark.roof !== undefined)
      && site.catalog.unitDef(mark.unitId)?.type !== "Infantry") return "无法确认驻楼单位";
}

// 旧版吸附坐标按 0.1 米保存。楼号也要与中心坐标相符，同一位置的多栋楼不能只凭位置猜测。
export function checkBuildings(data: BuildingData, marks: Mark[], rejected: Map<Mark, string>) {
  const center = (x: number, y: number) => Math.round(x * 10) + "," + Math.round(y * 10);
  const wanted = new Map<string, number>();
  for (const mark of marks) {
    if (mark.type === "unit") wanted.set(center(...mark.pts[0]), 0);
  }
  for (let i = 0; i < data.count && wanted.size > 0; i++) {
    const { x, y, type } = buildingTop(data, i);
    const key = center(x, y);
    const n = wanted.get(key);
    if (n !== undefined && type.enterable !== false) wanted.set(key, n + 1);
  }
  for (const mark of marks) {
    const key = center(...mark.pts[0]);
    if (mark.type === "rubble") {
      const idx = mark.bldIdx;
      if (idx !== undefined && idx < data.count) {
        const { x, y } = buildingTop(data, idx);
        if (center(x, y) === key) continue;
      }
      rejected.set(mark, "找不到与原位置相符的废墟");
    } else if (mark.type !== "unit" || mark.bldIdx !== undefined || wanted.get(key) !== 1) {
      rejected.set(mark, "无法确定原来驻守的建筑");
    }
  }
}
