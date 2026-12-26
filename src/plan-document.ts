// 文件只描述方案与来源。解析未知版本不等于选择当前环境解释它。
import type { Environment } from "./environment.ts";
import { estimateRoute } from "./route.ts";
import type { Mark } from "./store.ts";

export interface PlanOrigin {
  documentId: string;
  envId: string | null;
  mapRevisions: Record<string, string>;
  unitsRevision?: string;
}

export interface UnresolvedMark {
  mark: Mark;
  reason: string;
  envId: string | null;
  mapRevision: string | null;
}

export interface PlanDocument extends PlanOrigin {
  format: "ba-sandbox";
  version: 2;
  title?: string;
  createdAt?: number;
  marks: Mark[];
  source?: PlanOrigin;
  unresolved?: UnresolvedMark[];
}

const types = new Set(["pen", "arrow", "area", "ring", "mark", "unit", "smoke", "supply", "rubble"]);
const colors = new Set(["own", "enemy", "warn", "route", "neutral"]);
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
const index = (v: number) => Number.isSafeInteger(v) && v >= 0;
const optional = <T>(v: T | undefined, valid: (x: T) => boolean) => v === undefined || valid(v);

function check(ok: unknown, where: string): asserts ok {
  if (!ok) throw new Error(`方案内容无效（${where}）`);
}

function validateMark(m: Mark) {
  check(record(m) && text(m.id) && text(m.map) && types.has(m.type) && colors.has(m.color)
    && Number.isFinite(m.at), "标记");
  check(Array.isArray(m.pts) && m.pts.length > 0 && m.pts.every(p =>
    Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)), "标记坐标");
  check(optional(m.r, n => Number.isFinite(n) && n >= 0) && optional(m.yaw, Number.isFinite)
    && optional(m.roof, Number.isFinite) && optional(m.bldIdx, index)
    && optional(m.garrison, v => typeof v === "boolean") && optional(m.alt, v => v === "high" || v === "low")
    && optional(m.label, v => typeof v === "string") && optional(m.by, v => typeof v === "string"), "标记属性");
  if (m.type === "unit") check(m.unitId !== undefined && index(m.unitId), "单位编号");
  if (m.mods !== undefined) {
    check(record(m.mods) && Object.entries(m.mods).every(([k, v]) =>
      String(Number(k)) === k && index(Number(k)) && index(v)), "单位改装");
  }
  if (m.route !== undefined) {
    check(record(m.route) && optional(m.route.vehicle, v => typeof v === "string")
      && Array.isArray(m.route.speed) && Array.isArray(m.route.legs), "机动路线");
  }
}

function validateOrigin(origin: PlanOrigin) {
  check(record(origin) && text(origin.documentId) && (origin.envId === null || text(origin.envId))
    && optional(origin.unitsRevision, text), "文档或环境引用");
  check(record(origin.mapRevisions) && Object.entries(origin.mapRevisions).every(([map, rev]) => text(map) && text(rev)),
    "地图修订");
}

export function validatePlan(plan: PlanDocument) {
  check(plan?.format === "ba-sandbox" && plan.version === 2, "文件版本");
  validateOrigin(plan);
  check(optional(plan.title, v => typeof v === "string") && optional(plan.createdAt, Number.isFinite), "标题或日期");
  if (plan.source !== undefined) validateOrigin(plan.source);
  check(Array.isArray(plan.marks), "标记列表");
  const ids = new Set<string>();
  for (const mark of plan.marks) {
    validateMark(mark);
    check(!ids.has(mark.id), "标记 ID 重复");
    ids.add(mark.id);
    if (plan.envId !== null) check(Object.hasOwn(plan.mapRevisions, mark.map), "缺少标记所在地图修订");
  }
  if (plan.unresolved !== undefined) {
    check(Array.isArray(plan.unresolved), "待确认列表");
    for (const entry of plan.unresolved) {
      check(record(entry) && text(entry.reason) && (entry.envId === null || text(entry.envId))
        && (entry.mapRevision === null || text(entry.mapRevision)), "待确认标记来源");
      validateMark(entry.mark);
    }
  }
  return plan;
}

export function makePlan(site: Environment, marks: readonly Mark[], documentId: string = crypto.randomUUID()): PlanDocument {
  return validatePlan({
    format: "ba-sandbox", version: 2, documentId, envId: site.envId, mapRevisions: { ...site.mapRevisions },
    unitsRevision: site.unitsRevision, marks: structuredClone([...marks]),
  });
}

/** 旧数组和第一版文件从未记录过游戏版本，导入时不能用当前版本号补全。 */
export function parsePlan(input: string): PlanDocument {
  const data = JSON.parse(input, (k, v) => {
    check(k !== "__proto__", "字段名");
    return v;
  });
  if (data?.version === 2) return validatePlan(data);
  const rows = Array.isArray(data) ? data : data?.marks;
  check((data?.format === undefined || data.format === "ba-sandbox")
    && (data?.version === undefined || data.version === 1) && Array.isArray(rows), "文件版本");
  return validatePlan({
    format: "ba-sandbox", version: 2, documentId: crypto.randomUUID(), envId: null, mapRevisions: {},
    marks: rows.map(m => ({ ...m, id: m?.id ?? crypto.randomUUID(), at: m?.at ?? Date.now() })),
  });
}

export function serializePlan(plan: PlanDocument): string {
  return JSON.stringify(validatePlan(plan), null, 1);
}

/** 当前规划还没有这些实体，不能悄悄把乘员当成地面单位。 */
export function unresolvedReference(mark: Mark): string | undefined {
  if (["carrierId", "transportId", "passengers", "cargo", "transport", "cargoIds"].some(k => Object.hasOwn(mark, k))) {
    return "运输关系需重新核对";
  }
  if (["capId", "captureId", "capIndex", "objectiveId"].some(k => Object.hasOwn(mark, k))) {
    return "占点引用需重新核对";
  }
}

/** 仅兼容的方案可以直接合并或打开。迁移工具可以先解析文件，另行核对目录。 */
export function assertPlanCompatible(plan: PlanDocument, site: Environment): void {
  validatePlan(plan);
  if (!plan.envId || plan.envId !== site.envId) throw new Error("方案环境未知或不匹配，请先预览迁移");
  if (plan.unitsRevision && plan.unitsRevision !== site.unitsRevision) throw new Error("方案单位表修订不匹配");
  for (const [slug, rev] of Object.entries(plan.mapRevisions)) {
    if (site.mapRevisions[slug] !== rev) throw new Error(`方案地图修订不匹配（${slug}）`);
  }
  for (const m of plan.marks) {
    const reason = unresolvedReference(m);
    if (reason) throw new Error(reason);
    if (m.route && !estimateRoute(m.pts, m.route)) throw new Error("路线采样或车速无效");
    if (m.type !== "unit") continue;
    const def = site.catalog.unitDef(m.unitId);
    if (!def) throw new Error(`当前单位表缺少单位 #${m.unitId}`);
    for (const [slot, opt] of Object.entries(m.mods ?? {})) {
      if (!def.mods?.find(s => s.id === Number(slot))?.opts.some(o => o.id === opt)) {
        throw new Error(`单位 #${m.unitId} 改装不匹配`);
      }
    }
  }
}
