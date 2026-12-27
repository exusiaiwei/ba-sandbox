import type { View } from "../view.ts";
import { getAppearance } from "../appearance.ts";
import "./skull.css";

interface Loss {
  t: number; x: number; y: number;
  airborneLoss?: { x: number; y: number; elev: number };
}

const LIFE_MS = 2700;
// 与剪影保持同样的细黑边和深色内衬，玩家色勾出轮廓。小尺寸只保留眼窝、鼻孔和齿缝。
const outline = "M24 3 34 5 41 11 43 18 41 26 42 32 39 35 33 37 31 45 28 46H20L17 45 15 37 9 35 6 32 7 26 5 18 7 11 14 5Z";
const skull = `<svg width="100%" height="100%" viewBox="0 0 48 50" aria-hidden="true">
  <path fill="color-mix(in srgb, currentColor 38%, #0a0e0b)" stroke="#060807" stroke-width="5.6" stroke-linejoin="round"
    d="${outline}"/>
  <path fill="none" stroke="color-mix(in srgb, currentColor 88%, #fdf7e7)" stroke-width="3" stroke-linejoin="round"
    d="${outline}"/>
  <path fill="color-mix(in srgb, currentColor 92%, #fdf7e7)"
    d="M7 21 14 19 24 22 34 19 41 21 39 32 31 36 30 45H18L17 36 9 32Z"/>
  <path fill="#080c0a"
    d="M10 24 13 22 21 24.5 20.5 29 16 32 11 31 9.5 28ZM38 24 35 22 27 24.5 27.5 29 32 32 37 31 38.5 28Z
       M24 30 20 37 23 37 24 36 25 37 28 37ZM18.5 47 20 39 21.5 47ZM26.5 47 28 39 29.5 47Z"/>
</svg>`;

/** 战损是公开事件。和兵牌分池，既不借用单位的可见性，也不参加排版或拾取。 */
export class SkullLayer {
  private pool: HTMLSpanElement[] = [];
  private root: HTMLElement;

  constructor(root: HTMLElement) { this.root = root; }

  draw<T extends Loss>(view: View, losses: readonly T[], time: number, colorOf: (loss: T) => string) {
    if (!losses.length && !this.pool.length) return;
    let count = 0;
    const { clientWidth, clientHeight } = view.canvas;
    const size = Math.max(18, 25 - view.metersPerPixel() * 1.8) * getAppearance().effects.scale;
    for (const k of losses) {
      const age = time - k.t;
      const { x, y } = k.airborneLoss ?? k;
      if (age < 0 || age >= LIFE_MS || !view.hf?.inside(x, y)) continue;
      const altitude = k.airborneLoss ? Math.max(0, k.airborneLoss.elev - view.hf.ground(x, y)) : 0;
      const p = view.project(x, y, altitude / view.exag);
      if (!p.visible || p.x < -size || p.x > clientWidth + size ||
          p.y < -size || p.y > clientHeight + size * 3 + 24) continue;
      let el = this.pool[count++];
      if (!el) {
        el = document.createElement("span");
        el.className = "kill-skull";
        el.innerHTML = skull;
        this.root.appendChild(el);
        this.pool.push(el);
      }
      // 与兵牌错开，等大上浮。暂停、回拖只依赖录像时钟。
      const rise = 1 - (1 - Math.min(1, age / 620)) ** 3;
      const lift = 22 + size * (.55 + .99 * rise + .62 * age / LIFE_MS);
      el.hidden = false;
      el.style.color = colorOf(k);
      el.style.opacity = String(Math.min(1, (age + 40) / 140, (LIFE_MS - age) / 650));
      el.style.transform = `translate(${p.x}px,${p.y - lift}px) scale(${size / 48})`;
    }
    for (let i = count; i < this.pool.length; i++) this.pool[i].hidden = true;
  }

  clear() {
    for (const el of this.pool) el.remove();
    this.pool.length = 0;
  }
}
