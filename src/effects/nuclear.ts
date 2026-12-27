import * as THREE from "three";
import { getAppearance } from "../appearance.ts";
import { EffectBatches } from "./batches.ts";
import { facets } from "./burst.ts";

export const NUCLEAR_MS = 12000;
const limit = 4;
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => 1 - (1 - clamp(v)) ** 3;
const turn = Math.PI * 2;

function puff() {
  const g = new THREE.IcosahedronGeometry(1, 1);
  g.computeVertexNormals();
  return facets(g);
}

/** 径向透明渐变，只照亮爆心附近。外缘用宽羽化，避开击毁标记的细线语汇。 */
function halo(inner: number) {
  const g = new THREE.RingGeometry(inner, 1, 80, 8).rotateX(-Math.PI / 2);
  const position = g.getAttribute("position");
  const col = new THREE.BufferAttribute(new Float32Array(position.count * 4), 4);
  for (let i = 0; i < position.count; i++) {
    const r = Math.hypot(position.getX(i), position.getZ(i));
    const d = clamp((r - inner) / (1 - inner));
    col.setXYZW(i, 1, 1, 1, inner ? Math.sin(Math.PI * d) ** 2 : (1 - d) ** 2);
  }
  return g.setAttribute("color", col);
}

/** 低模云冠、上升柱、贴地尘浪和短闪。只采样回放时钟，不累计模拟步长。 */
export class NuclearLayer {
  private pool = new EffectBatches();
  private cloud = this.pool.fading(puff(), 80 * limit, 12, true);
  private dust = this.pool.fading(facets(new THREE.DodecahedronGeometry(1)), 60 * limit, 11);
  private light = this.pool.fading(halo(0), limit, 10);
  private wave = this.pool.fading(halo(.82), limit, 10);
  private glow = this.pool.fading(facets(new THREE.IcosahedronGeometry(1, 2)), 2 * limit, 13);
  private count = 0;
  private tint = new THREE.Color();
  private endColor = new THREE.Color();

  constructor(parent: THREE.Object3D) {
    this.pool.group.name = "replay-nuclear";
    parent.add(this.pool.group);
  }

  begin() { this.count = 0; this.pool.reset(); }
  end() { this.pool.flush(); }
  dispose() { this.pool.dispose(); }

  draw(x: number, ground: number, z: number, ageMs: number, seed: number, mode: "2d" | "3d") {
    if (!(ageMs >= 0 && ageMs < NUCLEAR_MS) || this.count >= limit) return;
    this.count++;
    const t = ageMs / 1000, s = getAppearance().effects.scale;
    const phase = ((seed >>> 0) % 997) * turn / 997;
    const pose = this.pool.pose, up = mode === "3d" ? s : .025;
    const place = (r: number, angle: number, height: number, w: number, h: number, roll = 0) => {
      pose.position.set(x + r * Math.cos(angle) * s, ground + 2 + height * up, z + r * Math.sin(angle) * s);
      pose.scale.set(w * s, h * up, w * s);
      pose.rotation.set(0, angle, roll);
    };
    const mix = (a: number, b: number, k: number) =>
      this.tint.setHex(a).lerp(this.endColor.setHex(b), clamp(k)).getHex();
    const front = 40 + 500 * ease(t / 2.45);
    place(0, 0, 2, 260 + 480 * ease(t / .85), 1);
    this.light(mix(0xfff9d3, 0xff901a, t), .96 * (1 - clamp(t / 3.8)) ** 2);
    place(0, 0, 5, front, 1);
    this.wave(0xffefbf, .9 * (1 - clamp(t / 1.85)));

    // 冲击前沿掀起一圈离散尘团。相位与起伏固定在每个事件上。
    if (t < 5) for (let i = 0; i < 60; i++) {
      const a = phase + i * turn / 60, v = Math.sin(i * 5.7 + phase);
      const size = (32 + 13 * v) * ease(t / 1.8);
      place(front * .85 + 14 * v, a, 3 + t * (7 + 4 * v), size * 1.28, size * .58, a);
      this.dust(0xf3d9ac, .58 * clamp(t * 3) * (1 - clamp(t / 5)) ** 1.25);
    }

    const rise = ease(t / 7.8), expansion = ease(t / 2.2);
    const top = 23 + 285 * rise + 7 * t;
    const crown = (18 + 144 * expansion + 4 * t) * (mode === "3d" ? 1 : .72);
    const fade = 1 - clamp((t - 7) / 5);
    const heat = clamp((t - .8) / 4.9);
    const soot = mix(0xff8114, 0x514c4c, ease(heat));
    const ash = mix(0xfffcd3, 0xd1c4b1, ease(heat));
    // 由下向上收束再向外翻卷。中心仍透出余火，背光面先冷却。
    for (let i = 0; i < 10; i++) {
      const f = i / 10, a = phase + i * 2.4 + t * .3;
      const size = crown * (.17 + 1.2 * (f - .5) ** 2);
      place(crown * .042, a, f * top, size, size * 1.4, a);
      this.cloud(mix(0xffb52b, soot, heat + .22 * f), fade * clamp(t * 2));
    }
    for (let i = 0; i < 12; i++) {
      const a = i * turn / 12 + phase;
      const v = Math.sin(17 * a);
      place(crown * (.5 + .13 * v), a, top * (.065 + .04 * v), crown * (.26 + .1 * v), crown * .16, a);
      this.cloud(mix(0xeb9134, 0x927c65, ease(t / 3)), fade * clamp(t * 2) * (1 - clamp((t - 3) / 6)));
      place(crown * (.66 + .11 * v), a + .2, top * .044, crown * (.2 + .08 * v), crown * .09, a);
      this.cloud(0xb29b7b, .7 * clamp(t * 2) * (1 - clamp(t / 6)));
    }
    place(0, 0, top, crown * .84, crown * .46, .06);
    this.cloud(ash, fade);
    for (let i = 0; i < 15; i++) {
      const a = phase + i * turn / 15;
      const v = Math.sin(4 * a + phase) * .55 + Math.cos(7 * a) * .45;
      const curl = .36 * t + 2 * a;
      const w = crown * (.31 + .084 * v);
      place(crown * (.7 + .075 * Math.cos(curl)), a, top + w * (.44 * v - .34), w, w * .87, curl);
      this.cloud(mix(soot, ash, .11 + .1 * v), fade);
      place(crown * .5, a + .2, top + w * (.5 + .28 * v), w * 1.19, w, curl * .6);
      this.cloud(mix(soot, ash, .75 + .23 * v), fade);
      place(crown * (.59 - .091 * v), a + .07, top - crown * (.31 + .055 * v), w * .64, w * .57, curl);
      this.cloud(mix(0xff7412, soot, heat + .23 * v), fade);
    }
    // 短闪只占局部画面，随后透出橙色云底。
    place(0, 0, top * .85, crown * 1.18, crown * .82);
    this.glow(0xfff4bc, .95 * (1 - clamp(t / 1.55)));
    place(0, 0, .74 * top, crown * .96, crown * .48);
    this.glow(0xff9a16, .64 * (1 - clamp(t / 4.2)));
  }
}
