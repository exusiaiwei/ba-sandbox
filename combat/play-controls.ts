import { stamp } from "./time.ts";

export const glyph = (d: string) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${d}"/></svg>`;
const play = glyph("M6 4L19 12 6 20Z");
const pause = glyph("M6 5H9V19H6ZM15 5H18V19H15Z");
export const retreat = glyph("M10 4H4V20H10M8 12H21M16 7L21 12 16 17");

export const clockControls = `<button class="rp-play" data-key="Space" title="开始推演（空格）">${play}</button>
    <time class="rp-time"><b>00:00</b><small>.00</small></time>`;

/** 单机和房间时钟使用相同精度。只有托管席可以改变联机对战时间。 */
export function bindClock(bar: HTMLElement) {
  const whole = bar.querySelector("time b")!, sub = bar.querySelector("time small")!;
  const toggle = bar.querySelector<HTMLButtonElement>('[data-key="Space"]')!;
  return (time: number, running: boolean) => {
    const { main, sub: fraction } = stamp(time);
    if (whole.textContent !== main) whole.textContent = main;
    if (!running && sub.textContent !== fraction) sub.textContent = fraction;
    bar.classList.toggle("running", running);
    const label = running ? "暂停" : time ? "继续" : "开始";
    if (toggle.getAttribute("aria-label") !== label) {
      toggle.title = label + "推演（空格）";
      toggle.setAttribute("aria-label", label);
      toggle.innerHTML = running ? pause : play;
    }
  };
}
