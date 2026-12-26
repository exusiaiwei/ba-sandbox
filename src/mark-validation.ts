import { estimateRoute } from "./route.ts";
import type { Mark } from "./scene-contract.ts";

const types = new Set(["pen", "arrow", "area", "ring", "mark", "unit", "smoke", "supply", "rubble"]);
const colors = new Set(["own", "enemy", "warn", "route", "neutral"]);
const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
const index = (v: number) => Number.isSafeInteger(v) && v >= 0;
const optional = <T>(v: T | undefined, valid: (x: T) => boolean) => v === undefined || valid(v);

function check(ok: unknown, where: string): asserts ok {
  if (!ok) throw new Error(`方案内容无效（${where}）`);
}

export function validateMark(m: Mark) {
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

/** 编辑、打开和迁移共用。旧档仍可解析，无法解释的标记留给迁移预览。 */
export function markProblem(mark: Mark): string | undefined {
  if (["carrierId", "transportId", "passengers", "cargo", "transport", "cargoIds"].some(k => Object.hasOwn(mark, k))) {
    return "运输关系需重新核对";
  }
  if (["capId", "captureId", "capIndex", "objectiveId"].some(k => Object.hasOwn(mark, k))) {
    return "占点引用需重新核对";
  }
  if (mark.type === "smoke" && mark.r !== undefined && !(mark.r > 0)) return "烟幕半径必须大于 0";
  if (mark.route && !estimateRoute(mark.pts, mark.route)) return "路线采样或车速无效";
}
