import { DT } from "./engine/engagement.ts";

export const speeds = [.5, 1, 2, 4] as const;
export type Rate = (typeof speeds)[number];

export function stamp(seconds: number) {
  // Floating point times just below a whole second still represent exact ticks.
  const centis = Math.round(Math.round(seconds / DT) * DT * 100);
  const two = (n: number) => String(n).padStart(2, "0");
  const whole = Math.floor(centis / 100);
  return {
    main: (whole >= 3600 ? two(Math.floor(whole / 3600)) + ":" : "") +
      two(Math.floor(whole / 60) % 60) + ":" + two(whole % 60),
    sub: "." + two(centis % 100),
  };
}

// Charge each elapsed interval at the speed in effect before the next input.
// Keep fractional ticks in Session, including across pauses and checkpoints.
export class Playback {
  speed: Rate = 1;
  private since?: number;
  start(now: number) { this.since = now; }
  elapsed(now: number) {
    if (this.since === undefined || now <= this.since) return 0;
    const delta = (now - this.since) * this.speed / 1000;
    this.since = now;
    return delta;
  }
  stop(now: number) {
    const delta = this.elapsed(now);
    this.since = undefined;
    return delta;
  }
}
