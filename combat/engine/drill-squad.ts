import type { Card, Gun, Unit } from "./engagement";
import { FiringDraws } from "./drill-random.ts";

export type Member = { priority: number; primary: number; special: number };
export type Soldier = Member & { stock: number[] };

function carries(m: Member, g: Gun) {
  return m.primary === g.weaponId || m.special === g.weaponId;
}

export function recruit(card: Card, seed: number, slot: number) {
  const members = card.roster;
  if (!members) return;
  const loads = card.guns.map((g) => g.quantity / members.filter((m) => carries(m, g)).length);
  return {
    draws: new FiringDraws(seed, slot + 10000),
    missing: [] as Soldier[],
    people: members.map((m) => ({
      ...m,
      stock: card.guns.map((g, i) => (carries(m, g) ? loads[i] : 0)),
    })),
  };
}

export function operators(u: Unit, g: Gun) {
  return u.squad?.people.filter((m) => carries(m, g)).length ?? 1;
}

// A member with both a primary weapon and a special weapon gets one assignment.
// Highest-ranked compatible mounts claim their operators first.
export function assign(u: Unit, indices: number[]) {
  const used = new Set<Soldier>();
  const channels = new Set<string>();
  const result = new Map<number, Soldier[]>();
  for (const i of indices) {
    const g = u.card.guns[i];
    if (u.squad) {
      const crew = u.squad.people.filter((m) => m.stock[i] > 0 && !used.has(m));
      if (!crew.length) continue;
      for (const m of crew) used.add(m);
      result.set(i, crew);
    } else {
      const channel = g.channel ?? "main";
      if (channels.has(channel)) continue;
      channels.add(channel);
      result.set(i, []);
    }
  }
  return result;
}

export function spend(u: Unit, index: number, crew: Soldier[]) {
  if (u.squad) {
    const available = crew.filter((m) => m.stock[index] > 0 && u.squad!.people.includes(m));
    if (!available.length) return false;
    const shooter =
      available[Math.min(available.length - 1, Math.floor(u.squad.draws.next() * available.length))];
    shooter.stock[index]--;
  }
  u.ammo[index]--;
  return true;
}

export function infantryFactor(u: Unit, level: number) {
  if (!u.squad) return 1;
  const n = u.squad.people.length;
  return Math.min(1, level === 2 ? 0.1 + 0.1 * n : 0.36 + 0.02 * n);
}

export function casualties(u: Unit) {
  if (!u.squad || !u.card.roster) return 0;
  const { people, draws } = u.squad;
  const n = Math.ceil(u.hp / (u.card.hp / u.card.roster.length));
  const before = people.length;
  while (people.length > n) {
    const priority = Math.max(...people.map((m) => m.priority));
    const pool = people.filter((m) => m.priority === priority);
    const lost = pool[Math.min(pool.length - 1, Math.floor(draws.next() * pool.length))];
    people.splice(people.indexOf(lost), 1);
    u.squad.missing.push(lost);
    lost.stock.forEach((rounds, i) => {
      u.ammo[i] -= rounds;
      lost.stock[i] = 0;
    });
  }
  return before - people.length;
}
