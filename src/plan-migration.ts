// 预览不操作 Store。只有经确认的 marks 才能写入新文档。无法确认的标记保留原始值。
import type { Environment } from "./environment.ts";
import { estimateRoute } from "./route.ts";
import type { Mark } from "./store.ts";
import { resolveUnit, type UnitDef, type UnitModOpt, type Weapon } from "./units.ts";

export interface UnresolvedMark {
  mark: Mark;
  reason: string;
  envId: string | null;
  mapRevision: string | null;
}

interface Origin {
  documentId: string;
  envId: string | null;
  unitsRevision?: string;
  mapRevisions: Record<string, string>;
}

export interface MigrationDocument extends Origin {
  marks: readonly Mark[];
  unresolved?: readonly UnresolvedMark[];
}

export interface MigrationCopy {
  source: Origin;
  marks: Mark[];
  unresolved: UnresolvedMark[];
}

type SourceTable = Pick<Environment, "catalog" | "unitsRevision">;
export type MigrationMode = "defaults" | "preserve";

export interface MigrationReport extends MigrationCopy {
  rows: { status: "same" | "changed" | "unresolved"; map: string; label: string; detail: string }[];
}

const markNames: Record<Mark["type"], string> = {
  arrow: "箭头", pen: "笔迹", area: "区域", ring: "范围", mark: "标点",
  unit: "单位", smoke: "烟幕", supply: "补给", rubble: "废墟",
};

const names = (ws: Weapon[] = []) => ws.map(w => w.n).join("、") || "无";
const weapons = (ws: Weapon[] = []) => ws.map(w => JSON.stringify([w.n, w.a])).sort();
const equipment = (u: UnitDef) => JSON.stringify([weapons(u.weapons), [...u.ab ?? []].sort()]);
const configuration = (o: UnitModOpt) =>
  JSON.stringify([o.n, o.rn, o.sfx, weapons(o.w), [...o.ab ?? []].sort(), !!o.rep]);

function describe(before: UnitDef, after: UnitDef) {
  const notes: string[] = [];
  if (before.cost !== after.cost) notes.push(before.cost + " → " + after.cost + " 点");
  if (before.arm?.[0] !== after.arm?.[0]) notes.push("生命 " + (before.arm?.[0] ?? "?") + " → " + (after.arm?.[0] ?? "?"));
  if (before.men !== after.men) notes.push("编制 " + (before.men ?? "?") + " → " + (after.men ?? "?") + " 人");
  if (before.name !== after.name) notes.push("现名 " + after.name);
  const changed: string[] = [];
  const check = (name: string, field: (u: UnitDef) => unknown) => {
    if (JSON.stringify(field(before)) !== JSON.stringify(field(after))) changed.push(name);
  };
  check("装甲", u => u.arm?.slice(1));
  check("视野", u => u.vision);
  check("机动", u => u.speed);
  check("隐蔽", u => u.stealth);
  check("尺寸", u => [u.h, u.len, u.wid]);
  check("能力", u => u.ab);
  if (changed.length) notes.push(changed.join("、") + "有变化");
  if (JSON.stringify(weapons(before.weapons)) !== JSON.stringify(weapons(after.weapons))) {
    if (names(before.weapons) === names(after.weapons)) notes.push("弹种有变化");
    else notes.push("武器 " + names(before.weapons) + " → " + names(after.weapons));
  } else {
    if (JSON.stringify(before.weapons) !== JSON.stringify(after.weapons)) notes.push("武器参数有变化");
    if (notes.length && after.weapons.length) notes.push("保留 " + names(after.weapons));
  }
  return notes;
}

// 对新增或重排的槽位，只采用唯一能保留完整武器、弹种与能力的组合。
// 不按血量、价格或名称接近程度挑选。用户文件可包含任意多槽位，限制枚举的规模。
function uniqueEquipment(base: UnitDef, fixed: Record<number, number>, wanted: string) {
  const slots = (base.mods ?? []).filter(s => !Object.hasOwn(fixed, s.id));
  const count = slots.reduce((n, s) => n * s.opts.length, 1);
  if (count > 8192) return;
  let match: Record<number, number> | undefined;
  for (let i = 0; i < count; i++) {
    const mods = { ...fixed };
    let n = i;
    for (const slot of slots) {
      mods[slot.id] = slot.opts[n % slot.opts.length].id;
      n = Math.floor(n / slot.opts.length);
    }
    if (equipment(resolveUnit(base, mods)) !== wanted) continue;
    if (match) return;
    match = mods;
  }
  return match;
}

function copyUnit(mark: Mark, from: UnitDef, to: UnitDef, mode: MigrationMode) {
  if (from.type !== to.type || from.nation !== to.nation ||
      (from.baseName ?? from.name) !== (to.baseName ?? to.name)) return "同编号单位的名称、阵营或类型不符";

  // 先验证原配置，避免 resolveUnit 对无效选项回退到默认挂载。
  for (const [slot, id] of Object.entries(mark.mods ?? {})) {
    if (!from.mods?.find(s => String(s.id) === slot)?.opts.some(o => o.id === id)) {
      return "原单位表缺少槽位 " + slot + " 的选项 " + id;
    }
  }
  let choices: Record<number, number> = {};
  const notes: string[] = [];
  for (const slot of from.mods ?? []) {
    const explicit = mark.mods?.[slot.id];
    const old = slot.opts.find(o => o.id === (explicit ?? slot.def))!;
    const dest = to.mods?.find(s => s.id === slot.id && s.slot === slot.slot);
    const same = dest?.opts.find(o => o.id === old.id && configuration(o) === configuration(old));
    if (explicit !== undefined && !same) return "无法核实已选挂载 " + slot.slot + " · " + old.n;
    if (same && (explicit !== undefined || mode === "preserve")) choices[slot.id] = same.id;
    if (explicit !== undefined && explicit === dest?.def && explicit !== slot.def) notes.push(old.n + " 已成为默认配置");
    if (explicit === undefined && (!same || dest?.def !== same.id)) notes.push(slot.slot + " 默认配置有变化");
  }
  const before = resolveUnit(from, mark.mods);
  if (mode === "preserve" && equipment(resolveUnit(to, choices)) !== equipment(before)) {
    const match = uniqueEquipment(to, choices, equipment(before));
    if (!match) return "找不到唯一对应的原配装 · " + names(before.weapons);
    choices = match;
  }
  const mods: Record<number, number> = {};
  for (const slot of to.mods ?? []) {
    const chosen = choices[slot.id] ?? slot.def;
    if (chosen !== slot.def) {
      mods[slot.id] = chosen;
      if (mark.mods?.[slot.id] !== chosen) notes.push("沿用 " + slot.opts.find(o => o.id === chosen)!.n);
    }
  }
  notes.push(...describe(before, resolveUnit(to, mods)));
  return { mods: Object.keys(mods).length ? mods : undefined, notes };
}

export function previewPlan(doc: MigrationDocument, target: Environment, options: {
  mode: MigrationMode;
  source?: SourceTable;
  trustLegacyCoordinates?: boolean;
}): MigrationReport {
  const revision = doc.unitsRevision ?? (doc.envId === target.envId ? target.unitsRevision : undefined);
  const table = options.source ?? (revision === target.unitsRevision ? target : undefined);
  if (revision && table && revision !== table.unitsRevision) throw new Error("所选单位表与方案记录的修订不符");
  const source: Origin = {
    documentId: doc.documentId, envId: doc.envId, mapRevisions: { ...doc.mapRevisions },
    unitsRevision: revision ?? table?.unitsRevision,
  };
  const report: MigrationReport = { source, marks: [], unresolved: structuredClone([...(doc.unresolved ?? [])]), rows: [] };
  const maps = new Map(target.maps.map(m => [m.slug, m]));
  const unitCache = new Map<string, ReturnType<typeof copyUnit>>();
  for (const mark of doc.marks) {
    const map = mark.map;
    const entry = maps.get(map);
    const oldRevision = Object.hasOwn(doc.mapRevisions, map) ? doc.mapRevisions[map] : null;
    const from = mark.type === "unit" && table?.catalog.unitDef(mark.unitId);
    const label = mark.type === "unit" ? (from && from.name || "单位") + " #" + mark.unitId
      : mark.route ? "机动路线" : mark.label || markNames[mark.type];
    const reject = (reason: string) => {
      report.rows.push({ status: "unresolved", map, label, detail: reason });
      report.unresolved.push({ mark: structuredClone(mark), envId: doc.envId, mapRevision: oldRevision, reason });
    };
    if (!entry || !target.mapRevisions[map]) { reject("站点缺少此地图"); continue; }
    // 当前规划没有运输/占点实体。保留带外部引用的原记录，不能把乘员直接当作地面单位。
    if (["carrierId", "transportId", "passengers", "cargo", "transport", "cargoIds"].some(k => Object.hasOwn(mark, k))) {
      reject("运输关系需重新核对"); continue;
    }
    if (["capId", "captureId", "capIndex", "objectiveId"].some(k => Object.hasOwn(mark, k))) {
      reject("占点引用需重新核对"); continue;
    }
    const notes: string[] = [];
    if (oldRevision !== target.mapRevisions[map]) {
      if (mark.type === "rubble" || mark.bldIdx !== undefined || mark.roof !== undefined || mark.garrison) {
        reject("地图修订无法核对，不能沿用旧建筑或驻楼位置"); continue;
      }
      if (mark.route) { reject("地形与道路未核实，需重新规划路线"); continue; }
      if (oldRevision) { reject("地图修订有变化，无法核对坐标"); continue; }
      if (!options.trustLegacyCoordinates) { reject("原方案缺少地图修订"); continue; }
      notes.push("按站点同名地图解释坐标");
    }
    if (mark.route && !estimateRoute(mark.pts, mark.route)) { reject("路线采样或车速无效"); continue; }
    let next = mark;
    if (mark.type === "unit") {
      const to = target.catalog.unitDef(mark.unitId);
      if (!table) { reject("请指定原单位表"); continue; }
      if (!from || !to) { reject("单位编号未能在两份表中对应"); continue; }
      const key = JSON.stringify([mark.unitId, mark.mods]);
      let result = unitCache.get(key);
      if (!result) {
        result = copyUnit(mark, from, to, options.mode);
        unitCache.set(key, result);
      }
      if (typeof result === "string") { reject(result); continue; }
      next = { ...mark, mods: result.mods };
      if (!next.mods) delete next.mods;
      if (!revision) notes.push("按指定单位表解释");
      notes.push(...result.notes);
    }
    report.marks.push(structuredClone(next));
    report.rows.push({ status: notes.length ? "changed" : "same", map, label,
      detail: notes.join(" · ") || (mark.route ? "保留路线采样和原车速" : "可直接复制") });
  }
  return report;
}
