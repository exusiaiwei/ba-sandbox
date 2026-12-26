// 文件边界校验。单位表可来自用户本机，表里的值不能靠 TypeScript 断言直接传入渲染层。
import { CAT_ORDER, type UnitCatalogData, type Weapon } from "./units.ts";

const validId = (v: number) => Number.isSafeInteger(v) && v >= 0;
const scalar = (v: number) => Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER;
const count = (v: number) => scalar(v) && v >= 0;
const text = (v: string) => typeof v === "string" && !/[<>\0]/.test(v);

const tuple = (values: number[], length: number) =>
  Array.isArray(values) && values.length === length && values.every(count);
const optional = <T>(value: T | undefined, valid: (v: T) => boolean) => value === undefined || valid(value);
const tags = (values: string[]) => Array.isArray(values) && values.every(text);

function check(ok: unknown, where: string) {
  if (!ok) throw new Error(`单位表内容无效（${where}）`);
}

function ids(rows: readonly { id: number }[], where: string) {
  const seen = new Set<number>();
  check(Array.isArray(rows), where);
  for (const row of rows) {
    check(validId(row?.id) && !seen.has(row.id), `${where} ID 缺失或重复`);
    seen.add(row.id);
  }
  return seen;
}

function weapons(rows: Weapon[]) {
  return Array.isArray(rows) && rows.every(w => w && text(w.n) && text(w.a) && tuple(w.r, 3)
    && count(w.min) && count(w.pen) && typeof w.g === "boolean" && typeof w.at === "boolean");
}

/** 只接受沙盘单位表格式。规则、地图、资源路径等由站点控制。 */
export function validateUnitData(value: unknown, nations: readonly string[] = ["us", "ru"]): UnitCatalogData {
  const nation = (v: string) => typeof v === "string" && /^[a-z][a-z0-9_-]{0,23}$/.test(v) && nations.includes(v);
  const data = value as UnitCatalogData;
  check(data && Array.isArray(data.units) && data.units.length && Array.isArray(data.specs), "缺少单位表或专精表");
  const { units, specs, gameVersion, artillerySmoke } = data;
  check(gameVersion === undefined || (text(gameVersion) && /^[\w.+-]{1,64}$/.test(gameVersion)), "gameVersion");
  const knownSpecs = ids(specs, "专精");
  for (const s of specs) {
    check(nation(s.nation) && text(s.name) && text(s.nameZh) && text(s.shortZh), `专精 #${s.id}`);
  }
  ids(units, "单位");
  for (const u of units) {
    const key = `单位 #${u.id}`;
    check(text(u.name) && u.name.trim() && text(u.role) && nation(u.nation) && CAT_ORDER.includes(u.cat)
      && ["Vehicle", "Infantry", "Helicopter", "Plane"].includes(u.type)
      && optional(u.baseName, text) && optional(u.label, text) && optional(u.baseLabel, text)
      && optional(u.hidden, v => typeof v === "boolean"), key);
    check([u.h, u.len, u.wid, u.cost, u.stealth].every(count) && u.stealth > 0
      && tuple(u.vision, 3) && tuple(u.speed, 2) && optional(u.arm, a => tuple(a, 3))
      && optional(u.men, validId) && optional(u.ab, tags) && optional(u.baseAb, tags), `${key} 属性`);
    check(Array.isArray(u.specs) && u.specs.every(id => knownSpecs.has(id)), `${key} 专精引用`);
    check(weapons(u.weapons) && optional(u.baseW, weapons), `${key} 武器`);
    if (u.mods !== undefined) {
      ids(u.mods, `${key} 改装槽`);
      for (const m of u.mods) {
        const slot = `${key} 改装槽 #${m.id}`;
        const options = ids(m.opts, slot);
        check(text(m.slot) && options.has(m.def), `${slot} 默认选项`);
        for (const o of m.opts) {
          check(text(o.n) && scalar(o.c) && optional(o.rn, text) && optional(o.sfx, text) && optional(o.lbl, text)
            && optional(o.arm, v => tuple(v, 3)) && optional(o.vis, v => tuple(v, 3)) && optional(o.spd, v => tuple(v, 2))
            && optional(o.men, validId) && optional(o.stl, v => count(v) && v > 0) && optional(o.w, weapons)
            && optional(o.ab, tags) && optional(o.rep, v => typeof v === "boolean"), `${slot} 选项 #${o.id}`);
        }
      }
    }
    if (u.airLaunch !== undefined) {
      const p = u.airLaunch;
      check(p && [p.speed, p.boost, p.highRatio].every(scalar), `${key} 飞行参数`);
    }
    if (u.flight !== undefined) {
      check(Array.isArray(u.flight), `${key} 弹道`);
      for (const a of u.flight) {
        check(a && validId(a.id) && text(a.name) && [20, 30, 40, 200, 300].includes(a.kind)
          && [a.min, a.max, a.velocity].every(count) && optional(a.top, count) && optional(a.accel, count)
          && (a.kind !== 200 || [a.top, a.accel, a.burn, a.ignition, a.guidance, a.turn, a.margin].every(count)),
          `${key} 弹道参数`);
      }
    }
  }
  if (artillerySmoke !== undefined) {
    check(artillerySmoke && typeof artillerySmoke === "object" && !Array.isArray(artillerySmoke), "炮击烟幕");
    for (const [id, s] of Object.entries(artillerySmoke)) {
      check(/^\d+$/.test(id) && s && [s.r, s.speed, s.durMs].every(count), "炮击烟幕参数");
    }
  }
  return { units, specs, gameVersion, artillerySmoke };
}
