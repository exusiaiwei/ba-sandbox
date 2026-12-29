import type { Placement } from "./engine/engagement.ts";
import type { HeightField } from "../src/heightfield";
import { makeGrid, snapPoint, type NavInit, type PathReply, type PathRequest } from "../src/navigation";
import type { Point } from "../src/route";
import { decodeGraphs } from "../src/game-navigation.ts";
import { mapAsset } from "../src/maps";
import { entryCosts } from "./spawns.ts";

// Use the sandbox's map graph, with the same surface-grid fallback as route planning.
export function navigation(hf: HeightField, slug: string) {
  const data = hf.data;
  const source = data.navigation ?? new URL(data.navigationUrl ?? mapAsset(slug, "navigation.bin"), document.baseURI).href;
  const grid = makeGrid(data.info.landcover, data.landcover, data.building, data.roadPatches,
    hf.rubbleFootprints.length ? (x, y) => hf.building(x, y) : undefined);
  const worker = new Worker(new URL("../src/navigation-worker.ts", import.meta.url), { type: "module" });
  const pending = new Map<number, (reply?: PathReply) => void>();
  let seq = 0, closed = false;
  function close() {
    closed = true;
    worker.terminate();
    for (const finish of pending.values()) finish();
  }
  worker.onerror = close;
  worker.onmessage = ({ data }: MessageEvent<PathReply>) => pending.get(data.id)?.(data);
  worker.postMessage({ grid, graphs: { source, slug } } satisfies NavInit);

  async function route(u: Placement, a: Point, to: Point, fast = false) {
    const b = snapPoint(to, grid, 18);
    if (!b || closed) return null;
    const id = ++seq, startHeight = hf.ground(...a);
    const reply = await new Promise<PathReply | undefined>(resolve => {
      const finish = (r?: PathReply) => {
        pending.delete(id);
        clearTimeout(timer);
        resolve(r);
      };
      const timer = setTimeout(finish, 25000);
      pending.set(id, finish);
      worker.postMessage({ id, mode: fast ? "fast" : "move", a, b, speed: u.card.speed,
        startHeight, elevation: startHeight - hf.ground(...b) } satisfies PathRequest);
    });
    if (!reply?.result) return null;
    return { path: reply.result.path, fallback: reply.loadFailed || reply.result.source === "fallback" };
  }
  // Pay for the additional graph only when comparing several native entries.
  async function loadMain() {
    const response = typeof source === "string" ? await fetch(source, { signal: AbortSignal.timeout(12000) }) : new Response(source);
    if (!response.ok || !response.body) throw new Error("增援导航图不可用");
    const buffer = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    return decodeGraphs(buffer, slug, grid).main;
  }
  let main: ReturnType<typeof loadMain> | undefined;
  async function costs(origins: Point[], destination: Point) {
    const graph = await (main ??= loadMain().catch(e => { main = undefined; throw e; }));
    if (closed) throw new Error("地图已关闭");
    return entryCosts(graph, origins, destination);
  }
  return { grid, route, costs, close };
}
