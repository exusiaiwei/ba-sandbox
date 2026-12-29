import type { decodeGraphs } from "../src/game-navigation.ts";
import { Frontier } from "../src/navigation.ts";
import type { Point } from "../src/route";

type Graph = ReturnType<typeof decodeGraphs>["main"];
const LAND = 1 | 8 | 16;

// SpawnUtils.TryGetBestSpawner (12453) uses a single reverse-link batch from
// the requested destination. The 27 local .ng main graphs all have these base
// costs. This query has no per-vehicle fast-move overrides.
export function entryCosts(graph: Graph, origins: Point[], destination: Point) {
  const { x, y, start, target, mask, length, step } = graph;
  function nearest(p: Point) {
    let best = -1, min = 32 * step ** 2; // (4 sqrt(2) * CellSize)^2
    for (let i = 0; i < x.length; i++) {
      const d = (x[i] - p[0]) ** 2 + (y[i] - p[1]) ** 2;
      if (d >= min) continue;
      for (let e = start[i]; e < start[i+1]; e++) {
        if (!mask[e] || (mask[e] & ~LAND)) continue;
        best = i;
        min = d;
        break;
      }
    }
    return best;
  }
  const goal = nearest(destination);
  if (goal < 0) return origins.map(() => Infinity);
  const nodes = origins.map(nearest), pending = new Set(nodes.filter(i => i >= 0));
  const cost = new Float64Array(x.length).fill(Infinity);
  const closed = new Uint8Array(x.length), q = new Frontier();
  // A fixed visit budget treated distant entries as disconnected on large maps.
  // Each node closes at most once, so the graph itself bounds this search.
  cost[goal] = 0;
  q.push(goal, 0);
  while (pending.size && q.size) {
    const u = q.pop();
    if (closed[u]) continue;
    closed[u] = 1;
    pending.delete(u);
    for (let e = start[u]; e < start[u+1]; e++) {
      const v = target[e];
      if (closed[v]) continue;
      // Reverse search looks up the link in the actual direction of travel.
      let back = start[v];
      while (back < start[v+1] && target[back] !== u) back++;
      if (back === start[v+1]) continue;
      const m = mask[back];
      if (!m || (m & ~LAND)) continue;
      const next = cost[u] + length[back] * (m & 16 ? 10 : m & 1 ? 5 : 1);
      if (next >= cost[v]) continue;
      cost[v] = next;
      q.push(v, next);
    }
  }
  // Partial and failed routes are not valid paid deployments in the sandbox.
  return nodes.map(i => i >= 0 && closed[i] ? cost[i] : Infinity);
}

// ShopOrdering.ExecuteOrder uses 11 × 11 slots, 18 m apart. The board's
// vertical axis points south, opposite to positive world Z.
export function* arrivalSlots([x,y]: Point): Generator<Point> {
  yield [x,y];
  for (let ring = 1; ring <= 5; ring++) {
    const r = ring * 18;
    for (let d = -r + 18; d <= r; d += 18) yield [x+r, y-d];
    for (let d = r - 18; d >= -r; d -= 18) yield [x+d, y-r];
    for (let d = r - 18; d >= -r; d -= 18) yield [x-r, y-d];
    for (let d = -r + 18; d <= r; d += 18) yield [x+d, y+r];
  }
}
