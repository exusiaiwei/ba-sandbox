import type { ReplayShot } from "./replay.ts";

/** 输入沿用录像的发射顺序。只保存索引，不依赖上一帧，暂停、倒放与跳转共用。 */
export function indexRounds<T extends { shot: ReplayShot }>(rounds: T[], lifetime: (round: T) => number) {
  const shots = new Set<ReplayShot>();
  let windowMs = 0;
  for (const round of rounds) {
    shots.add(round.shot);
    windowMs = Math.max(windowMs, lifetime(round) * 1000);
  }
  return {
    shots,
    // 发射时序与落地时序不同。二分选出可能仍在飞行或消散的各轮齐射。
    at(tMs: number, draw: (round: T, age: number) => void) {
      let lo = 0, hi = rounds.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rounds[mid].shot.t < tMs - windowMs) lo = mid + 1;
        else hi = mid;
      }
      for (; lo < rounds.length && rounds[lo].shot.t <= tMs; lo++) {
        const round = rounds[lo], age = (tMs - round.shot.t) / 1000;
        if (age < lifetime(round)) draw(round, age);
      }
    },
  };
}
