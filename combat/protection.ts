import type { Encounter, Gun, Shot, Unit } from "./engine/engagement";
import { position, sweep } from "./engine/drill-flight.ts";

export type Protection = {
  scale: number; count: number; cooldown: number; refill: Gun["refill"];
};
export type Interception = { unit: Unit; time: number };

// 27690 is used by shell selection even during a cooldown. 27313 and
// 27691 require both stock and readiness for an actual interception.
export function activeAPS(v: Unit) { return (v.aps?.count ?? 0) > 0; }

// 27334 +21d..2d7. Only a marked round sees the enlarged oriented hull.
// Check the entire travelled segment, including shots aimed at the ground.
// No ammunition is spent until the caller has checked terrain and earlier hits.
export function shieldContact(sim: Encounter, s: Shot, start: number, end: number, limit = end) {
  if (!s.gun.interceptable) return;
  let first: Interception | undefined;
  for (const v of sim.units) {
    const aps = v.aps, spec = v.card.aps;
    if (!v.hp || v.carrierId || !aps?.count || !spec || sim.time + 1e-8 < aps.ready || s.from === v.id) continue;
    const center = sim.center(v);
    const before = v.id === s.to ? s.previous : center;
    const hit = sweep(s, start, end, before, center, v.heading, {
      height: v.card.height * spec.scale, length: v.card.length * spec.scale, width: v.card.width * spec.scale,
    });
    if (typeof hit === "object" && hit.time <= limit && (!first || hit.time < first.time))
      first = { unit: v, time: hit.time };
  }
  return first;
}

// 27392 +be1..e05 bypasses both direct and area damage on the local path.
// Resolve in projectile order so a second hit in this tick sees the cooldown.
export function intercept(sim: Encounter, s: Shot, hit: Interception) {
  const v = hit.unit;
  v.aps!.count--;
  v.aps!.ready = sim.time + v.card.aps!.cooldown;
  sim.emit({ kind: "intercept", who: v.id, to: s.from, ammo: s.gun.ammo, point: position(s,hit.time) });
}
