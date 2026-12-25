/** Ordinary direct rounds in drill map units. The third axis is height above sea level. */
import type { Point } from "../../src/route";
import type { Gun, Card } from "./engagement";

export type Center = [number, number, number];
type Hull = Pick<Card, "width" | "length" | "height">;
type Round = Pick<Gun, "speed" | "range" | "horizontal" | "vertical" | "floor" | "gravity">;
export type Flight = {
  origin: Point;
  altitude: number;
  velocity: Point;
  climb: number;
  gravity: number;
  duration: number;
};

// Keep the two draws separate. The second axis shrinks with the first in
// thousandths, including the small truncation at the edge of the diamond.
export function deviation(a: number, b: number): Point {
  const scale = (limit: number, u: number) => Math.fround(Math.fround(2 * limit * Math.fround(u)) - limit);
  const x = scale(1000, a);
  return [Math.fround(x / 1000), Math.fround(scale(1000 - Math.trunc(Math.abs(x)), b) / 1000)];
}

export function launch(
  from: Center,
  to: Center,
  shooter: Point,
  target: Point,
  gun: Round,
  draw: Point,
  modifier: number,
): Flight | undefined {
  const dx = to[0] - from[0],
    dy = to[1] - from[1],
    dz = to[2] - from[2];
  const planar = Math.hypot(dx, dy),
    distance = Math.hypot(planar, dz);
  if (planar < 1e-6) return;
  const speed = gun.speed + (shooter[0] * dx + shooter[1] * dy) / distance;
  if (speed <= 0) return;
  const gravity = gun.gravity ?? 70;
  // Iterate twice on time of flight. After launch the trajectory is fixed,
  // even when a vehicle changes speed, direction or orders.
  let t = 0,
    x = 0,
    y = 0,
    z = 0,
    length = 0,
    flat = 0;
  for (let i = 0; i < 3; i++) {
    x = dx + target[0] * t;
    y = dy + target[1] * t;
    flat = Math.hypot(x, y);
    const v2 = speed * speed,
      term = gravity * flat * flat + 2 * dz * v2;
    const disc = v2 * v2 - gravity * term;
    if (disc < 0 || flat < 1e-6) return;
    z = term / (v2 + Math.sqrt(disc));
    length = Math.hypot(flat, z);
    t = length / speed;
  }
  const ratio = distance / gun.range;
  const k = ((ratio < 1 ? gun.floor + (1 - gun.floor) * ratio : ratio) * modifier) / distance;
  const right = draw[0] * gun.horizontal * k,
    down = draw[1] * gun.vertical * k;
  const horizontal = (flat + z * down) / length;
  const factor = speed / Math.hypot(1, right, down);
  return {
    origin: [from[0], from[1]],
    altitude: from[2],
    velocity: [
      ((x * horizontal - y * right) * factor) / flat,
      ((y * horizontal + x * right) * factor) / flat,
    ],
    climb: ((z - flat * down) * factor) / length,
    gravity,
    duration: t,
  };
}

export function position(f: Flight, t: number): Point {
  return [f.origin[0] + f.velocity[0] * t, f.origin[1] + f.velocity[1] * t];
}
export function altitude(f: Flight, t: number) {
  return f.altitude + t * (f.climb - 0.5 * f.gravity * t);
}

// Intersect the whole step in the translating hull's frame. A single tank
// round can travel more than six hull lengths in a 50 ms simulation tick.
export function sweep(
  f: Flight,
  start: number,
  end: number,
  before: Center,
  after: Center,
  heading: number,
  hull: Hull,
  checkFullSegment = false,
): "flying" | "miss" | { point: Point; distance: number; time: number } {
  const [vx, vy] = f.velocity;
  const ex = f.origin[0] + vx * end - after[0],
    ey = f.origin[1] + vy * end - after[1];
  const reach = 0.5 * Math.hypot(hull.width, hull.length) * Math.hypot(vx, vy);
  const ahead = ex * vx + ey * vy;
  if (!checkFullSegment && ahead < -reach) return "flying";
  const sx = f.origin[0] + vx * start - before[0],
    sy = f.origin[1] + vy * start - before[1];
  const s = Math.sin(heading),
    c = Math.cos(heading);
  let enter = 0,
    exit = 1;
  function overlap(a: number, b: number, half: number) {
    const step = b - a;
    if (Math.abs(step) < 1e-10) return Math.abs(a) <= half;
    const u = (-half - a) / step,
      v = (half - a) / step;
    enter = Math.max(enter, Math.min(u, v));
    exit = Math.min(exit, Math.max(u, v));
    return enter <= exit;
  }
  if (
    !overlap(sx * c + sy * s, ex * c + ey * s, hull.width / 2) ||
    !overlap(sx * s - sy * c, ex * s - ey * c, hull.length / 2) ||
    !overlap(altitude(f, start) - before[2], altitude(f, end) - after[2], hull.height / 2)
  )
    return ahead > reach ? "miss" : "flying";
  const time = start + enter * (end - start);
  return {
    point: position(f, time), time,
    distance: Math.hypot(vx * time, vy * time, altitude(f, time) - f.altitude),
  };
}
