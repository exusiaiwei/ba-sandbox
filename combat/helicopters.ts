import type { Terrain, Unit } from "./engine/engagement";
import { BUILDING, FOREST, WATER } from "../src/heightfield.ts";
import { helicopterAltitude, helicopterEye, type HelicopterMode } from "../src/helicopter.ts";
import { gameSpeed, type Point } from "../src/route.ts";

export type Rotor = { acceleration: number; agility: number; climb: number };
export type Hover = {
  mode: HelicopterMode;
  height: number; // above actual terrain, not the floor of a coincident garrison
  vertical: number;
  acceleration: Point;
  boarding: boolean;
};

function preferred(hf: Terrain, p: Point, mode: HelicopterMode) {
  return hf.helicopterAltitude?.(...p, mode) ??
    helicopterAltitude(mode, hf.cover(...p) === FOREST, 0);
}

// A board drop needs ground space. Do not keep descending against
// the clearance floor when a command ends above an obstruction.
export function canLand(hf: Terrain, p: Point) {
  const cover = hf.cover(...p);
  return cover !== WATER && cover !== FOREST && cover !== BUILDING && !hf.building?.(...p);
}

export function hover(hf: Terrain, p: Point, mode: HelicopterMode = "low"): Hover {
  return { mode, height: preferred(hf, p, mode), vertical: 0, acceleration: [0, 0], boarding: false };
}

export function eye(u: Unit) {
  if (u.flight) return u.air!.height;
  return u.air ? helicopterEye(u.air.height, u.card.height) : Math.max(1.8, u.card.height);
}

export function altitudeMode(u: Unit, mode: HelicopterMode) {
  if (!u.hp || !u.air || (u.card.wing && !u.card.wing.altitude) || (mode !== "low" && mode !== "high")) return false;
  u.air.mode = mode;
  return true;
}

export function airbornePath(a: Point, b: Point, width: number, height: number) {
  return b.every(Number.isFinite) && b[0] >= 0 && b[1] >= 0 && b[0] < width && b[1] < height
    ? { path: [a, b] } : null;
}

// HelicopterNavigationSystem 14134 +82f/+2a83, ShiftAcceleration 14140.
// Agility limits the change in the acceleration vector.
export function shiftAcceleration(current: Point, goal: Point, agility: number, dt: number): Point {
  const x = goal[0] - current[0], y = goal[1] - current[1];
  const d = Math.hypot(x, y), step = agility * .25 * dt;
  if (d <= step) return [...goal];
  return [current[0] + x * step / d, current[1] + y * step / d];
}

const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(limit, x));
const floorAt = (hf: Terrain, p: Point) => hf.surface ? hf.surface(...p) : hf.ground(...p);
export function flyingHeight(hf: Terrain, u: Unit) {
  return floorAt(hf, u.pos) + eye(u);
}

// Independent planar steering for the board. The client also scans ahead,
// handles formation avoidance and couples tilt to the full 3D acceleration.
export function fly(u: Unit, hf: Terrain, dt: number, moving: boolean) {
  const air = u.air!, rotor = u.card.rotor!, order = u.order;
  const to = moving ? order?.path[u.next] : undefined;
  const delta = to && [to[0] - u.pos[0], to[1] - u.pos[1]];
  const d = delta ? Math.hypot(...delta) : 0;
  const above = floorAt(hf, u.pos) + air.height;
  const speed = gameSpeed(u.card.speed[1]);
  const a = rotor.acceleration;
  const turn = u.turnTo ?? (delta && d ? Math.atan2(delta[0], -delta[1]) + (order?.kind === "reverse" ? Math.PI : 0) : undefined);
  if (turn !== undefined) {
    const diff = Math.atan2(Math.sin(turn - u.heading), Math.cos(turn - u.heading));
    const maxTurn = u.card.turnRate * Math.PI / 180 * dt;
    u.heading += clamp(diff, maxTurn);
    if (Math.abs(diff) <= maxTurn) u.turnTo = undefined;
  }
  // Reserve the acceleration ramp before braking. Never apply road, slope,
  // forest slowdown, auto-reverse or ground impassability to a helicopter.
  const ramp = a / (.25 * rotor.agility);
  const desired = Math.min(speed, Math.sqrt(2 * a * d + (a * ramp) ** 2) - a * ramp);
  const [vx, vy] = u.velocity;
  const dx = (delta && d ? desired * delta[0] / d : 0) - vx;
  const dy = (delta && d ? desired * delta[1] / d : 0) - vy;
  const limit = Math.min(1 / dt, a / (Math.hypot(dx, dy) || 1));
  air.acceleration = shiftAcceleration(air.acceleration, [dx * limit, dy * limit], rotor.agility, dt);
  const x = vx + air.acceleration[0] * dt, y = vy + air.acceleration[1] * dt;
  const k = Math.min(1, speed / (Math.hypot(x, y) || 1));
  const reached = to && (d <= .5 || (d <= speed * dt && Math.hypot(delta![0] - x*k*dt, delta![1] - y*k*dt) <= .5));
  if (reached || (!to && x * vx + y * vy <= 0)) {
    if (reached) u.pos = [...to!];
    u.velocity = [0, 0];
    air.acceleration = [0, 0];
  } else {
    u.velocity = [x*k, y*k];
    u.pos = [u.pos[0] + u.velocity[0]*dt, u.pos[1] + u.velocity[1]*dt];
  }
  const floor = floorAt(hf, u.pos);
  const drop = order?.unloadAt || order?.onArrival === "deliver" || order?.onArrival === "unload";
  const stopped = !Math.hypot(...u.velocity);
  const atDrop = drop && (reached || (order?.stationary && stopped));
  const landing = (atDrop || (air.boarding && !order && stopped)) && canLand(hf, u.pos);
  const low = preferred(hf, u.pos, "low");
  const obstruction = low > 8 ? low : 0;
  const goal = landing ? Math.max(obstruction, u.freight ? 2.5 : 1) : preferred(hf, u.pos, air.mode);
  // A local clearance floor protects against an abrupt roof/forest boundary.
  air.height = Math.max(obstruction, 1, above - floor + clamp(floor + goal - above, rotor.climb * dt));
  air.vertical = (floor + air.height - above) / dt;
  if (atDrop) return !landing || air.height <= (u.freight ? 2.5 : 1) + 1e-6;
  return !!reached;
}
