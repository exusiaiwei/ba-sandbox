import type { Card } from "./engine/engagement.ts";
import { capacity } from "./transport.ts";
import type { Purchase } from "./reinforcements.ts";

// Keep individual clicks even for identical units. Removing a vehicle or
// adding one later must never lose, duplicate or split a selected squad.
export type Choice = { card: Card; fill?: boolean };

export function arrange(picks: readonly Choice[]) {
  const rows = picks.map(source => {
    const {total} = capacity(source.card, []);
    return {
      source, order: { card:source.card, passengers:[] as Card[], freight:0 } satisfies Purchase,
      total, space:total,
    };
  });
  const carriers = rows.filter(row => row.space > 0);
  const aboard = new Set<typeof rows[number]>();
  // ShopOrdering.Rebuild cycles through the transports after each boarding.
  // A squad that cannot fit anywhere keeps its own ground order.
  let cursor = 0;
  for (const row of rows) {
    const size = row.source.card.roster?.length;
    if (!size) continue;
    for (let i=0; i<carriers.length; i++) {
      const index = (cursor+i)%carriers.length;
      const vehicle = carriers[index];
      if (vehicle.space < size) continue;
      vehicle.order.passengers.push(row.source.card);
      vehicle.space -= size;
      aboard.add(row);
      cursor = (cursor+1)%carriers.length;
      break;
    }
  }
  for (const {source,order} of rows) {
    if (source.fill) order.freight = capacity(order.card,order.passengers).freight;
  }
  return rows.filter(row=>!aboard.has(row));
}
