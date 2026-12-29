import type { Encounter, Team, Terrain, Unit } from "./engine/engagement";
import type { Center } from "./engine/drill-flight";
import type { Point } from "../src/route";
import { eye } from "./helicopters.ts";

export type Designation = { id: string } | { point: Point };
export type Spot = { key: string; team: Team; source: Unit; target?: Unit; center: Center };

// 27589: own/allied entities and fixed-wing targets are excluded. Both
// ground points and opposing units have a command path (27579/27580).
function sample(sim: Encounter, hf: Terrain, u: Unit, aim: Designation): Spot | undefined {
  const d = u.card.designator;
  if (!d || !u.hp || u.carrierId || (!d.moving && Math.hypot(...u.velocity) > .1)) return;
  const target = "id" in aim ? sim.units.find(v => v.id === aim.id) : undefined;
  if ("id" in aim && (!target?.hp || target.carrierId || target.team === u.team)) return;
  const p = "point" in aim ? aim.point : target!.pos;
  const center: Center = target ? sim.center(target) : [...p, hf.ground(...p) + 1];
  const a = sim.center(u);
  // 27577 +560..654 checks smoke and slant range. Reuse the board ray
  // (including garrisons and local smoke) instead of team-wide spotting.
  if (Math.hypot(a[0]-p[0], a[1]-p[1], a[2]-center[2]) > d.range) return;
  const los = hf.lineOfSight(u.pos, p, eye(u), target ? eye(target) : 1);
  if (!los.physicalVisible || !los.shootableWhenSpotted || los.smokeMeters > 0) return;
  return { team: u.team, source: u, target, center,
    key: target ? "unit/" + target.id : "point/" + p.join("/") };
}

export function designate(sim: Encounter, hf: Terrain, u: Unit, target: Unit | Point | null) {
  if (sim.finished || !sim.units.includes(u) || !u.card.designator) return false;
  if (target === null) {
    u.designation = undefined;
    return true;
  }
  if (Array.isArray(target) ? !target.every(Number.isFinite) : !sim.units.includes(target)) return false;
  const aim: Designation = Array.isArray(target) ? { point: [...target] } : { id: target.id };
  if (!sample(sim,hf,u,aim)) return false;
  u.designation = aim;
  return true;
}

// Store only intent on the unit. Derived spot positions and live references
// are rebuilt after movement, including on the first tick after restore.
export function designations(sim: Encounter, hf: Terrain) {
  const spots: Spot[] = [];
  for (const u of sim.units) {
    if (!u.designation) continue;
    const spot = sample(sim,hf,u,u.designation);
    if (spot) spots.push(spot);
    else u.designation = undefined;
  }
  return spots;
}
