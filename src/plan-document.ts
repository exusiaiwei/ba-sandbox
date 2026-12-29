// 文件只描述方案与来源。解析未知版本不等于选择当前环境解释它。
import type { Environment } from "./environment.ts";
import { packRevision } from "./map-pack-id.ts";
import { markProblem, validateMark } from "./mark-validation.ts";
import type { Mark } from "./scene-contract.ts";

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


const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
const optional = <T>(v: T | undefined, valid: (x: T) => boolean) => v === undefined || valid(v);

function check(ok: unknown, where: string): asserts ok {
  if (!ok) throw new Error(`方案内容无效（${where}）`);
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
    if (plan.envId !== null) {
      // 本机文档的头部可能早于地图导入。包标识自身携带内容修订，移除地图后仍能保留标注。
      const revision = packRevision(mark.map);
      if (revision) check(!Object.hasOwn(plan.mapRevisions, mark.map) || plan.mapRevisions[mark.map] === revision, "地图包修订不匹配");
      else check(Object.hasOwn(plan.mapRevisions, mark.map), "缺少标记所在地图修订");
    }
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

/** 本机快照与导出文件统一使用已验证的标注补齐地图包修订。 */
export function includePackRevisions(plan: PlanDocument): PlanDocument {
  const mapRevisions = { ...plan.mapRevisions };
  if (plan.envId !== null) for (const mark of plan.marks) {
    const revision = packRevision(mark.map);
    if (revision) mapRevisions[mark.map] = revision;
  }
  return { ...plan, mapRevisions };
}

export function makePlan(site: Environment, marks: readonly Mark[], documentId: string = crypto.randomUUID()): PlanDocument {
  return includePackRevisions(validatePlan({
    format: "ba-sandbox", version: 2, documentId, envId: site.envId, mapRevisions: { ...site.mapRevisions },
    unitsRevision: site.unitsRevision, marks: structuredClone([...marks]),
  }));
}

/** 旧数组和第一版文件从未记录过游戏版本，导入时不能用当前版本号补全。 */
function decodePlan(input: string): PlanDocument {
  const data = JSON.parse(input, (k, v) => {
    check(k !== "__proto__", "字段名");
    return v;
  });
  if (data?.version === 2) return data;
  const rows = Array.isArray(data) ? data : data?.marks;
  check((data?.format === undefined || data.format === "ba-sandbox")
    && (data?.version === undefined || data.version === 1) && Array.isArray(rows), "文件版本");
  return {
    format: "ba-sandbox", version: 2, documentId: crypto.randomUUID(), envId: null, mapRevisions: {},
    marks: rows.map(m => ({ ...m, id: m?.id ?? crypto.randomUUID(), at: m?.at ?? Date.now() })),
  };
}

export function parsePlan(input: string): PlanDocument {
  return validatePlan(decodePlan(input));
}

/** 仅手动导入可跳过格式错误的标注。版本、修订、重复 ID 和待核对项仍须整份通过校验。 */
export function parsePlanImport(input: string) {
  const raw = decodePlan(input);
  check(Array.isArray(raw.marks), "标记列表");
  const marks = raw.marks.filter(mark => {
    try { validateMark(mark); return true; }
    catch { return false; }
  });
  return { plan: validatePlan({ ...raw, marks }), skipped: raw.marks.length - marks.length };
}

export function serializePlan(plan: PlanDocument): string {
  return JSON.stringify(includePackRevisions(validatePlan(plan)), null, 1);
}

/** 仅兼容的方案可以直接合并或打开。迁移工具可以先解析文件，另行核对目录。 */
export function assertPlanCompatible(plan: PlanDocument, site: Environment): void {
  validatePlan(plan);
  if (!plan.envId || plan.envId !== site.envId) throw new Error("方案环境未知或不匹配，请先预览迁移");
  if (plan.unitsRevision && plan.unitsRevision !== site.unitsRevision) throw new Error("方案单位表修订不匹配");
  for (const [slug, rev] of Object.entries(plan.mapRevisions)) {
    if ((site.mapRevisions[slug] ?? packRevision(slug)) !== rev) throw new Error(`方案地图修订不匹配（${slug}）`);
  }
  for (const m of plan.marks) {
    const reason = planMarkProblem(m, site);
    if (reason) throw new Error(reason);
  }
}

/** 自动恢复与正式打开使用相同的单位和改装校验。 */
export function planMarkProblem(m: Mark, site: Environment): string | undefined {
  const reason = markProblem(m);
  if (reason || m.type !== "unit") return reason;
  const def = site.catalog.unitDef(m.unitId);
  if (!def) return `当前单位表缺少单位 #${m.unitId}`;
  for (const [slot, opt] of Object.entries(m.mods ?? {})) {
    if (!def.mods?.find(s => s.id === Number(slot))?.opts.some(o => o.id === opt)) {
      return `单位 #${m.unitId} 改装不匹配`;
    }
  }
}
