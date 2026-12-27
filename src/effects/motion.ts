import * as THREE from "three";
import { getAppearance } from "../appearance.ts";
import { FOREST, WATER, type HeightField } from "../heightfield.ts";
import { EffectBatches } from "./batches.ts";
import { facets } from "./burst.ts";

type Position = { x: number; y: number; elev: number; inTransport?: boolean };
const tau = Math.PI * 2;
const step = 190;
const limit = (v: number) => Math.max(0, Math.min(1, v));

/** 沿过去的位移采样，尾迹留在转弯前的路面。图层不保存上一帧的轨迹。 */
export class MotionLayer {
  private pool = new EffectBatches();
  private pose = this.pool.pose;
  private dust = this.pool.fading(facets(new THREE.DodecahedronGeometry(1)), 2048, 6);
  private foam = this.pool.fading(facets(new THREE.IcosahedronGeometry(1)), 1024, 6);
  private scale = 1;

  constructor(parent: THREE.Object3D) {
    this.pool.group.name = "replay-motion";
    parent.add(this.pool.group);
  }

  begin() {
    this.pool.reset();
    this.scale = getAppearance().effects.scale;
  }

  end() { this.pool.flush(); }
  dispose() { this.pool.dispose(); }

  vehicle(hf: HeightField, exag: number, time: number, seed: number, at: (t: number) => Position | null) {
    // 固定各车的发射相位，暂停、跳转和倍速播放时，每团尘土都从同一点升起。
    const phase = seed * 67 % step;
    const tick = Math.floor((time - phase) / step);
    let p = at(tick * step + phase);
    for (let i = 0; i < 13; i++) {
      if (!p || p.inTransport || !hf.inside(p.x, p.y)) break;
      const t = (tick - i) * step + phase;
      const q = at(t - step);
      if (!q || q.inTransport || !hf.inside(q.x, q.y)) break;
      const x = p.x, z = p.y;
      const dx = x - q.x, dz = z - q.y, d = Math.hypot(dx, dz);
      const alt = p.elev - hf.ground(x, z);
      p = q;
      if (d > 12 || alt > 4) break; // 跳点、空运或高架路
      if (d < .32) continue;
      const a = (time - t) / step, w = Math.sin((tick - i) * 2.37 + seed);
      const ux = dx / d, uz = dz / d;
      const yaw = Math.atan2(ux, uz);
      if (hf.cover(x, z) === WATER) {
        const u = a / 13;
        const alpha = limit(a * 2) * (1 - u * u) * limit(d * 1.25);
        const width = 1.8 + a * (.42 + d * .12);
        // 两侧破浪贴合岸线，中心保留细碎的螺旋桨白沫。
        for (const side of [-1, 0, 1]) {
          const shift = side * width + .32 * w;
          const px = x + uz * shift, pz = z - ux * shift;
          if (!hf.inside(px, pz) || hf.cover(px, pz) !== WATER) continue;
          this.pose.position.set(px, hf.meshHeight(px, pz) * exag + .42, pz);
          this.pose.rotation.set(0, yaw - side * Math.atan2(.42 + d * .12, d), 0);
          this.pose.scale.set((side ? .9 - u * .36 : 1.22) * this.scale, .35 * this.scale, d * .91 + .58);
          this.foam(side ? 0xf0fffb : 0xbfe9e8, alpha * (side ? .88 : .43 * (1 - u)));
        }
      } else if (a < 8 && d > .7 && hf.cover(x, z) !== FOREST) {
        const u = a / 8;
        const speed = limit((d - .7) / 2.35);
        const offset = w * (1.3 + u * 2.2);
        const px = x + uz * offset, pz = z - ux * offset;
        if (!hf.inside(px, pz) || hf.cover(px, pz) === WATER) continue;
        const size = (.9 + speed * 1.4) * (.7 + 1.8 * u) * this.scale;
        this.pose.position.set(px, hf.meshHeight(px, pz) * exag + .65 + u * 3.4, pz);
        this.pose.rotation.set(.16 * w, yaw + w + u, -.15);
        this.pose.scale.set(size, size * .72, size * 1.22);
        this.dust(w > 0 ? 0xdfc79e : 0xcfb791, .55 * speed * limit(a * 2) * (1 - u ** 1.4));
      }
    }
  }

  rotor(hf: HeightField, exag: number, time: number, seed: number, x: number, z: number, altitude: number) {
    const strength = limit((28 - altitude) / 21) * limit(altitude / 2);
    if (!strength || hf.cover(x, z) === FOREST) return;
    for (let i = 0; i < 22; i++) {
      const cycle = time / 1540 + (i * .618 + seed * .355) % 1;
      const u = cycle % 1;
      const angle = tau * i / 22 + .18 * Math.sin(seed + i + Math.floor(cycle)) + .19 * u;
      const d = (6 + 19 * u ** .75) * this.scale;
      const px = x + Math.sin(angle) * d, pz = z + Math.cos(angle) * d;
      if (!hf.inside(px, pz) || hf.cover(px, pz) === FOREST) continue;
      const water = hf.cover(px, pz) === WATER;
      const size = (1.25 + 2.1 * u) * this.scale;
      this.pose.position.set(px, hf.meshHeight(px, pz) * exag + (water ? .5 : .7 + u * 1.5), pz);
      this.pose.rotation.set(0, angle, 0);
      this.pose.scale.set(size * 1.72, water ? .26 : size * .6, size * (water ? .25 : .88));
      const alpha = strength * Math.sin(Math.PI * u);
      if (water) this.foam(0xe4faf5, .76 * alpha);
      else this.dust(i % 2 ? 0xdfcaa5 : 0xcfba97, .52 * alpha);
    }
  }
}
