import { DESTRUCTION_MS, EffectsLayer, MAX_DESTRUCTIONS, type Destruction } from "../src/effects/layer";
import { SkullLayer } from "../src/effects/skull";
import { COLORS } from "../src/mark-colors";
import type { View } from "../src/view";
import type { MiniMark } from "../src/minis";
import { orderDestination } from "./room-view-state.ts";
import type { ActionFrame, Point, Side, UnitFrame } from "./room-contract";

type Loss = Destruction & { t: number; y: number; team: Side };

/** 只画托管端已授权的坐标。来向缺失时单独画命中，不从本地规划反推射手。 */
export function roomEffects(view: View, root: HTMLElement) {
  const skulls = new SkullLayer(root);
  const hits = new EffectsLayer(view.scene);
  let losses: Loss[] = [];
  let flashes: (ActionFrame & { t: number })[] = [];
  let command: { t: number; point: Point; color: string; target?: string } | undefined;

  function events(list: ActionFrame[], now: number) {
    for (const e of list) {
      if (e.kind === "kill") {
        const [x, z] = e.point;
        losses.push({ kind: "destruction", seed: Math.floor(now + 7 * x + z), t: now, atMs: now,
          x, y: z, z, team: e.team, ground: (view.hf?.meshHeight(x, z) ?? 0) * view.exag });
      } else flashes.push({ ...e, t: now });
    }
    if (losses.length > MAX_DESTRUCTIONS) losses = losses.slice(-MAX_DESTRUCTIONS);
    if (flashes.length > 128) flashes = flashes.slice(-128);
  }

  function advance(now: number) {
    if (command && now - command.t >= 640) command = undefined;
    if (flashes.length) flashes = flashes.filter(f => now - f.t < 300);
    if (losses.length) {
      losses = losses.filter(l => now - l.t < DESTRUCTION_MS);
      hits.draw(losses, now, view.mode);
    }
    return !!(losses.length || flashes.length || command);
  }

  function draw(ctx: CanvasRenderingContext2D, now: number, side: Side, selected: ReadonlySet<string>,
    visible: ReadonlyMap<string, UnitFrame>, model: (id: string) => MiniMark | undefined) {
    // 按当前权威帧标记各自的编队落点。追击只连向当前可见的敌方棋子。
    ctx.save();
    ctx.lineWidth = 1.5;
    for (const id of selected) {
      const unit = visible.get(id), mark = model(id);
      if (!mark || !unit?.order) continue;
      const goal = orderDestination(unit, side, visible);
      if (!goal) continue;
      const target = unit.order.kind === "attack" && unit.order.target ? model(unit.order.target) : undefined;
      const a = view.project(...mark.pts[0], (mark.liveAltitude || mark.roof || 2) / view.exag);
      const b = view.project(...(target?.pts[0] ?? goal), (target?.liveAltitude || target?.roof || 2) / view.exag);
      if (!a.visible || !b.visible) continue;
      const reach = target ? 10 : 4;
      const angle = Math.atan2(a.y - b.y, a.x - b.x);
      ctx.strokeStyle = target ? "#ff8e69" : unit.order.kind === "move" ? "#ffe0a2" : "#ffb552";
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x + reach * Math.cos(angle), b.y + reach * Math.sin(angle));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(b.x, b.y, reach, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
    skulls.draw(view, losses, now, k => COLORS[k.team === "A" ? "own" : "enemy"].hex);
    ctx.save();
    ctx.lineCap = "round";
    for (const f of flashes) {
      const t = (now - f.t) / 300;
      const shot = f.kind === "fire";
      const p = view.project(...(shot && f.from ? f.from : f.point), 2);
      if (!p.visible || t >= 1) continue;
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = shot ? "#ffedbb" : "#ffa557";
      ctx.lineWidth = shot ? 1.6 : 2;
      if (f.from) {
        const q = view.project(...(shot ? f.point : f.from), 2);
        if (q.visible) {
          const u = shot ? t : Math.max(0, .28 - t);
          const v = shot ? Math.max(0, u - .2) : 0;
          ctx.beginPath();
          ctx.moveTo(p.x + (q.x - p.x) * v, p.y + (q.y - p.y) * v);
          ctx.lineTo(p.x + (q.x - p.x) * u, p.y + (q.y - p.y) * u);
          ctx.stroke();
        }
      }
      const r = shot ? 4 * (1 - t) : 4 + 8 * t;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = i * Math.PI / 3 + .32, x = r * Math.cos(a), y = r * Math.sin(a);
        ctx.moveTo(p.x + x * t, p.y + y * t);
        ctx.lineTo(p.x + x, p.y + y);
      }
      ctx.stroke();
    }
    if (command?.target && !visible.has(command.target)) command = undefined;
    if (command) {
      const { x, y, visible } = view.project(...command.point, 2);
      const t = Math.min(1, (now - command.t) / 640);
      if (visible) {
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = command.color;
        ctx.lineWidth = 2;
        ctx.shadowColor = "#211906";
        ctx.shadowBlur = 3;
        for (let i = 0; i < 4; i++) {
          const a = i * Math.PI / 2;
          ctx.beginPath();
          ctx.arc(x, y, 5 + 13 * (1 - t) ** 3, a + .2, a + 1.36);
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  return {
    events, advance, draw,
    mark(point: Point, move: boolean, target?: string) {
      command = { point, target, color: move ? "#ffe0a2" : "#ff9363", t: performance.now() };
    },
    close() {
      hits.clear();
      skulls.clear();
    },
  };
}
