import type { Point } from "../../src/route";
import type { Unit } from "./engagement";

export function speedOf(u: Unit) {
  return Math.hypot(...u.velocity);
}

export function slide(u: Unit) {
  return u.card.acceleration ? speedOf(u) ** 2 / (1.2 * u.card.acceleration) : 0;
}

// Integrate the last velocity, including when a stop command has cleared the path.
export function brake(u: Unit, dt: number) {
  const speed = speedOf(u);
  if (!speed || !u.card.acceleration) {
    u.velocity = [0, 0];
    return;
  }
  const decel = 1.2 * u.card.acceleration;
  const next = Math.max(0, speed - decel * dt);
  const move = ((speed + next) / (2 * speed)) * Math.min(dt, speed / decel);
  const [vx, vy] = u.velocity;
  u.pos = [u.pos[0] + vx * move, u.pos[1] + vy * move];
  u.velocity = [(vx * next) / speed, (vy * next) / speed];
}

// Only an unqueued ordinary move behind the vehicle is auto-reversed.
export function autoReverse(u: Unit, to: Point) {
  if (!u.card.acceleration) return false;
  const dx = to[0] - u.pos[0],
    dy = to[1] - u.pos[1];
  const d = Math.hypot(dx, dy);
  return d > 0 && d < 50 && dy * Math.cos(u.heading) - dx * Math.sin(u.heading) > d * Math.cos(Math.PI / 6);
}
