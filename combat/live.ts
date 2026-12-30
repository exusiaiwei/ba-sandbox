// Local combat session. No scene, inputs or DOM ownership.
// const board = await sb.combat.open({ economy: { A: {}, B: {} } })
// sb.combat.subscribe(w => draw(w.marks(), w.session))
// await board.interact(squad, carrier)
// await board.fireMission(gun, target.pos, { ammo: "guided", duration: "short" })
// board.designate(observer, target)        // may also be issued after launch
// await board.fireMission(gun, a, { ammo: "smoke", duration: "normal", mode: "creeping", end: b }, true)
// await board.unloadAt(carrier, [x, y])     // "here" for an immediate unload
// await board.reinforceAt("A", [x, y], { card: board.cards.get(235) })
// await sb.combat.play()
// const save = await sb.combat.checkpoint()
// await sb.combat.step(10)
// save.restore()
// A clock is shared by all callers on this board, including when it is empty.
// Reacquire unit references by id after restore/reset. Close before changing
// the rules. Omitting economy lets the editor add reinforcements freely.
import type { localBoard } from "../src/main";
import type { HeightField } from "../src/heightfield";
import type { BuildingHit } from "../src/buildings";
import type { Mark } from "../src/scene-contract.ts";
import { fetchCardBytes } from "./card-source.ts";
import { bindCombat } from "./binding.ts";
import type { Card } from "./engine/engagement.ts";
import { navigation } from "./navigation";
import { createSandbox } from "./sandbox";
import { Playback, speeds, type Rate } from "./time.ts";
import type { Rules } from "./reinforcements";


export type Sandbox = ReturnType<typeof createSandbox> & Pick<Awaited<ReturnType<typeof bindCombat>>, "environment"> & {
  hf: HeightField;
  garrisonAt(p: [number, number]): BuildingHit | null;
};
type Options = {
  deployment?: Mark[];
  roomCurrent?: () => boolean;
  signal?: AbortSignal;
  scenario?: (cards: Map<number,Card>, nav: ReturnType<typeof navigation>) => Promise<Mark[]>;
  report?: (msg: string) => void;
};

export function localClock(board: NonNullable<typeof localBoard>) {
  let world: Sandbox | undefined;
  let opening: Promise<Sandbox> | undefined;
  let cleanup: (() => void) | undefined;
  let valid: (() => boolean) | undefined;
  let generation = 0;
  let frame = 0, background = 0, shared = false;
  const clock = new Playback();
  const listeners = new Set<(state: Sandbox) => void>();
  const onClose = new Set<() => void>();
  function notify() {
    if (world) for (const listener of listeners) listener(world);
  }
  function pause() {
    cancelAnimationFrame(frame);
    clearInterval(background);
    const dt = clock.stop(performance.now());
    if (world?.session.running && dt) world.session.tick(dt);
    world?.session.pause();
  }
  function close() {
    generation++;
    pause();
    clock.speed = 1;
    world?.session.close();
    cleanup?.();
    cleanup = valid = world = opening = undefined;
    listeners.clear();
    const closing = [...onClose];
    onClose.clear();
    for (const listener of closing) listener();
  }
  function refresh() {
    if (valid && !valid()) return close();
    if (world) { if (!shared) world.sync(); notify(); }
  }
  board.onChange(refresh);
  board.onSwitch(() => { if (world || opening) close(); });
  window.addEventListener("hashchange", refresh);
  async function connect(token: number, rules: Rules, options: Options) {
    await board.ready;
    const hf = board.view.hf, current = board.capture();
    const local = () => generation === token && board.view.hf === hf && current() &&
      (options.roomCurrent ? options.roomCurrent() : board.local);
    if (!hf || !local()) throw new Error("当前沙盘无法进入推演");
    const data = await fetchCardBytes(options.signal);
    if (!local()) throw new Error("地图或方案已切换");
    const { environment, cards: catalogue } = await bindCombat(board.environment, data, hf.rules);
    if (!local()) throw new Error("地图或方案已切换");
    const { slug, spawns } = hf.data.info;
    const nav = navigation(hf, slug);
    try {
      // UI 推演只读入场副本。显式调用本机开发接口时才跟随编辑器。
      const scenario = (await options.scenario?.(catalogue, nav)) ?? options.deployment;
      if (!local()) throw new Error("地图或方案已切换");
      const garrisonAt = (p: [number, number]) => board.scenery.garrisonAt(...p);
      const sandbox = createSandbox({ map: slug, spawns, hf, grid: nav.grid, route: nav.route, costs: nav.costs,
        cards: catalogue, marks: () => scenario ?? board.snapshot().marks.slice(),
        garrisonAt, report: options.report ?? (text => console.warn(text)),
      }, rules);
      shared = !!options.roomCurrent;
      world = Object.assign(sandbox, { environment, hf,
        garrisonAt: (p: [number, number]) => board.scenery.findBuilding(...p, 1, { includeNonEnterable: true, includeDestroyed: true }),
      });
      cleanup = nav.close;
      valid = local;
      return world;
    } catch (e) { nav.close(); throw e; }
  }
  function open(rules: Rules = {}, options: Options = {}) {
    if (valid && !valid()) close();
    if (world) return Promise.resolve(world);
    if (!opening) {
      const token = generation;
      opening = connect(token, rules, options).finally(() => { if (token === generation) opening = undefined; });
    }
    return opening;
  }
  function setSpeed(speed: Rate) {
    if (!speeds.includes(speed)) throw new Error("倍速无效");
    if (world?.session.running) world.session.tick(clock.elapsed(performance.now()));
    clock.speed = speed;
    notify();
  }
  return {
    open, close, pause, setSpeed,
    get speed() { return clock.speed; },
    cycleSpeed() { setSpeed(clock.speed === 1 ? 2 : clock.speed === 2 ? 4 : 1); },
    get current() { if (valid && !valid()) close(); return world; },
    onClose(listener: () => void) {
      onClose.add(listener);
      return () => onClose.delete(listener);
    },
    subscribe(listener: (state: Sandbox) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async play() {
      const s = await open();
      if (s !== world) return;
      cancelAnimationFrame(frame);
      if (!s.session.running) clock.start(performance.now());
      s.session.play();
      function advance() {
        if (s !== world || !s.session.running) return;
        if (!valid?.()) return close();
        const dt = clock.elapsed(performance.now());
        // 托管页切到后台也继续运行，系统挂起后避免一次补算整段空档。
        s.session.tick(shared ? Math.min(dt, clock.speed) : dt);
        notify();
      }
      function tick() {
        if (s !== world || !s.session.running) return;
        frame = requestAnimationFrame(tick);
        advance();
      }
      clearInterval(background);
      if (shared) background = window.setInterval(() => { if (document.hidden) advance(); }, 100);
      frame = requestAnimationFrame(tick);
    },
    async step(seconds = 1) {
      const s = await open();
      if (s !== world) return;
      pause();
      await s.session.advanceAsync(seconds);
      notify();
    },
    async checkpoint() {
      const s = await open();
      pause();
      await s.settled();
      if (s !== world) throw new Error("地图或方案已切换");
      const saved = s.checkpoint();
      return { time: saved.time, restore() {
        if (s !== world || !valid?.()) throw new Error("地图或方案已切换");
        pause();
        saved.restore();
        notify();
      } };
    },
  };
}
