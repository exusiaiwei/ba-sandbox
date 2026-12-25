import type { Unit } from "./engagement";
import { FiringDraws } from "./drill-random.ts";

export const parts = ["观瞄", "机动", "火控", "装填"] as const;
export type Component = (typeof parts)[number];
export type Damage = Record<Component, number>;

export function vehicleDamage(seed: number, slot: number) {
  const levels: Damage = { 观瞄: 0, 机动: 0, 火控: 0, 装填: 0 };
  return { levels, draws: new FiringDraws(seed, slot + 20000) };
}

export function impairment(u: Unit, part: Component) {
  return u.parts?.levels[part] ?? 0;
}
export function loadTime(u: Unit) {
  return [1, 1.5, 2][impairment(u, "装填")];
}
export function aimTime(u: Unit) {
  return [1, 1.5, 2][impairment(u, "观瞄")];
}
export function faults(u: Unit) {
  return parts.filter((p) => impairment(u, p)).map((p) => p + (impairment(u, p) === 2 ? "重伤" : "轻伤"));
}

// Local approximation. Roll only on nonlethal, damaging direct hits.
// Damage uses its own stream so it never consumes a weapon's dispersion draws.
export function impair(u: Unit, multiplier: number, loss: number, now: number) {
  if (!u.parts || !u.hp || !loss || !(multiplier > 0)) return;
  const { levels, draws } = u.parts;
  const aim = aimTime(u),
    load = loadTime(u);
  const guaranteed = Math.floor(multiplier / 100);
  const chance = Math.min(1, 0.02 + ((multiplier % 100) * loss) / u.card.hp);
  const rolls = guaranteed + Number(draws.next() < chance);
  const report: string[] = [];
  for (let i = 0; i < rolls; i++) {
    const severe = parts.filter((p) => levels[p] > 0).length >= 2;
    const available = parts.filter((p) => levels[p] < (severe ? 2 : 1));
    if (!available.length) break;
    const part = available[Math.min(available.length - 1, Math.floor(draws.next() * available.length))];
    levels[part]++;
    report.push(part + (levels[part] === 2 ? "重伤" : "轻伤"));
  }
  if (!report.length) return;
  if (levels.机动 === 2) u.velocity = [0, 0];
  const rescale = (end: number, ratio: number) => (end > now ? now + (end - now) * ratio : end);
  if (u.lock && aimTime(u) !== aim) {
    for (const l of [u.lock, ...u.support]) l.ready = rescale(l.ready, aimTime(u) / aim);
  }
  if (loadTime(u) !== load) {
    for (const cycle of u.cycles.values()) {
      if (!cycle.burstLeft) cycle.nextShot = rescale(cycle.nextShot, loadTime(u) / load);
      cycle.reloaded = rescale(cycle.reloaded, loadTime(u) / load);
    }
  }
  return report;
}
