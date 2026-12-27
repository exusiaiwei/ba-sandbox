import type { View } from "../view.ts";
import { getAppearance } from "../appearance.ts";
import "./skull.css";

interface Loss {
  t: number; x: number; y: number;
  airborneLoss?: { x: number; y: number; elev: number };
}

const LIFE_MS = 2700;
// 棋身、眼窝反光和底座珐琅共用玩家色，黄铜边与凹槽保留明暗对比。
const skull = `<svg viewBox="0 0 64 68" width="100%" height="100%" aria-hidden="true">
  <path fill="#705038" stroke="#262321" stroke-width="3" d="M11 53Q11 46 32 46T53 53V57Q53 64 32 64T11 57Z"/>
  <path fill="currentColor" d="M12 53H52V56Q52 62 32 62T12 56Z"/>
  <ellipse cx="32" cy="53" rx="20" ry="6.8" fill="#d2a864"/>
  <ellipse cx="32" cy="53" rx="17.5" ry="5" fill="#614535"/>
  <path fill="#fff1ba" d="M13 54Q19 58 34 58L24 59Q16 58 13 54"/>
  <path fill="color-mix(in srgb, currentColor 58%, #181922)" stroke="color-mix(in srgb, currentColor 16%, #151720)" stroke-width="3.3" stroke-linejoin="round"
    d="M18 45Q6 42 6 29C6 13 16 4 32 4S58 14 58 29Q58 42 46 45L45 51Q43 56 32 56T19 51Z"/>
  <path fill="color-mix(in srgb, currentColor 88%, #fffbef)" d="M19 44L10 38Q7 34 7 28Q8 5 31 5Q49 5 54 21L52 36L43 44L42 51Q32 56 20 51Z"/>
  <path fill="color-mix(in srgb, currentColor 69%, #fff5dc)" d="M8 28Q10 7 30 6L42 9L50 21L42 33L29 37L15 34Z"/>
  <path fill="color-mix(in srgb, currentColor 37%, #fffcef)" d="M11 21Q16 6 34 7L42 10L24 13Z"/>
  <path fill="currentColor" d="M42 9Q56 16 56 29L53 36L49 21Z"/>
  <path fill="color-mix(in srgb, currentColor 61%, #161622)" d="M45 42L51 37L55 33Q52 42 45 43L43 51L39 53Z"/>
  <path fill="color-mix(in srgb, currentColor 71%, #fff6dd)" d="M20 43L42 44L41 49Q32 53 21 49Z"/>
  <path stroke="color-mix(in srgb, currentColor 37%, #13121b)" stroke-width="2.6" stroke-linecap="round" d="M27 48V54M36 48V54"/>
  <g fill="#151619" stroke="color-mix(in srgb, currentColor 50%, #fff7dd)" stroke-width="1.8">
    <path d="M12 30Q13 21 22 22Q30 23 28 31Q27 39 19 39Q11 39 12 30"/>
    <path d="M34 30Q33 22 41 22Q50 21 51 31Q52 39 44 39Q36 39 34 30"/>
  </g>
  <path fill="color-mix(in srgb, currentColor 20%, #3f3841)" d="M14 32Q18 36 26 31Q24 38 18 37Q14 36 14 32M37 31Q43 36 49 32Q48 38 43 37Q39 37 37 31"/>
  <path fill="#202123" d="M28 42Q31 33 34 42Q35 44 31 43Q27 44 28 42"/>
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
    const size = Math.max(19, 34 - view.metersPerPixel() * 3) * getAppearance().effects.scale;
    for (const k of losses) {
      const age = time - k.t;
      const { x, y } = k.airborneLoss ?? k;
      if (age < 0 || age >= LIFE_MS || !view.hf?.inside(x, y)) continue;
      const altitude = k.airborneLoss ? Math.max(0, k.airborneLoss.elev - view.hf.ground(x, y)) : 0;
      const p = view.project(x, y, altitude / view.exag);
      if (!p.visible || p.x < -size || p.x > clientWidth + size ||
          p.y < -size || p.y > clientHeight + size * 4) continue;
      let el = this.pool[count++];
      if (!el) {
        el = document.createElement("span");
        el.className = "kill-skull";
        el.innerHTML = skull;
        this.root.appendChild(el);
        this.pool.push(el);
      }
      // 只依赖录像时钟。暂停换镜头与回拖到同一帧都得到相同姿态。
      const rise = 1 - (1 - Math.min(1, age / 350)) ** 3;
      const bounce = Math.sin(Math.min(1, age / 430) * Math.PI);
      const lift = size * (.35 + 1.65 * rise + .65 * age / LIFE_MS) + 8 * rise;
      const scale = size / 64 * (.35 + .65 * rise + .23 * bounce);
      el.hidden = false;
      el.style.color = colorOf(k);
      el.style.opacity = String(Math.min(1, (LIFE_MS - age) / 650));
      el.style.transform = `translate(${p.x}px,${p.y - lift}px) rotate(${-9 * bounce}deg) scale(${scale})`;
    }
    for (let i = count; i < this.pool.length; i++) this.pool[i].hidden = true;
  }

  clear() {
    for (const el of this.pool) el.remove();
    this.pool.length = 0;
  }
}
