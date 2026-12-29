import type { UnitCatalog } from "../src/units.ts";
import type { Card, Gun } from "./engine/engagement.ts";

type PackedCard = Omit<Card,"guns"> & { guns:number[] };
type Config = {
  base: PackedCard;
  slots: [number, number, ...number[]][];
  rows: number[];
  variants: Partial<{ [K in keyof PackedCard]: PackedCard[K] | null }>[];
};
type Pack = { sha256:string; guns:Gun[]; units:Config[] };

// Hash the actual loaded snapshot as well as the original file. A matching
// manifest alone cannot establish which options are in memory.
export function catalogSnapshot(catalog: UnitCatalog) {
  return JSON.stringify([catalog.gameVersion, catalog.units, catalog.specs, catalog.replaySmokeAmmo()]);
}

// The catalogue belongs to the unit library, never to a reinforcement ticket,
// a checkpoint or a mark on the editable board.
const definitions = new WeakMap<Card, {config:Config; guns:Gun[]; catalog?:UnitCatalog}>();

function checkLoadout(card: Card, catalog: UnitCatalog) {
  const u = catalog.resolve(card.id, card.mods);
  if (!u || u.hidden || u.name !== card.name || u.nation !== card.nation || u.cost !== card.cost ||
      u.men !== card.roster?.length || u.stealth !== card.stealth || !u.arm || u.arm[0] !== card.hp ||
      u.arm[1] !== card.armor[0][0] || u.arm[2] !== card.armor[0][1] ||
      u.speed[0] !== card.speed[0] || u.speed[1] !== card.speed[1] ||
      u.vision[0] !== card.optics || u.vision[1] !== card.lowOptics || u.vision[2] !== card.highOptics ||
      u.weapons.some(w => !card.guns.some(g => g.name === w.n && g.ammo === w.a) && !card.unsupported?.includes(w.a)))
    throw Error("战斗卡与单位配置不匹配 · " + card.name);
}

export function readCatalog(pack:Pack, catalog?:UnitCatalog) {
  if (catalog && pack.units.length !== catalog.units.filter(u => !u.hidden).length)
    throw Error("战斗卡与可部署单位数量不匹配");
  const invalidGun = (i: number) => !Number.isInteger(i) || !(pack.guns[i]?.quantity > 0);
  const cards = new Map<number,Card>();
  for (const config of pack.units) {
    const {base,slots,rows,variants}=config;
    if (catalog) {
      const unit = catalog.unitDef(base.id);
      const expected = unit?.mods?.map(m => [m.id, m.def, ...m.opts.filter(o => o.id !== m.def).map(o => o.id)]) ?? [];
      if (!unit || unit.hidden || JSON.stringify(slots) !== JSON.stringify(expected))
        throw Error("战斗卡与改装槽不匹配 · " + base.name);
    }
    if (cards.has(base.id) || base.mods !== undefined || base.guns.some(invalidGun) ||
        rows[0]!==0 || rows.some(i => !Number.isInteger(i) || !variants[i]) || Object.keys(variants[0]).length ||
        variants.some(v => "id" in v || "mods" in v || ("guns" in v && (!v.guns || v.guns.some(invalidGun)))) ||
        rows.length!==slots.reduce((n,s)=>n*(s.length-1),1))
      throw Error("无效的推演配置表 · "+base.name);
    const card = {...base,guns:base.guns.map(i=>pack.guns[i])};
    if (catalog) checkLoadout(card, catalog);
    cards.set(card.id,card);
    definitions.set(card,{config,guns:pack.guns,catalog});
  }
  return cards;
}

export function configuredCard(base:Card, mods?:Card["mods"]):Card|undefined {
  if (mods === undefined) return base;
  if (!mods || typeof mods !== "object" || Array.isArray(mods)) return;
  if (Object.keys(mods).length===0) return base;
  const entry=definitions.get(base);
  if (!entry) return;
  const {config,guns}=entry;
  if (Object.keys(mods).some(k=>!config.slots.some(([slot])=>String(slot)===k))) return;
  // Same mixed-radix order as configurations() in derive.mjs.
  let index=0;
  const selected:Record<number,number>={};
  for (const slot of config.slots) {
    const [key,def]=slot;
    const value=Object.hasOwn(mods,key) ? mods[key] : def;
    const choice=slot.indexOf(value,1)-1;
    if (choice<0) return;
    index=index*(slot.length-1)+choice;
    if (choice) selected[key]=value;
  }
  if (!index) return base;
  const patch=config.variants[config.rows[index]];
  if (!patch) return;
  const data={...config.base,...patch};
  for (const key of Object.keys(patch) as (keyof PackedCard)[]) if (data[key]===null) delete data[key];
  const card=data as PackedCard;
  const result = {...card, guns:card.guns.map(i=>guns[i]), mods:selected};
  if (entry.catalog) checkLoadout(result, entry.catalog);
  return result;
}

export function* configurations(base:Card) {
  const slots=definitions.get(base)?.config.slots??[];
  function* walk(at:number,mods:Record<number,number>):Generator<Card> {
    if (at===slots.length) {
      const match=configuredCard(base,mods);
      if (!match) throw Error("配置表缺项 · "+base.name);
      yield match;
      return;
    }
    const [key,,...alternatives]=slots[at];
    yield* walk(at+1,mods);
    for(const id of alternatives) yield* walk(at+1,{...mods,[key]:id});
  }
  yield* walk(0,{});
}
