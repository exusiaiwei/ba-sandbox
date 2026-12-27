// 只用于同一浏览器的 local-default。旧文件、旧房间及跨环境导入仍走通用迁移预览。
import { buildingTop, readBuildings, type BuildingData } from "./buildings.ts";
import type { Environment } from "./environment.ts";
import { loadMapBuffer, type MapInfo } from "./maps.ts";
import { makePlan, planMarkProblem, type PlanDocument } from "./plan-document.ts";
import type { Mark } from "./scene-contract.ts";

// 重构前的发布包 (a76279c)。限定目标数据，不能凭游戏版本号推定旧档来源。
export function supportsLocalRecovery(site: Environment) {
  return site.source === "site" && site.channel === "release" && site.gameVersion === "1.5.0.1"
    && site.unitsRevision === "d14ee8b57098dfbe" && site.mapSetRevision === "c959b0631f8170c3";
}

async function buildingsFor(slug: string, signal?: AbortSignal) {
  const [json, buffer] = await Promise.all(["map.json", "buildings.bin"].map(file => loadMapBuffer(slug, file, signal)));
  const info: MapInfo = JSON.parse(new TextDecoder().decode(json));
  if (info.slug !== slug) throw new Error("地图名称不符");
  return readBuildings(info, buffer);
}

// 旧版吸附坐标按 0.1 米保存。楼号也要与中心坐标相符，同一位置的多栋楼不能只凭位置猜测。
function checkBuildings(data: BuildingData, marks: Mark[], rejected: Map<Mark, string>) {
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

export async function recoverLocalDraft(original: PlanDocument, site: Environment, signal?: AbortSignal,
  loadBuildings = buildingsFor): Promise<PlanDocument> {
  if (!supportsLocalRecovery(site) || original.documentId !== "local-default" || original.envId !== null) {
    throw new Error("这份方案需要手动核对");
  }
  const rejected = new Map<Mark, string>();
  const byMap = new Map<string, Mark[]>();
  const maps = new Map(site.maps.map(m => [m.slug, m]));
  for (const mark of original.marks) {
    const map = maps.get(mark.map);
    const reason = planMarkProblem(mark, site);
    if (reason) rejected.set(mark, reason);
    else if (!map || !site.mapRevisions[mark.map]) rejected.set(mark, "当前版本没有这张地图");
    else if (mark.pts.some(([x, y]) => x < 0 || y < 0 || x > map.size[0] || y > map.size[1])) {
      rejected.set(mark, "位置超出地图范围");
    } else if (mark.type === "unit" && (mark.garrison || mark.roof !== undefined)
        && site.catalog.unitDef(mark.unitId)?.type !== "Infantry") {
      rejected.set(mark, "无法确认驻楼单位");
    } else if (mark.type === "rubble" || mark.bldIdx !== undefined || mark.roof !== undefined || mark.garrison) {
      const group = byMap.get(mark.map) ?? [];
      group.push(mark);
      byMap.set(mark.map, group);
    }
  }
  // 逐图校验，避免同时持有多份建筑数据。下载失败时允许稍后重试。
  for (const [slug, group] of byMap) {
    signal?.throwIfAborted();
    let data: BuildingData;
    try {
      data = await loadBuildings(slug, signal);
    } catch {
      signal?.throwIfAborted();
      for (const mark of group) rejected.set(mark, "建筑数据暂时不可用，可从旧方案原件重新恢复");
      continue;
    }
    checkBuildings(data, group, rejected);
  }
  signal?.throwIfAborted();
  const copy = makePlan(site, original.marks.filter(m => !rejected.has(m)));
  copy.source = { documentId: original.documentId, envId: null, mapRevisions: {} };
  if (rejected.size) copy.unresolved = original.marks.filter(m => rejected.has(m)).map(mark => ({
    mark: structuredClone(mark), envId: null, mapRevision: null, reason: rejected.get(mark)!,
  }));
  return copy;
}
