// 时钟属于推演。只将这一帧允许观察的事件投给沙盘的公共画师。
import type { View } from "../src/view";
import { COLORS } from "../src/mark-colors";
import { nuclear } from "../src/effects/ammo";
import { EffectsLayer, type Destruction, DESTRUCTION_MS } from "../src/effects/layer";
import { NuclearLayer, NUCLEAR_MS } from "../src/effects/nuclear";
import { MotionLayer } from "../src/effects/motion";
import { SkullLayer } from "../src/effects/skull";
import { FireLayer, gunForAmmo } from "../src/effects/fire";
import type { Encounter, Event, Team, Unit } from "./engine/engagement";
import type { Perspective } from "./perspective";

const isNuclear = (e: Event) => e.kind === "impact" && !!e.roundId && nuclear.has(e.roundId);
type Sample = { time: number; x: number; y: number; elev: number };

export function combatEffects(view: View, root: HTMLElement) {
  const hf = view.hf!;
  const skulls = new SkullLayer(root);
  const hits = new EffectsLayer(view.scene);
  const losses: { t: number; x: number; y: number; team: Team }[] = [];
  const trails = new WeakMap<Unit, Sample[]>();
  let fire: FireLayer | undefined, blasts: NuclearLayer | undefined, motion: MotionLayer | undefined;

  function sync(sim: Encounter, units: Unit[], side: Perspective) {
    const ms = sim.time * 1000;
    const visible = new Set(units.map(u => u.id));
    const destroyed: Destruction[] = [];
    losses.length = 0;
    fire?.begin();
    blasts?.begin();
    for (let i = sim.events.length - 1; i >= 0; i--) {
      const e = sim.events[i], atMs = e.time * 1000, age = ms - atMs;
      if (age >= NUCLEAR_MS) break;
      const [x, z] = e.loss?.pos ?? e.point;
      const seed = Math.floor(atMs + x * 7 + z);
      if (e.loss && age < DESTRUCTION_MS) {
        // 骷髅是全局反馈，跟实录一样。不可见单位的射击和火光不泄露给另一方。
        losses.push({ x, y: z, t: atMs, team: e.loss.team });
        if (side === "all" || side === e.loss.team || e.loss.spotted)
          destroyed.push({ kind: "destruction", seed, atMs, x, z, ground: hf.meshHeight(x,z) * view.exag });
      }
      if (side !== "all" && !visible.has(e.who)) continue;
      if (isNuclear(e)) {
        if (!blasts) { blasts = new NuclearLayer(view.scene); blasts.begin(); }
        blasts.draw(x, hf.meshHeight(x,z) * view.exag, z, age, seed, view.mode);
      }
      if (e.muzzle && age < 1400 && view.mode === "3d") {
        const kind = gunForAmmo(e.roundId!);
        if (!kind) continue;
        const [dx,dz,dy,height] = e.muzzle;
        const h = hf.meshHeight(x,z) * view.exag + height - hf.ground(x,z);
        if (!fire) { fire = new FireLayer(view.scene); fire.begin(); }
        fire.gun(kind,age,seed,x,h,z,x+dx,h+dy,z+dz);
      }
    }
    fire?.end();
    blasts?.end();
    hits.draw(destroyed,ms,view.mode);
    motion?.begin();
    if (view.mode === "3d") for (const [i,u] of units.entries()) {
      if (u.squad || u.flight) continue;
      const [x,y] = u.pos, seed = i + u.card.id;
      if (u.air) {
        if (!motion) { motion = new MotionLayer(view.scene); motion.begin(); }
        motion.rotor(hf,view.exag,ms,seed,x,y,u.air.height);
        continue;
      }
      // 只缓存已经观察到的实际位置，读档换实体、长时间失联时不跨段画线。
      let samples = trails.get(u);
      if (!samples) { samples = []; trails.set(u,samples); }
      const last = samples.at(-1);
      if (last && ms - last.time > 500) samples.length = 0;
      if (!last || ms - last.time >= 60) samples.push({ time:ms, x, y, elev:hf.ground(x,y) });
      while (samples.length && samples[0].time < ms - 3000) samples.shift();
      if (samples.length < 2) continue;
      if (!motion) { motion = new MotionLayer(view.scene); motion.begin(); }
      let j = samples.length - 1;
      motion.vehicle(hf,view.exag,ms,seed,t => {
        while (j >= 0 && samples[j].time > t) j--;
        return samples[j] ?? null;
      });
    }
    motion?.end();
  }
  return {
    sync, nuclear:isNuclear,
    project(sim: Encounter) {
      skulls.draw(view,losses,sim.time * 1000,loss => COLORS[loss.team === "A" ? "own" : "enemy"].hex);
    },
    dispose() {
      skulls.clear();
      hits.clear();
      blasts?.dispose();
      fire?.dispose();
      motion?.dispose();
    },
  };
}
