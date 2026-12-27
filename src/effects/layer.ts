import type { Object3D } from "three";
import { getAppearance, type Appearance } from "../appearance.ts";
import { EffectBatches } from "./batches.ts";
import { classic } from "./classic.ts";
import { burst } from "./burst.ts";

export const DESTRUCTION_MS = 5000;
export const MAX_DESTRUCTIONS = 64;
export type EffectStyle = Appearance["effects"];
/** 沙盘水平面为 x/z，ground 已应用地形夸张。只传入宿主准许显示的事件。 */
export type Destruction = Readonly<{
  kind: "destruction";
  atMs: number;
  seed: number;
  x: number;
  z: number;
  ground: number;
}>;

export type DestructionPainter = (event: Destruction, ageMs: number, is3d: boolean, style: EffectStyle) => void;

const painters = { classic, burst };

/** 一层对应一个时钟。每次直接采样整帧，暂停、跳转、倒放都不积累粒子状态。 */
export class EffectsLayer {
  private active?: { batches: EffectBatches; paint: DestructionPainter; variant: EffectStyle["destruction"] };
  private parent: Object3D;

  constructor(parent: Object3D) {
    this.parent = parent;
  }

  draw(events: readonly Destruction[], timeMs: number, mode: "2d" | "3d", style = getAppearance().effects) {
    if (this.active && this.active.variant !== style.destruction) this.clear();
    this.active?.batches.reset();
    let count = 0;
    for (const event of events) {
      const age = timeMs - event.atMs;
      if (!(age >= 0 && age <= DESTRUCTION_MS)) continue;
      if (!this.active) {
        const batches = new EffectBatches();
        batches.group.name = "destruction:" + style.destruction;
        const paint = painters[style.destruction](batches, MAX_DESTRUCTIONS);
        this.active = { batches, paint, variant: style.destruction };
        this.parent.add(batches.group);
      }
      this.active.paint(event, age, mode === "3d", style);
      if (++count === MAX_DESTRUCTIONS) break;
    }
    this.active?.batches.flush();
  }

  clear() {
    this.active?.batches.dispose();
    this.active = undefined;
  }
}
