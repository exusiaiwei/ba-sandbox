import type { Point } from "../src/route";
import type { BuildingHit } from "../src/scenery";
import { altitude, type Center } from "./engine/drill-flight.ts";
import { DT, damage, face, enabled, reloadMultiplier, stressLevel,
  type Encounter, type Gun, type Round, type Shot, type Unit } from "./engine/engagement.ts";
import { infantryFactor, operators, spend } from "./engine/drill-squad.ts";
import { FiringDraws } from "./engine/drill-random.ts";

const CQC_PERIOD = .3;
const BURN_PERIOD = .5;
const SLOPE = Math.tan(10 * Math.PI / 180);
type Fire = { point: Point; height: number; source: Unit; gun: Gun; start: number; elapsed: number };

export function steepEnough(drop: number, horizontal: number) {
  return Math.hypot(drop, horizontal) > 1e-5 && drop > horizontal * SLOPE;
}

const mix = (x: number, ignore = 0) => x + (1 - x) * Math.max(0, Math.min(1, ignore));
export const structureFactor = (people: number, ignore = 0) =>
  mix(Math.min(1, .18 + .02 * people), ignore);
const squadFactor = (v: Unit, gun: Round) => mix(infantryFactor(v, stressLevel(v)), gun.ignoreCover);
const penetration = (p: number, a: number) => !a ? 1 : p * p / (p * p + a * a);

export function cqcRate(g: Gun, hands: number, band: number) {
  if (!hands || !g.mag) return 0;
  const time = (b: number, i: number, r: number) => {
    const bursts = g.mag / Math.max(1, b);
    return ((bursts - 1) * i * [1, 1.25, 1.5][band] + r * reloadMultiplier(g, band)) / hands
      + (g.mag - bursts) * g.gap;
  };
  const t = g.timing;
  const mean = t ? (time(t.burst[1], t.interval[0], t.reload[0]) +
    time(t.burst[0], t.interval[1], t.reload[1])) / 2 : time(g.burst, g.interval, g.reload);
  return mean ? g.mag / Math.abs(mean) : 0;
}

// DealAOEDamage, SearchBuildingsForAOE. The two radii are independent.
export function blastFactors(gun: Round, distance: number) {
  const d = Math.max(0, distance);
  const falloff = (r = 0) => d >= r ? 0 : gun.noFalloff ? 1 : 1 - d / r;
  return { health: falloff(gun.radius), stress: falloff(gun.stressRadius),
    top: !!gun.topAttack || d < (gun.overpressure ?? 0) };
}

function armorSide(v: Unit, x: number, y: number, z: number, top = false) {
  return top || z > Math.hypot(x, y) * Math.tan(Math.PI / 6) ? 3 :
    face(v, [v.pos[0] + x, v.pos[1] + y]);
}

export class InfantryCombat {
  building: (u: Unit) => BuildingHit | undefined = () => undefined;
  fires: Fire[] = [];
  private sim: Encounter;
  draw: FiringDraws;

  constructor(sim: Encounter, seed: number) {
    this.sim = sim;
    this.draw = new FiringDraws(seed, 30000);
  }
  top(u: Unit, v: Unit, from: Center, to: Center) {
    return !!u.squad && !v.squad && !v.air && !!this.building(u) &&
      steepEnough(from[2] - to[2], Math.hypot(from[0] - to[0], from[1] - to[1]));
  }
  private residents(b: BuildingHit) {
    return this.sim.units.filter(u => u.hp && this.building(u)?.idx === b.idx);
  }
  private pick(group: Unit[]) {
    return group[Math.min(group.length - 1, Math.floor(this.draw.next() * group.length))];
  }
  private shelter(group: Unit[], gun: Round) {
    return structureFactor(group.reduce((sum, u) => sum + u.squad!.people.length, 0), gun.ignoreCover);
  }
  cover(v: Unit, gun: Round, health = 1) {
    const b = this.building(v);
    return b ? this.shelter(this.residents(b), gun) * squadFactor(v, gun)
      // BuffConfig #54864 StressDamageModThreshold, before armour and DoT.
      : gun.damage * health >= 36 ? 1 : squadFactor(v, gun);
  }

  // A building takes a single budget per event. Draw a squad for each parcel,
  // keep the building factor fixed for this event and update casualties between draws.
  private distribute(b: BuildingHit, source: Unit, gun: Round, point: Point, health = 1, pressure = 1) {
    const group = this.residents(b);
    const cover = this.shelter(group, gun);
    let remaining = gun.damage;
    while (group.length && remaining > 1e-8) {
      const v = this.pick(group);
      const ratio = cover * penetration(gun.far, v.card.uniform);
      const cap = Math.min(1.05 * v.card.hp / v.card.roster!.length, Math.max(.001, v.hp));
      const share = ratio ? Math.min(remaining, cap / ratio) : remaining;
      remaining -= share;
      const factor = squadFactor(v, gun);
      this.sim.receive(source, v, share * ratio * factor * health,
        gun.stress * cover * factor * pressure, point, gun.ammo);
      if (!v.hp) group.splice(group.indexOf(v), 1);
    }
  }
  hitBuilding(s: Shot, v: Unit, point: Point) {
    const b = this.building(v);
    if (!b) return false;
    this.distribute(b, this.sim.units.find(u => u.id === s.from)!, s.gun, point);
    return true;
  }

  contested(u: Unit) {
    const b = this.building(u);
    return !!b && this.sim.units.some(v => v.hp && v.team !== u.team && this.building(v)?.idx === b.idx);
  }
  private fight(u: Unit, b: BuildingHit) {
    const enemies = this.residents(b).filter(v => v.team !== u.team);
    if (!enemies.length) return;
    const target = this.pick(enemies);
    const used = new Set<number>();
    let amount = 0, stress = 0;
    for (const [i, g] of u.card.guns.entries()) {
      if (!g.cqc || used.has(g.weaponId) || !u.ammo[i] || !enabled(u, g)) continue;
      const rate = cqcRate(g, operators(u, g), stressLevel(u));
      if (!rate) continue;
      const rounds = Math.min(u.ammo[i], Math.ceil(rate));
      for (let j = 0; j < rounds; j++) spend(u, i, u.squad!.people);
      used.add(g.weaponId);
      amount += g.damage * rate * CQC_PERIOD * penetration(g.pen, target.card.uniform);
      stress += g.stress;
    }
    if (!used.size) return;
    const f = infantryFactor(target, stressLevel(target));
    this.sim.receive(u, target, amount * f, stress * f, target.pos, "楼内近战");
  }

  impact(s: Shot, point: Point, time: number, direct?: Unit, range = s.distance) {
    const height = altitude(s, time);
    if (this.ignite(s, point, height)) return;
    const source = this.sim.units.find(u => u.id === s.from)!;
    const gun = s.gun, building = direct && this.building(direct);
    if (direct && !this.hitBuilding(s, direct, point)) {
      const side = armorSide(direct, -s.velocity[0], -s.velocity[1], s.gravity * time - s.climb,
        s.forcedTop || gun.topAttack);
      const f = this.cover(direct, gun);
      this.sim.receive(source, direct, damage(gun, direct.card, side, range) * f,
        gun.stress * f, point, gun.ammo, side, gun.critical, range);
    }
    this.blast(source, gun, point, height, range, 1, direct, building);
  }

  ignite(s: Shot, point: Point, height = this.sim.ground(point)) {
    if (!s.gun.fire) return false;
    this.fires.push({ point, height, source: this.sim.units.find(u => u.id === s.from)!,
      gun: s.gun, start: this.sim.time, elapsed: 0 });
    return true;
  }
  private burn({ point, height, source, gun }: Fire, portion: number) {
    this.blast(source, gun, point, height, 0, portion);
  }
  blast(source: Unit, gun: Round, point: Point, height: number, range = 0, portion = 1,
    direct?: Unit, directHouse?: BuildingHit) {
    if (!gun.radius && !gun.stressRadius) return;
    const visited = new Set<number>();
    if (directHouse) visited.add(directHouse.idx);
    for (const v of this.sim.units) {
      if (!v.hp || v.carrierId || v === direct) continue;
      const b = this.building(v);
      if (b) {
        if (visited.has(b.idx)) continue;
        visited.add(b.idx);
        // Only the sandbox footprints are available for multi-segment buildings.
        let d = Infinity;
        for (const box of b.footprints) d = Math.min(d,
          Math.hypot(box.wx - point[0], box.wz - point[1]) - Math.hypot(box.hx, box.hz));
        const f = blastFactors(gun, d);
        if (f.health || f.stress) this.distribute(b, source, gun, point, f.health * portion, f.stress * portion);
        continue;
      }
      const center = this.sim.center(v);
      const x = point[0] - center[0], y = point[1] - center[1], z = height - center[2];
      const radius = .5 * Math.hypot(v.card.length, v.card.width, v.card.height);
      const f = blastFactors(gun, Math.hypot(x, y, z) - radius);
      if (!f.health && !f.stress) continue;
      const side = armorSide(v, x, y, z, f.top);
      const factor = this.cover(v, gun, f.health) * portion;
      this.sim.receive(source, v, damage(gun, v.card, side, range) * f.health * factor,
        gun.stress * f.stress * factor, point, gun.ammo, side, gun.critical, range);
    }
    this.sim.groundHit?.(source, point, gun.radius ?? 0, height);
  }
  step(ticks: number) {
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const fire = this.fires[i], duration = fire.gun.fire!.duration;
      const dt = Math.min(BURN_PERIOD, duration - fire.elapsed);
      if (this.sim.time - fire.start + 1e-8 < fire.elapsed + dt) continue;
      this.burn(fire, dt / duration);
      fire.elapsed += dt;
      if (fire.elapsed >= duration) this.fires.splice(i, 1);
    }
    // Approximate the shared client accumulator on the sandbox's 50 ms grid.
    const pulse = ticks % Math.round(CQC_PERIOD / DT) === 0;
    for (const u of this.sim.units) {
      if (!u.hp || !this.contested(u)) continue;
      u.lock = undefined;
      u.support = [];
      if (pulse && !u.weaponsOff) this.fight(u, this.building(u)!);
    }
  }
}
