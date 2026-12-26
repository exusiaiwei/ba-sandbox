import type { HeightField, SmokePuff, ViewshedResult } from "./heightfield";
import { groundScan, type FogGrid, type FogScan, type GroundObserver } from "./fog-scan.ts";

type Task = {
  scan: FogScan;
  finish: (fields: ViewshedResult[]) => void;
};

// Keep one map and one running job. Scrubbing can replace the waiting job
// many times. A canceled result must never repaint a newer frame or POV.
export class FogSampler {
  private worker?: Worker;
  private terrain?: HeightField;
  private disabled = false;
  private primed = false;
  private running = false;
  private current?: Task;
  private waiting?: Task;
  private sig = "";
  private timer?: number;

  cancel() {
    this.current = this.waiting = undefined;
  }

  stop() {
    this.cancel();
    this.worker?.terminate();
    this.worker = undefined;
    this.terrain = undefined;
    this.disabled = false;
    this.running = false;
    this.sig = "";
    this.primed = false;
    clearTimeout(this.timer);
  }

  sample(hf: HeightField, observers: GroundObserver[], extra: readonly SmokePuff[] | undefined,
    finish: Task["finish"]) {
    // A replacement field may share raw map data but use different sight rules.
    if (this.terrain !== hf) {
      this.stop();
      this.terrain = hf;
    }
    this.cancel();
    // A stationary deployment only needs one scan. Show it immediately, and
    // pay for a second terrain grid only if a large batch recurs.
    const large = observers.length >= 12;
    if (!large || !this.primed || this.disabled || typeof Worker === "undefined") {
      if (large) this.primed = true;
      finish(observers.map(u => groundScan(hf, u, extra)));
      return;
    }
    const fail = () => {
      const latest = this.waiting ?? this.current;
      this.stop();
      this.terrain = hf;
      this.disabled = true;
      if (latest) latest.finish(latest.scan.observers.map(u => groundScan(hf, u, latest.scan.smoke)));
    };

    // The smoke list can change in place. Snapshot only the moving parts;
    // the large immutable grid is copied once and never detached from the map.
    const scan: FogScan = {
      observers,
      smoke: [...hf.smokePuffs, ...(extra ?? [])].map(({ x, y, r }) => ({ x, y, r })),
    };
    if (this.sig !== hf.rubbleSignature) {
      scan.rubble = { sig: hf.rubbleSignature, footprints: [...hf.rubbleFootprints] };
    }
    if (this.running) {
      this.waiting = { scan: structuredClone(scan), finish };
      return;
    }
    this.current = { scan, finish };
    try {
      if (!this.worker) {
        const worker = new Worker(new URL("./fog-worker.ts", import.meta.url), { type: "module" });
        this.worker = worker;
        worker.onerror = worker.onmessageerror = () => { if (this.worker === worker) fail(); };
        worker.onmessage = ({ data }: MessageEvent<ViewshedResult[]>) => {
          if (this.worker !== worker) return;
          clearTimeout(this.timer);
          this.running = false;
          const task = this.current;
          this.current = undefined;
          if (this.waiting) {
            this.current = this.waiting;
            this.waiting = undefined;
            try { this.send(fail); } catch { fail(); }
          } else if (task) task.finish(data);
        };
        const { info, height, building, landcover } = hf.data;
        const grid: FogGrid = {
          info, rules: hf.rules, height: height.slice(), building: building.slice(), landcover: landcover.slice(),
        };
        worker.postMessage(grid, [grid.height.buffer, grid.building.buffer, grid.landcover.buffer]);
      }
      this.send(fail);
    } catch { fail(); }
  }

  private send(fail: () => void) {
    const { scan } = this.current!;
    this.worker!.postMessage(scan);
    if (scan.rubble) this.sig = scan.rubble.sig;
    this.running = true;
    this.timer = globalThis.setTimeout(fail, 4000);
  }
}
