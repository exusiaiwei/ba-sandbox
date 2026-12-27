import * as THREE from "three";
import type { EffectBatches } from "./batches.ts";
import type { DestructionPainter } from "./layer.ts";

const tau = Math.PI * 2;
const unit = (v: number) => Math.min(1, Math.max(0, v));
const ease = (v: number) => 1 - (1 - unit(v)) ** 3;
function variation(seed: number, i: number) {
  let n = Math.imul(seed ^ (i + 1), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** 固定明暗的棱面让火球与烟尘保持低模质感，无需给每次击毁添加光源。 */
export function facets(g: THREE.BufferGeometry) {
  const pos = g.getAttribute("position"), normal = g.getAttribute("normal");
  const values = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const light = .81 + .28 * normal.getY(i) - .14 * normal.getX(i) + .11 * pos.getY(i);
    values[i * 3] = light;
    values[i * 3 + 1] = light * .97;
    values[i * 3 + 2] = light * .95;
  }
  g.setAttribute("color", new THREE.BufferAttribute(values, 3));
  return g;
}

/** 三个实例批次。距离和时间均以单个事件为基准，碎块按抛物线落下并小幅反弹。 */
export function burst(pool: EffectBatches, capacity: number): DestructionPainter {
  const solid = () => new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  // 每个事件最多 10 团扬尘、8 团烟、7 瓣火球、1 个焰心。
  const puff = pool.batch(facets(new THREE.DodecahedronGeometry(1)), solid(), capacity * 26, 8);
  const flake = pool.batch(facets(new THREE.OctahedronGeometry(1)), solid(), capacity * 24, 9);
  // 同一片带顶点渐隐的圆盘，从地面火光过渡到烟柱的投影。
  const disk = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
  const rgba = new Float32Array(disk.getAttribute("position").count * 4).fill(1);
  for (let i = 7; i < rgba.length; i += 4) rgba[i] = 0;
  disk.setAttribute("color", new THREE.BufferAttribute(rgba, 4));
  const contact = pool.batch(disk, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: .8, depthWrite: false,
  }), capacity, 7);
  const glow = new THREE.Color(0xff9f14), shadow = new THREE.Color(0x201c15);
  const pose = pool.pose, tint = new THREE.Color();
  const ember = new THREE.Color(0xe3380b), gold = new THREE.Color(0xffdb4d);
  const soot = new THREE.Color(0x413837), ash = new THREE.Color(0x878477);
  const dirt = new THREE.Color(0x69402c);
  const white = new THREE.Color(0xfff5aa), amber = new THREE.Color(0xffad27);

  return ({ x, z, ground, seed }, ageMs, is3d, { scale, fragments }) => {
    const t = ageMs / 1000;
    if (t >= 5) return;
    const turn = variation(seed, 0) * tau;
    const base = ground + (is3d ? .45 : 1.8);
    const up = is3d ? scale : .09;
    const radius = 16 + 25 * ease(t / .2) - 13 * ease((t - .22) / .95);
    const span = radius * (1 - unit((t - 1) / 4)) * scale;
    pose.position.set(x, base, z);
    pose.rotation.set(0, 0, 0);
    pose.scale.set(span, 1, span);
    contact(tint.lerpColors(glow, shadow, ease((t - .29) / .83)));

    // 一圈散开的土尘。每朵在不同时间缩回地面。
    if (t < 1.5) for (let i = 0; i < 10; i++) {
      const u = t / (.75 + variation(seed, 10 + i) * .75);
      if (u >= 1) continue;
      const a = turn + (i + variation(seed, 140 + i) * .96) * tau / 10;
      const d = (5 + (12 + 19 * variation(seed, 150 + i)) * ease(u)) * scale;
      const r = (3 + 6 * variation(seed, 25 + i)) * ease(u * 4) * (1 - u ** 2);
      pose.position.set(x + Math.cos(a) * d, base + r * .12 * up, z + Math.sin(a) * d);
      pose.rotation.set(0, -a, .12);
      pose.scale.set(r * scale, r * .55 * up, r * 1.65 * scale);
      puff(i % 2 ? 0xa78461 : 0xe9bb77);
    }

    // 烟团分批升起。俯视时让烟柱向侧面偏移，留出中心的火光。
    for (let i = 0; i < 8; i++) {
      const u = (t - i * .15) / (3.95 - i * .02);
      if (u <= 0 || u >= 1) continue;
      const a = turn + i * 2.4;
      const drift = u * u * (10 + 28 * variation(seed, 250 + i));
      const climb = 3 + (34 + 26 * variation(seed, 260 + i)) * (1 - (1 - u) ** 2);
      const r = (7 + 6 * variation(seed, 40 + i)) * ease(u * 9) * (1 - unit((u - .44) / .56) ** 1.4);
      pose.position.set(x + (Math.cos(a) * 9 + drift) * scale, base + climb * up,
        z + (Math.sin(a) * 9 - u * (is3d ? 4 : 15)) * scale);
      pose.rotation.set(u * 1.2, a + u, -.22);
      pose.scale.set(r * scale, r * 1.08 * up, r * scale);
      puff(tint.lerpColors(soot, ash, unit(u + variation(seed, 50 + i) * .19)));
    }

    if (t < 1.28) {
      // 火球先向外翻卷，明亮的中心比橙红色边缘更早熄灭。
      for (let i = 0; i < 7; i++) {
        const a = turn + (i + .56 * variation(seed, 170 + i)) * tau / 7;
        const u = t / (.65 + variation(seed, 60 + i) * .63);
        if (u >= 1) continue;
        const lift = variation(seed, 70 + i);
        const d = (2 + (5 + 7 * variation(seed, 160 + i)) * ease(u * 2)) * scale;
        const r = (6 + variation(seed, 180 + i) * 6) * (.15 + .85 * ease(u * 5)) * (1 - unit((u - .17) / .83));
        pose.position.set(x + Math.cos(a) * d, base + (2 + lift ** 2 * 24 * ease(u * 2)) * up, z + Math.sin(a) * d);
        pose.rotation.set(.7 * u, -a, -.42);
        pose.scale.set(r * scale, r * (1.05 + lift * .55) * up, r * scale);
        puff(tint.lerpColors(gold, ember, unit(1.7 * u + .36 * (i % 3) - .2)));
      }
      if (t < .78) {
        const r = (5 + 9 * ease(t / .15)) * (1 - unit((t - .2) / .58));
        pose.position.set(x, base + (4 + 6 * ease(t / .28)) * up, z);
        pose.rotation.set(t, turn, 0);
        pose.scale.set(r * scale, r * 1.34 * up, r * scale);
        puff(tint.lerpColors(white, amber, ease((t - .24) / .32)));
      }
    }

    // 由同一组种子推导出放射的火星与不同初速的碎块。远距俯视只保留火光和烟尘。
    if (!is3d || t >= 1.85) return;
    for (let i = 0; i < fragments; i++) {
      const a = turn + i * 2.39996, dx = Math.cos(a), dz = Math.sin(a);
      const flight = .72 + variation(seed, 80 + i) * .68;
      const u = t / flight;
      if (u >= 1.3) continue;
      const bounce = u > 1;
      const phase = bounce ? (u - 1) / .3 : u;
      const height = 4 * phase * (1 - phase) * (bounce ? .09 : 1) * (16 * flight * flight);
      const d = (3 + (16 + 17 * variation(seed, 100 + i)) * (bounce ? 1 + .14 * phase : u)) * scale;
      const r = (1.2 + 1.3 * variation(seed, 120 + i)) * (bounce ? 1 - phase : 1) * scale;
      pose.position.set(x + dx * d, base + height * scale + r, z + dz * d);
      pose.rotation.set(a + 7 * u, 4 * u, a - 5 * u);
      pose.scale.set(r * .74, r * 1.4, r);
      flake(tint.lerpColors(gold, dirt, ease(t / .63)));
      const flash = t / (.33 + variation(seed, 190 + i) * .26);
      if (flash < 1) {
        const distance = (5 + (14 + 15 * variation(seed, 210 + i)) * ease(flash)) * scale;
        const slope = .12 + 1.24 * variation(seed, 230 + i);
        pose.position.set(x + dx * distance, base + distance * slope, z + dz * distance);
        pose.rotation.set(0, Math.PI / 2 - a, 0);
        pose.rotateX(-Math.atan(slope));
        const w = 2.45 * (1 - flash ** 2) * scale;
        pose.scale.set(w, w, w * 7.3);
        flake(i % 3 ? 0xfff9c5 : 0xffaa24);
      }
    }
  };
}
