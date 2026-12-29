import type { Point } from "../src/route";
import { altitude, position, sweep, type Center, type Flight } from "./engine/drill-flight.ts";
import type { Encounter, Gun, Shot, Terrain, Unit } from "./engine/engagement";

export type Battery = {
  kind: 20 | 30 | 40;
  ammo: "he" | "smoke" | "guided";
  short: number; normal: number; long: number;
  maximum: number; acceleration: number; burn: number;
  screen?: { radius: number; duration: number };
  airburst: boolean;
};

// BattleSystemSettings #54863, 24660 +530..659 and 27421. The client
// samples the inverse of this Hermite curve at sqrt(i/1000). Solve it
// directly once instead of building another 10001-key animation curve.
const radii = Float32Array.from({ length: 1000 }, (_, i) => {
  const y = Math.sqrt(i / 1000);
  let lo = 0, hi = 1;
  for (let n = 0; n < 32; n++) {
    const t = (lo + hi) / 2;
    const value = t * (2 - t + .04845504090189934 * t * (t - 1));
    if (value < y) lo = t;
    else hi = t;
  }
  return lo;
});
export function scatter(angle: number, draw: number): Point {
  const radius = radii[Math.min(999, Math.trunc(draw))];
  return [Math.cos(angle) * radius, Math.sin(angle) * radius];
}

// 27811/27815/27816. Each round interpolates two shared profiles. Store
// coefficients only, keeping even a full rocket salvo cheap to checkpoint.
const samples = 2000;
const table = (f: (i: number) => number) => Float64Array.from({ length: samples+1 }, (_,i) => f(i));
const low = table(i => Math.sin(Math.PI * i / samples));
function high(peak: number, exponent: number) {
  return table(i => {
    if (i === samples) return 0;
    if (i > peak) return Math.cos(Math.PI/2 * (i-peak)/(samples-peak)) ** .8;
    return Math.sin(Math.PI/2 * i/peak) ** exponent * ([1,.9,.95,.98][i] ?? 1);
  });
}
const howitzer = high(1300,.9), steep = high(1000,.85);

export type Arc = {
  from: Center; direction: Point; mortar: boolean;
  low: number; high: number; rise: number; step: number;
  x: number; speed: number; cosine: number; elapsed: number;
};
function height(a: Arc, i: number) {
  return a.low * low[i] + a.high * (a.mortar ? steep : howitzer)[i] + a.rise * i;
}
// 27821. Past the last sample the trajectory component retains the
// terminal tangent. Continue down to the actual surface on a downslope.
export function arcPoint(a: Arc, x: number) {
  const u = x / a.step, i = Math.min(samples-1, Math.floor(u));
  const y = height(a,i), delta = height(a,i+1) - y;
  return { z: a.from[2] + y + (u-i)*delta, slope: delta/a.step };
}

export function launchArc(from: Center, to: Center, gun: Gun, draw: Point, modifier: number, radius = 0): (Flight & { arc: Arc }) | undefined {
  const spec = gun.artillery!, mortar = spec.kind === 30;
  const dx = to[0]-from[0], dy = to[1]-from[1], dz = to[2]-from[2];
  const d = Math.hypot(dx,dy);
  const fraction = Math.min(1,Math.max(0,(d-gun.min)/(gun.range-gun.min)));
  const r = Math.floor(fraction*100)/101;
  const w = .7125*r + .125*r**3 + .1625*r**10.5;
  // 27416 +b15..c33, 27419. Perturb azimuth and sample spacing
  // separately *after* choosing a trajectory, before computing the speed.
  const ratio = Math.hypot(d,dz)/gun.range;
  const base = modifier / gun.range * (ratio < 1 ? 1 + gun.floor*(1/ratio - 1) : 1);
  // 27416 +242a..24db, #54863 +234/+238. A widened point mission
  // scales both axes together and can never tighten the native scatter.
  const extent = Math.max(gun.horizontal,gun.vertical)*base*d;
  const scale = base * (extent > 0 ? Math.max(1,Math.min(15,Math.max(1,radius)/extent)) : 1);
  const cross = draw[0]*gun.horizontal*scale, length = d*Math.hypot(1,cross);
  const direction: Point = [(dx-dy*cross)/length, (dy+dx*cross)/length];
  const a: Arc = {
    from, direction, mortar, low: (1-w)*(mortar ? .4*gun.range : .1*d),
    high: w*(mortar ? .35*gun.range : .25*d), rise: dz*(mortar ? 1 : .97)/2001,
    step: d*(1 + draw[1]*gun.vertical*scale)/2001,
    x:0, speed:gun.speed, cosine:1, elapsed:0,
  };
  // Combined impairment and minimum range can make a very wide
  // dispersion ellipse cross the origin. A backwards table is invalid.
  if (!(a.step > 0) || !Number.isFinite(a.step)) return;
  const slope = arcPoint(a,0).slope;
  a.cosine = 1 / Math.hypot(1,slope);
  const vx = gun.speed*a.cosine;
  return { origin:[from[0],from[1]], altitude:from[2], velocity:[vx*direction[0],vx*direction[1]],
    climb:vx*slope, gravity:0, duration:0, arc:a };
}

// 27597 +59c..755. A successful handoff uses the local tangent, not
// the average velocity on the last tick, and the total change of pitch.
export function tangent(a: Arc) {
  const vx = a.speed*a.cosine, {z,slope} = arcPoint(a,a.x);
  const p: Center = [a.from[0]+a.x*a.direction[0],a.from[1]+a.x*a.direction[1],z];
  const velocity: Center = [a.direction[0]*vx,a.direction[1]*vx,slope*vx];
  const length = samples*a.step;
  const downward = (Math.atan(arcPoint(a,.01).slope) + Math.abs(Math.atan(arcPoint(a,length).slope))) * vx/length;
  return { p, velocity, downward };
}

export function advanceArc(s: Shot, time: number, dt: number) {
  const a = s.arc!, spec = s.gun.artillery!;
  if (spec.kind === 40 && a.elapsed < spec.burn) {
    // 27546 applies the speed cap before each acceleration step.
    a.speed = a.speed >= spec.maximum ? spec.maximum : a.speed + spec.acceleration*dt;
  }
  s.origin = [a.from[0]+a.x*a.direction[0], a.from[1]+a.x*a.direction[1]];
  s.altitude = arcPoint(a,a.x).z;
  const vx = a.speed*a.cosine;
  s.velocity = [a.direction[0]*vx, a.direction[1]*vx];
  a.x += vx*dt;
  a.elapsed += dt;
  s.climb = (arcPoint(a,a.x).z-s.altitude)/dt;
  s.duration = dt;
  s.start = time-dt;
}

// Both guided and unguided shells burst where they actually collide.
// No unit lookup by intended target, no guaranteed hit on a laser spot.
export function shellImpact(sim: Encounter, hf: Terrain, s: Shot): "flying" | undefined {
  let end = s.duration, direct: Unit | undefined;
  const source = sim.units.find(v => v.id === s.from)!;
  for (const v of sim.units) {
    if (!v.hp || v === source || v.carrierId || sim.infantry.building(v)) continue;
    const c = sim.center(v);
    const dt = s.duration;
    const before: Center = [c[0]-v.velocity[0]*dt,c[1]-v.velocity[1]*dt,c[2]-(v.air?.vertical ?? 0)*dt];
    const hit = sweep(s,0,dt,before,c,v.heading,v.card,true);
    if (typeof hit === "object" && hit.time <= end) { direct = v; end = hit.time; }
  }
  const obstruction = (t: number) => {
    const [x,y] = position(s,t);
    return altitude(s,t) <= 1e-6 + (hf.surface?.(x,y) ?? hf.ground(x,y)) + (hf.building?.(x,y) ?? 0);
  };
  const steps = Math.max(1, Math.ceil(Math.hypot(...s.velocity)*end));
  let surface = false;
  for (let i=1; i<=steps; i++) {
    if (!obstruction(i*end/steps)) continue;
    let lo = (i-1)*end/steps, hi = i*end/steps;
    for (let n=0; n<12; n++) {
      const t = (lo+hi)/2;
      if (obstruction(t)) hi = t;
      else lo = t;
    }
    end = hi;
    surface = true;
    direct = undefined;
    break;
  }
  if (!direct && !surface) return "flying";
  const point = position(s,end), screen = s.gun.artillery?.screen;
  sim.emit({ kind: "impact", roundId:s.gun.ammoId, blast:s.gun.payload ? s.gun.radius : undefined, who:s.from, to:direct?.id, point, ammo:s.gun.ammo, distance:s.distance });
  if (screen) sim.screen?.(point,screen.radius,screen.duration);
  else {
    if (direct) source.contacts++;
    sim.infantry.impact(s,point,end,direct);
  }
}
