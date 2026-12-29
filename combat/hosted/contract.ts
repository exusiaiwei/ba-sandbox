import type { UnitCatalogData } from "../../src/units.ts";
import type { MapData } from "../../src/maps.ts";
import type { Mark } from "../../src/scene-contract.ts";
import type { BuildingHit } from "../../src/buildings.ts";
import type { Frame, Order, Point, Side } from "../room-contract.ts";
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
export type Command = { op: "order"; side: Side; order: Order } | { op: "pause"; paused: boolean };
export type Input = Command | { op: "init"; opening: Opening; cards: ArrayBuffer };
export type Output = { op: "frame"; a: Frame; b: Frame } | { op: "error"; message: string; fatal?: true };

const unitId = (id: unknown): id is string => typeof id === "string" && /^u(?:[1-9]|[1-8][0-9]|9[0-6])$/.test(id);
function inBounds(p: unknown, w: number, h: number): p is Point {
  return Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
    p[0] >= 0 && p[0] <= w && p[1] >= 0 && p[1] <= h;
}
export const inside = ([x, y]: Point, w: number, h: number): Point =>
  [Math.max(0, Math.min(w - .001, x)), Math.max(0, Math.min(h - .001, y))];

export function normalizeOrder(raw: unknown, w: number, h: number): Order | undefined {
  const cmd = raw as Order;
  if (!cmd || !Array.isArray(cmd.ids) || !cmd.ids.length || cmd.ids.length > 64 ||
      (cmd.append !== undefined && typeof cmd.append !== "boolean")) return;
  const { kind, append = false } = cmd, ids = [...cmd.ids];
  if (!ids.every(unitId) || new Set(ids).size !== ids.length) return;
  if (kind === "stop") return { kind, ids };
  if (kind === "attack" && unitId(cmd.target)) return { kind, ids, target: cmd.target, append };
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
