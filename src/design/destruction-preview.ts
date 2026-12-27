import type { View } from "../view.ts";
import { iconTint } from "../icons.ts";
import { getFieldPalette } from "../appearance.ts";
import { SkullLayer } from "../effects/skull.ts";
import { MotionLayer } from "../effects/motion.ts";
import { SmokeLayer } from "../effects/smoke.ts";
import { NuclearLayer, NUCLEAR_MS } from "../effects/nuclear.ts";
import { FireLayer } from "../effects/fire.ts";
import { DESTRUCTION_MS, EffectsLayer } from "../effects/layer.ts";

export interface PreviewHost {
  view: View;
  available(): boolean;
  use3D(): void;
}

/** 本机展示间只提供事件和时间。进入回放或房间后，样例立即让位给真实场景。 */
export function setupDestructionPreview(host: PreviewHost, root: HTMLElement) {
  const { view } = host;
  const layer = new EffectsLayer(view.scene);
  const skulls = new SkullLayer(view.canvas.parentElement!);
  const kind = root.querySelector<HTMLSelectElement>("[data-fx-kind]")!;
  let fire: FireLayer | undefined;
  let motion: MotionLayer | undefined;
  let smoke: SmokeLayer | undefined;
  let nuclear: NuclearLayer | undefined;
  const play = root.querySelector<HTMLButtonElement>("[data-fx-play]")!;
  const restart = root.querySelector<HTMLButtonElement>("[data-fx-restart]")!;
  const slider = root.querySelector<HTMLInputElement>("[data-fx-seek]")!;
  const time = root.querySelector<HTMLElement>("[data-fx-time]")!;
  const rate = root.querySelector<HTMLButtonElement>("[data-fx-rate]")!;
  const duration = () => kind.value === "nuclear" ? NUCLEAR_MS : DESTRUCTION_MS;
  let sample: { hf: NonNullable<View["hf"]>; x: number; z: number } | undefined;
  let playing = false, age = 0, speed = 1, last = 0;

  function sync() {
    slider.max = String(duration());
    slider.value = String(age);
    time.textContent = (age / 1000).toFixed(2) + " s";
    play.textContent = !sample || age === duration() ? "试放" : playing ? "暂停" : "继续";
    restart.disabled = !sample;
  }

  function stop() {
    sample = undefined;
    playing = false;
    age = 0;
    layer.clear();
    skulls.clear();
    fire?.dispose();
    fire = undefined;
    motion?.dispose();
    motion = undefined;
    smoke?.dispose();
    smoke = undefined;
    nuclear?.dispose();
    nuclear = undefined;
    sync();
    view.requestRender();
  }

  function seek(ms: number, run: boolean, frame = false) {
    if (!host.available() || !view.hf) return;
    if (!sample || frame) {
      host.use3D();
      const hf = view.hf;
      const [x, z] = hf.data.info.slug === "black-coast"
        ? kind.value === "wake" ? [5440, 1520] : [4600, 3010] : view.getCam().t;
      sample = { hf, x, z };
      // 微缩林缘近景，适当右移演示中心，避开左侧设计面板。
      const offset = view.canvas.clientWidth > 830 ? 34 : 0;
      view.flyTo(kind.value === "nuclear"
        ? { mode: "3d", t: [x - offset * 10, z - 300], o: [0, 930, 1740] }
        : { mode: "3d", t: [x - offset, z - 22], o: [0, 124, 177] }, true);
    }
    age = ms;
    playing = run;
    last = 0;
    sync();
    view.requestRender();
  }

  view.onBeforeRender(() => {
    const available = host.available();
    if (play.disabled !== !available) {
      play.disabled = slider.disabled = rate.disabled = !available;
      root.classList.toggle("unavailable", !available);
    }
    if (!sample) return;
    if (!available || view.hf !== sample.hf) return stop();
    if (playing) {
      const now = performance.now();
      if (last) age = Math.min(duration(), age + (now - last) * speed);
      last = now;
      if (age === duration()) playing = false;
      sync();
      if (playing) view.requestRender();
    }
    const { x, z, hf } = sample;
    const ground = hf.meshHeight(x, z) * view.exag;
    if (kind.value === "nuclear") {
      nuclear ??= new NuclearLayer(view.scene);
      nuclear.begin();
      nuclear.draw(x, ground, z, age, 208, view.mode);
      nuclear.end();
      return;
    }
    const colors = getFieldPalette().labels;
    if (kind.value === "skull") {
      skulls.draw(view, [
        { x: x - 20, y: z, t: 0, color: colors.player },
        { x, y: z, t: 0, color: colors.allies[0] },
        { x: x + 20, y: z, t: 0, color: colors.enemies[0] },
      ], age, k => iconTint(k.color));
      return;
    }
    if (kind.value === "burst") {
      skulls.draw(view, [{ x, y: z, t: 0 }], age, () => iconTint(colors.enemies[0]));
      layer.draw([{ kind: "destruction", seed: 208, x, z, ground, atMs: 0 }], age, view.mode);
      return;
    }
    if (kind.value === "smoke") {
      smoke ??= new SmokeLayer(view.scene);
      smoke.begin();
      smoke.puff(x, ground, z, 32, 29, 33, age, DESTRUCTION_MS - age, false, false, false);
      smoke.end();
      return;
    }
    if (["vehicle", "rotor", "wake"].includes(kind.value)) {
      motion ??= new MotionLayer(view.scene);
      motion.begin();
      if (kind.value === "rotor") {
        motion.rotor(hf, view.exag, age, 11, x, z, 8 + 18 * ((age - 2500) / 2500) ** 2);
      } else {
        const wake = kind.value === "wake";
        motion.vehicle(hf, view.exag, age, 11, t => {
          const px = x + (t - 1800) * (wake ? .012 : .021);
          const y = z + Math.sin(t * .001) * 7;
          return { x: px, y, elev: hf.ground(px, y) };
        });
      }
      motion.end();
      return;
    }
    fire ??= new FireLayer(view.scene);
    fire.begin();
    if (kind.value === "fire") {
      for (let i = 0; i < 3; i++) {
        const t = age - i * 1500;
        fire.gun("heavy", t, i, x - 46, ground + 6, z, x + 64, ground + 12, z - 40);
        for (let j = 0; j < 5; j++) {
          fire.gun("light", t - j * 135, j, x - 45, ground + 5, z + 18, x + 60, ground + 6, z - j * 2);
          fire.gun("cannon", t - j * 230, j, x + 55, ground + 5, z - 54, x - 50, ground + 5, z - 26);
        }
      }
    } else if (kind.value === "missile") {
      const d = age % 2500 * .07 - 85;
      fire.missile(x + d, ground + 22, z - 38, x + d - 49, ground + 18, z - 27);
    } else if (kind.value === "flare") {
      for (let i = 0; i < 7; i++)
        fire.flare(age - i * 490, i, x - 30 + 9 * i, ground + 48, z - 40, .1, ground);
    } else fire.collapse(age, 42, x, ground, z);
    fire.end();
  });

  kind.onchange = () => { stop(); seek(0, true, true); };
  play.onclick = () => seek(age === duration() ? 0 : age, !playing, age === duration());
  restart.onclick = () => seek(0, true, true);
  rate.onclick = () => {
    speed = speed === 1 ? .5 : 1;
    rate.textContent = speed + "×";
  };
  slider.oninput = () => seek(slider.valueAsNumber, false);
  slider.onkeydown = e => e.stopPropagation();
  sync();
  view.requestRender();
  return {
    stop,
    example(id: string) {
      if (!Array.from(kind.options).some(option => option.value === id)) return;
      kind.value = id;
      seek(id === "nuclear" ? 2820 : id === "burst" ? 240 : id === "fire" ? 55 : ["vehicle", "wake", "rotor", "smoke"].includes(id) ? 2310 : 920, false);
    },
    preview(paused = false) {
      if (!sample || age === duration()) seek(paused ? 240 : 0, !paused);
    },
  };
}
