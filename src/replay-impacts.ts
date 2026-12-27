import type { HeightField } from "./heightfield.ts";
import type { ParsedReplay, ReplayKill, SampledUnit } from "./replay.ts";
import type { ReplayTimelineFrame } from "./replay-timeline.ts";

interface Impact { loss: ReplayKill; t: number; x: number; y: number }
interface Fall extends Impact { sparse: boolean; initialHeight: number }
export interface VisualFrame extends ReplayTimelineFrame {
  displayUnits: (SampledUnit & { falling?: boolean })[];
  impacts: Impact[];
}

/** 战报、点亮与损失统计沿用击落时间。单独为爆炸和标记排序，长距离坠落可能跨过多次击杀。 */
export function impactTrack(replay: ParsedReplay, hf: HeightField) {
  const falls = new Map<number, Fall>();
  const events = replay.kills.map(loss => {
    const { x, y, airborneLoss: from } = loss;
    const event = { loss, t: loss.t, x, y };
    const u = from && replay.unitByNetId.get(loss.victimNetId);
    if (u && from) {
      // despawnMs 包含清理余量。通常最后一条位移就是触地，少数轨迹在空中截断。
      const last = u.t.length - 1;
      const atGround = u.elev[last] <= hf.ground(x, y) + 3;
      event.t = atGround ? Math.max(loss.t, Math.min(u.despawnMs, u.t[last])) : u.despawnMs;
      falls.set(u.netId, {
        ...event, initialHeight: Math.max(0, from.elev - hf.ground(from.x, from.y)),
        // 静止后的保位帧可能距落点仅 1 ms，不能直接把它当作坠落起点。
        sparse: last < 2 || u.t[last - 2] <= loss.t,
      });
    }
    return event;
  }).sort((a, b) => a.t - b.t);

  return (frame: ReplayTimelineFrame): VisualFrame => {
    const now = frame.tMs;
    let lo = 0, hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (events[mid].t < now - 5000) lo = mid + 1;
      else hi = mid;
    }
    const impacts: Impact[] = [];
    for (; lo < events.length && events[lo].t <= now; lo++) impacts.push(events[lo]);

    const displayUnits: VisualFrame["displayUnits"] = [];
    for (const unit of frame.units) {
      const fall = falls.get(unit.track.netId);
      if (!fall || now < fall.loss.t) {
        displayUnits.push(unit);
        continue;
      }
      if (now >= fall.t) continue;
      if (fall.sparse) {
        const a = fall.loss.airborneLoss!;
        const p = (now - fall.loss.t) / (fall.t - fall.loss.t);
        const x = a.x + (fall.x - a.x) * p, y = a.y + (fall.y - a.y) * p;
        displayUnits.push({ ...unit, falling: true, x, y, elev: hf.ground(x, y) + fall.initialHeight * (1 - p * p) });
      } else {
        // 保留连续飞行的位置和高度，只在最后一段收掉截断轨迹的剩余离地高度。
        const p = Math.min(1, (fall.t - now) / Math.min(650, fall.t - fall.loss.t));
        const ground = hf.ground(unit.x, unit.y);
        displayUnits.push({ ...unit, falling: true, elev: ground + Math.max(0, unit.elev - ground) * p * (2 - p) });
      }
    }
    return { ...frame, impacts, displayUnits };
  };
}
