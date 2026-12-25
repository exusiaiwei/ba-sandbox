import type { Card, Gun } from "./engine/engagement";

type PackedCard = Omit<Card,"guns"> & { guns:number[] };
type Config = {
  base: PackedCard;
  slots: [number, number, ...number[]][];
  rows: number[];
  variants: Partial<{ [K in keyof PackedCard]: PackedCard[K] | null }>[];
};
type Pack = { sha256:string; guns:Gun[]; units:Config[] };

// The catalogue belongs to the unit library, never to a reinforcement ticket,
// a checkpoint or a mark on the editable board.
const definitions = new WeakMap<Card, {config:Config; guns:Gun[]}>();

export function readCatalog(pack:Pack) {
  const cards = new Map<number,Card>();
  for (const config of pack.units) {
    const {base,slots,rows}=config;
    if (cards.has(base.id) || rows[0]!==0 ||
        rows.length!==slots.reduce((n,s)=>n*(s.length-1),1))
      throw Error("无效的推演配置表 · "+base.name);
    const card = {...base,guns:base.guns.map(i=>pack.guns[i])};
    cards.set(card.id,card);
    definitions.set(card,{config,guns:pack.guns});
  }
  return cards;
}

export function configuredCard(base:Card, mods?:Card["mods"]):Card|undefined {
  if (!mods || Object.keys(mods).length===0) return base;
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
  return {...card, guns:card.guns.map(i=>guns[i]), mods:selected};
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
