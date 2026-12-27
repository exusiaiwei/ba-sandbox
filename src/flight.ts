import { cruiseTime, type CruiseAmmo, type CruiseShot } from "./cruise.ts";

// 《断箭》游戏内的曲线表。d、dh 和武器库射程均为地图内部单位。
export type FlightAmmo = {
  id: number;
  name: string;
  min: number;
  max: number;
  velocity: number;
} & (CruiseAmmo | {
  kind: 20 | 30 | 40 | 300;
  top?: number;
  accel?: number;
});

// BattleSystemSettings / 27811、27815、27816。2001 个采样点，首段斜率决定水平速度。
export type IndirectAmmo = Exclude<FlightAmmo, CruiseAmmo>;
const last = 2000;
const low = Float64Array.from({ length: last + 1 }, (_, i) => Math.sin(Math.PI * i / last));
function high(peak: number, power: number) {
  return Float64Array.from({ length: last + 1 }, (_, i) => {
    if (i === last) return 0;
    if (i > peak) return Math.cos(Math.PI / 2 * (i - peak) / (last - peak)) ** .8;
    const gain = i === 1 ? .9 : i === 2 ? .95 : i === 3 ? .98 : 1;
    return Math.sin(Math.PI / 2 * i / peak) ** power * gain;
  });
}
const artillery = high(1300, .9), mortar = high(1000, .85);

/** 原版无散布的标称弹道。测距与复盘使用同一份曲线，输入为地图平距和两端高差。 */
export function indirectProfile(ammo: IndirectAmmo, d: number, dh: number) {
  const x = Math.max(0, Math.min(1, (d - ammo.min) / (ammo.max - ammo.min)));
  const r = Math.floor(x * 100) / 101;
  const mix = .7125 * r + .125 * r ** 3 + .1625 * r ** 10.5;
  const steep = ammo.kind === 30;
  const a = (1 - mix) * (steep ? .4 * ammo.max : .1 * d);
  const b = mix * (steep ? .35 * ammo.max : .25 * d);
  const upper = steep ? mortar : artillery;
  const step = d / (last + 1), rise = dh * (steep ? 1 : .97) / (last + 1);
  const sample = (i: number) => a * low[i] + b * upper[i] + rise * i;
  const slope = sample(1) / step;
  // 27821 在最后一个采样点后延续末段切线，至目标高程即止。
  let i = last - 1;
  // 上坡可能在倒数几段提前穿过目标高程。
  while (i > 0 && sample(i) < dh) i--;
  const h = sample(i);
  const distance = (i + (dh - h) / (sample(i + 1) - h)) * step;
  function height(distance: number) {
    const u = distance / step, i = Math.min(last - 1, Math.floor(u));
    const h = sample(i);
    return h + (u - i) * (sample(i + 1) - h);
  }
  return { slope, height, distance };
}

export function launchSlope(ammo: IndirectAmmo, d: number, dh: number) {
  if (ammo.kind === 300) return 2500 * (last + 1) * low[1] / d;
  return indirectProfile(ammo, d, dh).slope;
}

export type FlightResult =
  | { status: "short" | "long" | "unknown" }
  | { status: "estimate"; seconds: number; min?: number; max?: number };

export function flightTime(ammo: FlightAmmo, d: number, dh: number, shot?: CruiseShot): FlightResult {
  if (!Number.isFinite(d) || !Number.isFinite(dh) || !(ammo.max > ammo.min)) return { status: "unknown" };
  if (d < ammo.min || d <= 0) return { status: "short" };
  if (d > ammo.max) return { status: "long" };
  if (ammo.kind === 200) {
    const time = shot && cruiseTime(ammo, d, shot);
    return time ? { status: "estimate", ...time } : { status: "unknown" };
  }
  const length = d * Math.hypot(1, launchSlope(ammo, d, dh));
  const { velocity: v, top, accel } = ammo;
  let seconds = length / v;
  if (ammo.kind === 40 || ammo.kind === 300) {
    if (!top || top < v || !accel || accel < 0) return { status: "unknown" };
    const ramp = (top - v) / accel;
    const rampLength = (v + top) * ramp / 2;
    seconds = length <= rampLength
      ? 2 * length / (v + Math.sqrt(v * v + 2 * accel * length))
      : ramp + (length - rampLength) / top;
  }
  return seconds > 0 && Number.isFinite(seconds) ? { status: "estimate", seconds } : { status: "unknown" };
}
