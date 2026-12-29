import type { Team, Unit } from "./engine/engagement";
import type { Session } from "./session";

export type Perspective = "all" | Team;

export function canCommand(side: Perspective, u: Unit) {
  return side === "all" || side === u.team;
}

// Two opposing teams. A live enemy's 'seen' is exactly the other team's
// shared contact from the last combat scan. No unit state is changed here.
export function spotted(s: Session, target: Unit) {
  if (s.sim.time) return target.seen;
  return s.sim.units.some(u => u.team !== target.team && u.hp && !u.carrierId && s.sim.detects(u, target));
}

export function observed(s: Session, side: Perspective) {
  const units = s.field;
  const depots = [...s.logistics.depots.values()];
  if (side === "all") return { units, depots };
  return {
    units: units.filter(u => u.team === side || spotted(s, u)),
    depots: depots.filter(d => d.team === side || units.some(u => u.team === side && s.sim.detects(u, d))),
  };
}
