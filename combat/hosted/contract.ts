import type { UnitCatalogData } from "../../src/units.ts";
import type { MapData } from "../../src/maps.ts";
import type { Mark } from "../../src/scene-contract.ts";
import type { BuildingHit } from "../../src/buildings.ts";
import type { CardSpec, Frame, Mods, Order, Point, PurchaseSpec, Side } from "../room-contract.ts";
import type { RubbleFootprint, SmokePuff } from "../../src/heightfield.ts";
import type { verifyCombat } from "../binding.ts";

export type Opening = {
  data: MapData;
  rubble: readonly RubbleFootprint[];
  smokes: readonly SmokePuff[];
  profile: Parameters<typeof verifyCombat>[0];
  catalog: UnitCatalogData;
  marks: Mark[];
  houses: Map<string, BuildingHit>;
};
export type Command = { op: "order"; side: Side; order: Order; building?: BuildingHit } | { op: "pause"; paused: boolean };
export type Input = Command | { op: "init"; opening: Opening; cards: ArrayBuffer };
export type Output = { op: "frame"; a: Frame; b: Frame } | { op: "error"; message: string; fatal?: true };

const unitId = (id: unknown): id is string => typeof id === "string" &&
  /^(?:u(?:[1-9]|[1-8][0-9]|9[0-6])|arrival-[1-9]\d{0,14}(?:\/(?:0|[1-9]\d?))?)$/.test(id);
function inBounds(p: unknown, w: number, h: number): p is Point {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    p[0] >= 0 && p[0] <= w && p[1] >= 0 && p[1] <= h;
}
export const inside = ([x, y]: Point, w: number, h: number): Point =>
  [Math.max(0, Math.min(w - .001, x)), Math.max(0, Math.min(h - .001, y))];

export function requestId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(id);
}

export function validMods(value: unknown): value is Mods {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  const entries = Object.entries(value);
  return entries.length <= 64 && entries.every(([k, v]) => /^(?:0|[1-9]\d{0,14})$/.test(k) && Number.isSafeInteger(v) && v >= 0);
}

function cardSpec(spec: CardSpec): CardSpec | undefined {
  if (!spec || !Number.isSafeInteger(spec.unitId) || spec.unitId <= 0 ||
      (spec.mods !== undefined && !validMods(spec.mods))) return;
  return { unitId: spec.unitId, ...(spec.mods && { mods: { ...spec.mods } }) };
}

// 价格、阵营、入口、路径、载重上限等均由托管端解析。计数包含车上未下车的班组。
function purchases(specs: PurchaseSpec[]) {
  if (!Array.isArray(specs) || !specs.length || specs.length > 96) return;
  let count = specs.length;
  const out: PurchaseSpec[] = [];
  for (const spec of specs) {
    const row: PurchaseSpec | undefined = cardSpec(spec);
    if (!row) return;
    if (spec.freight !== undefined) {
      if (!Number.isFinite(spec.freight) || spec.freight < 0) return;
      row.freight = spec.freight;
    }
    if (spec.passengers !== undefined) {
      if (!Array.isArray(spec.passengers) || (count += spec.passengers.length) > 96) return;
      row.passengers = [];
      for (const rider of spec.passengers) {
        const card = cardSpec(rider);
        if (!card) return;
        row.passengers.push(card);
      }
    }
    out.push(row);
  }
  return out;
}

export function normalizeOrder(raw: unknown, w: number, h: number, guard: (id: unknown) => boolean = unitId): Order | undefined {
  const cmd = raw as Order;
  if (!cmd) return;
  const { kind } = cmd;
  if (kind === "reinforce") {
    if (!requestId(cmd.request) || !inBounds(cmd.point, w, h)) return;
    const batch = purchases(cmd.purchases);
    if (batch) return { kind, request: cmd.request, point: inside(cmd.point, w, h), purchases: batch };
    return;
  }
  if (!Array.isArray(cmd.ids) || !cmd.ids.length || cmd.ids.length > 64) return;
  const ids = [...cmd.ids];
  if (!ids.every(guard) || new Set(ids).size !== ids.length) return;
  if (kind === "refit") {
    if (ids.length === 1 && requestId(cmd.request) && validMods(cmd.mods))
      return { kind, request: cmd.request, ids: [ids[0]], mods: { ...cmd.mods } };
    return;
  }
  if (kind === "unload") {
    if (cmd.point === undefined) return { kind, ids };
    if (inBounds(cmd.point, w, h)) return { kind, ids, point: inside(cmd.point, w, h) };
    return;
  }
  const { append = false } = cmd;
  if (typeof append !== "boolean") return;
  if (kind === "stop") return { kind, ids };
  if (kind === "attack" && cmd.target && guard(cmd.target)) return { kind, ids, target: cmd.target, append };
  if ((kind === "move" || kind === "attackMove") && inBounds(cmd.point, w, h))
    return { kind, ids, point: inside(cmd.point, w, h), append };
}

export function roster(marks: readonly Mark[], slug: string, w: number, h: number) {
  const chosen = marks.filter(m => m.map === slug && m.type === "unit" && (m.color === "own" || m.color === "enemy"));
  if (chosen.length > 96) throw Error("对战最多支持 96 个单位，请精简部署后重试");
  if (!chosen.some(m => m.color === "own") || !chosen.some(m => m.color === "enemy"))
    throw Error("请先在当前地图为蓝方和红方各放置至少一个单位");
  return chosen.map((m, i): Mark => {
    const pos = m.pts?.[0];
    if (!inBounds(pos, w, h) || !Number.isSafeInteger(m.unitId) || (m.yaw != null && !Number.isFinite(m.yaw)) ||
        (m.roof != null && !Number.isFinite(m.roof)) || (m.alt != null && m.alt !== "high" && m.alt !== "low"))
      throw Error("有单位的部署数据无效，请检查位置或重新放置");
    // 不传递标注 ID、作者、标签。给双方同一份短编号，实际可见性另行裁决。
    return { id: "u" + (i + 1), type: "unit", pts: [inside(pos, w, h)], map: slug, at: 0,
      color: m.color, unitId: m.unitId, mods: m.mods, garrison: m.garrison, roof: m.roof, alt: m.alt, yaw: m.yaw };
  });
}
