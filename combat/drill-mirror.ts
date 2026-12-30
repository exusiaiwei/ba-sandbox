// Read-only mirror for the existing drill controls, HUD and scene. It is
// deliberately not a checkpoint: the host alone advances AI, RNG and routes.
import type { Sandbox } from "./live";
import { Encounter, type Unit, type Card, type Event, type Shot } from "./engine/engagement.ts";
import { parts } from "./engine/drill-damage.ts";
import { configuredCard } from "./catalog.ts";
import { nuclear } from "../src/effects/ammo.ts";
import { check, mirrorSchema } from "./drill-mirror-schema.ts";

type Frame = ReturnType<ReturnType<typeof mirrorSchema>["read"]>;
type CardRef = Pick<Card,"id"|"mods">;
const version = 1;

export function createMirror(world: Pick<Sandbox,"cards"|"session"|"garrisonAt">) {
  const { session:s, cards } = world;
  const schema = mirrorSchema(p => world.garrisonAt?.(p) ?? null);
  const names = new Map<number,string>(), ammo = new Map<string,number>();
  const guns = new Map<string,Shot["gun"]>();
  const indexed = new WeakSet<Card>();
  function index(c: Card) {
    if (indexed.has(c)) return;
    indexed.add(c);
    for (const g of c.guns) {
      names.set(g.ammoId,g.ammo);
      ammo.set(g.ammo,g.ammoId);
      guns.set(g.weaponId+"/"+g.ammoId,g);
    }
  }
  for (const c of cards.values()) index(c);
  let source = s.sim, epoch = 0, last = 0, serial = 0;
  let received: number | undefined, recent = new Map<number,Event>();
  const sequence = new WeakMap<Event,number>();

  function effects(): Frame["events"] {
    const {events,time} = s.sim;
    const visible: Frame["events"] = [];
    for (let i=events.length-1;i>=0;i--) {
      const e = events[i], age = time - e.time;
      if (age >= 12) break;
      // Retain bursts long enough to draw on a late join, not the combat log.
      if (!(e.loss && age < 5 || e.muzzle && age < 1.4 || e.blast && age < .8 ||
        e.kind === "impact" && nuclear.has(e.roundId!) || e.face === 3 && age < 2 ||
        age < .35 && (e.kind === "hit" || e.kind === "fire") ||
        age < 1 && ["laser","airIntercept","intercept","lostLock","reacquire"].includes(e.kind))) continue;
      if (!sequence.has(e)) sequence.set(e,++serial);
      visible.push({ index:sequence.get(e)!, event:e, ammoId:e.ammo ? ammo.get(e.ammo) : undefined });
    }
    return visible.reverse();
  }
  function encode(): unknown {
    const {sim,houses,logistics,reinforcements} = s;
    if (sim !== source || sim.time < last) { epoch++; source = sim; }
    last = sim.time;
    const {routes} = houses.state(sim);
    for (const u of sim.units) if (u.card.mods) index(u.card);
    const units: Frame["units"] = sim.units.map(u => ({
      state:u, men:u.squad?.people.length,
      levels:u.parts && [u.parts.levels.观瞄, u.parts.levels.机动, u.parts.levels.火控, u.parts.levels.装填],
      timers:[...u.cycles.values()], inside:houses.current(u),
      goals:[u.order,...u.queue ?? []].map(o=>o && routes.get(o.path)),
    }));
    return schema.write({
      version, epoch, time:sim.time, running:s.running, freeAir:sim.freeAir, units,
      events:effects(), shots:sim.shots, fires:sim.infantry.fires,
      smoke:houses.smoke, depots:[...logistics.depots.values()],
      active:Array.from(logistics.active,([id,source])=>({id,source})),
      pending:[...reinforcements.pending.values()],
    });
  }

  function card(ref: CardRef, prior?: Card) {
    if (prior && prior.id === ref.id && JSON.stringify(prior.mods) === JSON.stringify(ref.mods)) {
      if (ref.mods) index(prior);
      return prior;
    }
    const base = cards.get(ref.id);
    const result = base && configuredCard(base,ref.mods);
    check(result);
    if (ref.mods) index(result);
    return result;
  }

  function apply(f: Frame) {
    check(f.version === version && f.time >= 0);
    const reset = received !== undefined && f.epoch !== received;
    const previous = new Map((reset ? [] : s.sim.units).map(u=>[u.id,u]));
    // Build missing units in isolation. Checking a bad packet must not add
    // entities or reset the previous scene, even if its final field is invalid.
    const factory = new Encounter(s.houses.terrain,[]);
    const byId = new Map<string,Unit>();
    const stations: ReturnType<typeof s.houses.state> = {
      inside:new Map(), routes:new Map(), launches:new Map(), smoke:f.smoke,
    };
    for (const {state:v,men,levels,inside,goals,timers} of f.units) {
      check(!byId.has(v.id));
      const prior = previous.get(v.id);
      const c = card(v.card,prior?.card);
      check(v.hp >= 0 && v.pressure >= 0 && v.pressureBand <= 2);
      check(v.ammo.length === c.guns.length && !!v.flight === !!c.wing && !!v.air === !!(c.wing || c.rotor));
      check(!v.lock || !!c.guns[v.lock.gun]);
      const reuse = prior?.card === c && prior.team === v.team && (prior.squad?.people.length ?? 0) >= (men ?? 0);
      const u = reuse ? prior :
        factory.add({id:v.id,team:v.team,pos:v.pos,heading:v.heading,card:c});
      check(timers.length === u.cycles.size && !!levels === !!u.parts);
      check(!levels || levels.every(n=>n===0 || n===1 || n===2));
      check(u.squad ? men !== undefined && men <= u.squad.people.length : men === undefined);
      if (inside) { check(u.squad); stations.inside.set(v.id,inside); }
      const orders = [v.order,...v.queue ?? []];
      for (const [i,b] of goals.entries()) if (b) {
        const path = orders[i]?.path;
        check(path);
        stations.routes.set(path,b);
      }
      byId.set(v.id,u);
    }
    const gun = (from:string, ref: Pick<Shot["gun"],"weaponId"|"ammoId">) =>
      byId.get(from)?.card.guns.find(g=>g.weaponId === ref.weaponId && g.ammoId === ref.ammoId) ??
        guns.get(ref.weaponId+"/"+ref.ammoId);
    // A round can outlive an aircraft which has already left the map.
    const shots: Shot[] = f.shots.flatMap(v=>{
      const g = gun(v.from,v.gun);
      return !g ? [] : [{ ...v, gun:g, previous:[...v.origin,v.altitude], forcedTop:false, distance:0 }];
    });
    const fires = f.fires.flatMap(v=>{
      const source = byId.get(v.source.id), g = gun(v.source.id,v.gun);
      return source && g?.fire ? [{ ...v, source, gun:g }] : [];
    });
    const pending = f.pending.map(p=>({ ...p, card:card(p.card), passengers:p.passengers?.map(c=>card(c)) }));
    const events = new Map<number,Event>();
    for (const { index, event:e, ammoId } of f.events) {
      const prior = reset ? undefined : recent.get(index);
      events.set(index, prior ?? { ...e, ammo:ammoId === undefined ? undefined : names.get(ammoId) });
    }

    if (reset) s.reset();
    const {sim,logistics,reinforcements} = s;
    for (const {state:v,men,levels,timers} of f.units) {
      const u = byId.get(v.id)!;
      Object.assign(u,v,{card:u.card,lock:v.lock && {...v.lock,crew:[]}});
      if (levels) parts.forEach((key,i)=>u.parts!.levels[key] = levels[i]);
      if (u.squad) u.squad.people.length = men!;
      let i=0;
      for (const cycle of u.cycles.values()) Object.assign(cycle,timers[i++]);
    }
    sim.units = [...byId.values()];
    sim.time = f.time;
    sim.freeAir = f.freeAir;
    sim.events = [...events.values()];
    sim.shots = shots;
    sim.infantry.fires = fires;
    s.houses.restore(sim,stations);
    logistics.depots.clear();
    for (const depot of f.depots) logistics.depots.set(depot.id,depot);
    logistics.active.clear();
    for (const pair of f.active) logistics.active.set(pair.id,pair.source);
    reinforcements.pending.clear();
    for (const p of pending) reinforcements.pending.set(p.id,p);
    if (f.running) s.play(); else s.pause();
    recent = events;
    received = f.epoch;
  }
  return {
    encode,
    accept(raw:unknown) {
      try { apply(schema.read(raw)); return true; }
      catch { return false; }
    },
  };
}
