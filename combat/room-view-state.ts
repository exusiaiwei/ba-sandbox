import type { Frame, Order, Point, Side, UnitFrame } from "./room-contract.ts";

export type Pose = { pos: Point; heading: number; altitude: number };
type TrackedUnit = Pick<UnitFrame, "id" | "team" | "unitId" | "hp" | "pos" | "heading" | "altitude" | "roof">;
type PoseFrame = Pick<Frame, "tick" | "time" | "paused"> & { units: TrackedUnit[] };
type Track = { unit: TrackedUnit; start: Pose; turn: number };

/** 只在相邻两张可见快照之间补帧。丢失目标立即清理，重新点亮不跨段连线。 */
export class RoomTracks {
  private start = 0;
  private duration = 0;
  private time = 0;
  private tick = -1;
  private tracks = new Map<string, Track>();

  sync(frame: PoseFrame, now: number, reset = false) {
    const next = new Map<string, Track>();
    const elapsed = now - this.start;
    const fresh = this.tick !== frame.tick;
    let changed = false, duplicate = !fresh && !reset && !frame.paused && frame.time === this.time;
    for (const unit of frame.units) {
      // The board positions stationed squads as a group. Break the track on
      // both entry and exit, even if the same squad keeps its original ID.
      if (unit.hp <= 0) continue;
      const prev = !reset && this.tracks.get(unit.id)?.unit;
      const same = prev && prev.team === unit.team && prev.unitId === unit.unitId;
      duplicate &&= !!same && prev.roof === unit.roof && prev.heading === unit.heading && prev.altitude === unit.altitude &&
        prev.pos[0] === unit.pos[0] && prev.pos[1] === unit.pos[1];
      const start = same && prev.roof === undefined && unit.roof === undefined
        ? this.sample(unit.id, now)! : { pos: unit.pos, heading: unit.heading, altitude: unit.altitude ?? 0 };
      const delta = unit.heading - start.heading;
      const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
      if (Math.abs(turn) > 1e-6 || start.altitude !== (unit.altitude ?? 0) ||
          start.pos[0] !== unit.pos[0] || start.pos[1] !== unit.pos[1]) changed = true;
      next.set(unit.id, { unit, start, turn });
    }
    // Local selection and HUD changes re-submit the same snapshot. Keep its
    // interpolation clock. Playback speed scales world time, not packet rate.
    if (duplicate && next.size === this.tracks.size) return false;
    this.duration = !changed || !fresh || frame.paused || frame.time <= this.time || elapsed <= 0 || elapsed > 500
      ? 0 : Math.min(180, elapsed);
    this.start = now;
    this.tick = frame.tick;
    this.time = frame.time;
    this.tracks = next;
    return fresh;
  }

  moving(now: number) {
    return now < this.start + this.duration;
  }

  sample(id: string, now: number): Pose | undefined {
    const track = this.tracks.get(id);
    if (!track) return;
    const { unit, start, turn } = track;
    const t = this.duration ? Math.max(0, Math.min(1, (now - this.start) / this.duration)) : 1;
    const lerp = (a: number, b: number) => a + (b - a) * t;
    return {
      pos: [lerp(start.pos[0], unit.pos[0]), lerp(start.pos[1], unit.pos[1])],
      heading: start.heading + turn * t,
      altitude: lerp(start.altitude, unit.altitude ?? 0),
    };
  }
}

export function selectFriendly(side: Side, visible: ReadonlyMap<string, UnitFrame>, current: ReadonlySet<string>,
  hit: Iterable<string>, mode: "replace" | "extend" | "toggle") {
  const own = (id: string) => {
    const u = visible.get(id);
    return u?.team === side && u.hp > 0;
  };
  const ids = new Set(mode === "replace" ? [] : [...current].filter(own));
  for (const id of hit) {
    if (!own(id)) continue;
    if (mode === "toggle" && ids.has(id)) ids.delete(id);
    else if (ids.size < 64) ids.add(id);
  }
  return ids;
}

/** 按住鼠标时单位也可能消失，松手必须重验目标，不能把追击错发成地面移动。 */
export function fieldOrder(side: Side, visible: ReadonlyMap<string, UnitFrame>, selected: ReadonlySet<string>,
  target: string | undefined, point: Point | null, attackMove: boolean, append: boolean): Extract<Order, { kind: "stop" | "move" | "attackMove" | "attack" }> | undefined {
  const ids = [...selectFriendly(side, visible, selected, [], "extend")];
  if (!ids.length) return;
  if (target !== undefined) {
    const u = visible.get(target);
    if (u && u.team !== side && u.hp > 0) return { kind: "attack", ids, target, append };
    return;
  }
  if (point) return { kind: attackMove ? "attackMove" : "move", ids, point, append };
}

/** 编组只在当前席位内保存短 ID。召回和 Tab 循环时重查存活与归属。 */
export class RoomGroups {
  private slots = new Map<number, Set<string>>();
  private cycle?: Set<string>;
  private readonly side: Side;
  private readonly visible: ReadonlyMap<string, UnitFrame>;
  constructor(side: Side, visible: ReadonlyMap<string, UnitFrame>) {
    this.side = side;
    this.visible = visible;
  }

  save(slot: number, selected: ReadonlySet<string>) {
    const ids = selectFriendly(this.side, this.visible, selected, [], "extend");
    if (ids.size) this.slots.set(slot, ids);
  }

  recall(slot: number) {
    const ids = this.slots.get(slot);
    return ids && selectFriendly(this.side, this.visible, ids, [], "extend");
  }

  reset() { this.cycle = undefined; }

  tab(selected: ReadonlySet<string>, reverse = false) {
    const ids = selectFriendly(this.side, this.visible, this.cycle ?? selected, [], "extend");
    if (ids.size < 2) { this.reset(); return; }
    this.cycle = ids;
    const all = [...ids];
    const current = selected.size === 1 ? all.indexOf([...selected][0]) : -1;
    const index = reverse ? (current < 0 ? all.length : current) - 1 : current + 1;
    return all[index] ? new Set([all[index]]) : ids;
  }
}

/** 只画己方确认中的落点。指定攻击不能回退到报文坐标或上次看到的位置。 */
export function orderDestination(unit: UnitFrame, side: Side, visible: ReadonlyMap<string, UnitFrame>) {
  const order = unit.order;
  if (unit.team !== side || !order || unit.hp <= 0) return;
  if (order.kind === "attack") {
    const other = order.target && visible.get(order.target);
    return other && other.team !== side && other.hp > 0 ? other.pos : undefined;
  }
  return order.point;
}
