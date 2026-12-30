import type { Environment } from "../src/environment.ts";
import type { HeightField } from "../src/heightfield.ts";
import type { BuildingHit } from "../src/buildings.ts";
import type { Mark } from "../src/scene-contract.ts";
import { sameVisionRules } from "../src/vision-rules.ts";
import { fetchCardBytes } from "./card-source.ts";
import { normalizeOrder, roster, type Command, type Input, type Opening, type Output } from "./hosted/contract.ts";
import type { Frame, Point, Side } from "./room-contract.ts";

interface Options {
  hf: HeightField;
  environment: Environment;
  marks: readonly Mark[];
  garrisonAt(p: Point): BuildingHit | null;
  signal?: AbortSignal;
  cardBytes?: ArrayBuffer;
  frames(a: Frame, b: Frame): void;
  error(message: string, fatal?: true): void;
}

export interface Host {
  order(side: Side, order: unknown): void;
  pause(paused: boolean): void;
  close(): void;
}

// 仅读取当前部署和计算所需的栅格。位图、签名包、装饰、标注正文及房间凭据不进入 Worker。
export function openingFor({ hf, environment: env, marks, garrisonAt }: Pick<Options, "hf" | "environment" | "marks" | "garrisonAt">): Opening {
  if (env.source !== "site" || !sameVisionRules(hf.rules, env.rules)) throw Error("当前环境不支持房间对战");
  const { info, height, landcover, building, roadPatches, navigation } = hf.data;
  const units = roster(marks, info.slug, hf.W, hf.H);
  const { schema, channel, gameVersion, rules, rulesId, rulesRevision, unitsRevision, catalog } = env;
  const houses = new Map<string, BuildingHit>();
  for (const mark of units) {
    if (mark.garrison === false || catalog.unitDef(mark.unitId)?.type !== "Infantry") continue;
    const point = mark.pts[0];
    const hit = garrisonAt(point);
    if (hit) houses.set(point.join(","), hit);
  }
  return {
    data: { info, height, landcover, building, roadPatches, navigation, tactical: null },
    smokes: hf.smokePuffs, rubble: hf.rubbleFootprints, houses, marks: units,
    profile: { schema, channel, gameVersion, rules, rulesId, rulesRevision, unitsRevision },
    catalog: { gameVersion: catalog.gameVersion, units: catalog.units, specs: catalog.specs,
      artillerySmoke: catalog.replaySmokeAmmo() },
  };
}

export async function openHost(options: Options): Promise<Host> {
  const { signal, hf, frames, error } = options;
  signal?.throwIfAborted();
  const opening = openingFor(options);
  const cards = options.cardBytes ?? await fetchCardBytes(signal);
  signal?.throwIfAborted();
  const worker = new Worker(new URL("./hosted/worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve, reject) => {
    let ready = false, closed = false;
    const timer = setTimeout(() => fail("对战准备超时，请重试"), 30000);
    function shutdown() {
      if (closed) return;
      closed = true;
      signal?.removeEventListener("abort", close);
      clearTimeout(timer);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      worker.terminate();
    }
    function close() {
      shutdown();
      if (!ready) reject(signal?.reason ?? new DOMException("已取消对战", "AbortError"));
    }
    function fail(message: string) {
      if (closed) return;
      shutdown();
      if (ready) error(message, true);
      else reject(new Error(message));
    }
    const send = (msg: Command) => { if (!closed) worker.postMessage(msg); };
    const host: Host = {
      close,
      pause(paused) { if (typeof paused === "boolean") send({ op: "pause", paused }); },
      order(side, value) {
        if (closed || (side !== "A" && side !== "B")) return;
        const order = normalizeOrder(value, hf.W, hf.H);
        if (order) {
          // 只采信本机沙盘拾取到的建筑，客端不能指定驻楼容量和坐标。
          const hit = order.kind === "unload" && order.point ? options.garrisonAt(order.point) : null;
          send({ op: "order", side, order, building: hit?.dist === 0 ? hit : undefined });
        } else if (side === "A") error("请检查所选单位和落点");
      },
    };
    signal?.addEventListener("abort", close, { once: true });
    worker.onerror = worker.onmessageerror = () => fail("战斗托管中断，请重新开始");
    worker.onmessage = ({ data }: MessageEvent<Output>) => {
      if (closed) return;
      if (data.op === "error") return data.fatal ? fail(data.message) : error(data.message);
      frames(data.a, data.b);
      if (!ready && !closed) {
        ready = true;
        clearTimeout(timer);
        resolve(host);
      }
    };
    try {
      // 只转移刚下载的战斗卡；沙盘仍持有原栅格，退出对战后无需重新加载地图。
      worker.postMessage({ op: "init", opening, cards } satisfies Input, [cards]);
    } catch { fail("当前部署无法载入战斗"); }
  });
}
