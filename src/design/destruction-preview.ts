import type { View } from "../view.ts";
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
  const play = root.querySelector<HTMLButtonElement>("[data-fx-play]")!;
  const restart = root.querySelector<HTMLButtonElement>("[data-fx-restart]")!;
  const slider = root.querySelector<HTMLInputElement>("[data-fx-seek]")!;
  const time = root.querySelector<HTMLElement>("[data-fx-time]")!;
  const rate = root.querySelector<HTMLButtonElement>("[data-fx-rate]")!;
  slider.max = String(DESTRUCTION_MS);
  let sample: { hf: NonNullable<View["hf"]>; x: number; z: number } | undefined;
  let playing = false, age = 0, speed = 1, last = 0;

  function sync() {
    slider.value = String(age);
    time.textContent = (age / 1000).toFixed(2) + " s";
    play.textContent = !sample || age === DESTRUCTION_MS ? "试放" : playing ? "暂停" : "继续";
    restart.disabled = !sample;
  }

  function stop() {
    sample = undefined;
    playing = false;
    age = 0;
    layer.clear();
    sync();
    view.requestRender();
  }

  function seek(ms: number, run: boolean, frame = false) {
    if (!host.available() || !view.hf) return;
    if (!sample || frame) {
      host.use3D();
      const hf = view.hf;
      const [x, z] = hf.data.info.slug === "black-coast" ? [4600, 3010] : view.getCam().t;
      sample = { hf, x, z };
      // 微缩林缘近景，适当右移演示中心，避开左侧设计面板。
      const offset = view.canvas.clientWidth > 830 ? 34 : 0;
      view.flyTo({ mode: "3d", t: [x - offset, z - 22], o: [0, 124, 177] }, true);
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
      if (last) age = Math.min(DESTRUCTION_MS, age + (now - last) * speed);
      last = now;
      if (age === DESTRUCTION_MS) playing = false;
      sync();
      if (playing) view.requestRender();
    }
    const { x, z, hf } = sample;
    layer.draw([{ kind: "destruction", seed: 208, x, z, ground: hf.meshHeight(x, z) * view.exag, atMs: 0 }], age, view.mode);
  });

  play.onclick = () => seek(age === DESTRUCTION_MS ? 0 : age, !playing, age === DESTRUCTION_MS);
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
    preview(paused = false) {
      if (!sample || age === DESTRUCTION_MS) seek(paused ? 240 : 0, !paused);
    },
  };
}
