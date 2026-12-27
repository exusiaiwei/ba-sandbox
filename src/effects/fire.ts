import * as THREE from "three";
import type { RubbleFootprint } from "../heightfield.ts";
import { getAppearance } from "../appearance.ts";
import { muzzleLife, type DirectRound } from "../replay-direct.ts";
import { EffectBatches } from "./batches.ts";
import { facets } from "./burst.ts";
import { cannon, heavy, light } from "./ammo.ts";

export type Gun = "light" | "cannon" | "heavy";
export function gunForAmmo(id: number): Gun | undefined {
  return light.has(id) ? "light" : cannon.has(id) ? "cannon" : heavy.has(id) ? "heavy" : undefined;
}

const forward = new THREE.Vector3(0, 0, 1);
const warm = 0xffae44, white = 0xfff3c1;
export const FLARE_MS = 1650;
export const DUST_MS = 2300;

/** 将射线与旋转后的外墙求交，碎块和灰尘从墙角散开，不会埋在大型厂房内部。 */
function edge(fp: RubbleFootprint | undefined, angle: number, x: number, z: number) {
  const dx = Math.cos(angle), dz = Math.sin(angle);
  if (!fp) return { x, z, dx, dz };
  const u = (dx * fp.c - dz * fp.s) / Math.max(1, fp.hx);
  const v = (dx * fp.s + dz * fp.c) / Math.max(1, fp.hz);
  const d = 1 / (fp.shape === "box" ? Math.max(Math.abs(u), Math.abs(v)) : Math.hypot(u, v));
  return { x: fp.wx + dx * d, z: fp.wz + dz * d, dx, dz };
}

// 光晕朝轮廓淡出，亮芯仍保留硬朗的棱面。复用同一组实例，无需后处理。
function haloMaterial() {
  const material = new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, opacity: .53,
    depthWrite: false, transparent: true, toneMapped: false });
  material.onBeforeCompile = shader => {
    shader.vertexShader = "varying float vGlow;\n" + shader.vertexShader.replace("#include <project_vertex>", `
      #include <project_vertex>
      mat3 basis = mat3(normalize(instanceMatrix[0].xyz), normalize(instanceMatrix[1].xyz), normalize(instanceMatrix[2].xyz));
      vec3 radial = mat3(modelViewMatrix) * basis * position;
      vGlow = max(0., dot(normalize(radial), normalize(-mvPosition.xyz)));
    `);
    shader.fragmentShader = "varying float vGlow;\n" + shader.fragmentShader.replace("#include <opaque_fragment>", `
      diffuseColor.a *= vGlow * vGlow * vGlow;
      #include <opaque_fragment>
    `);
  };
  return material;
}

/** 仅绘制宿主给出的可见事件。每帧共用三个批次，不积累发射器、粒子或计时器。 */
export class FireLayer {
  private pool = new EffectBatches();
  private pose = this.pool.pose;
  private axis = new THREE.Vector3();
  private scale = 1;
  private spark = this.pool.batch(new THREE.OctahedronGeometry(1),
    new THREE.MeshBasicMaterial({ toneMapped: false }), 768, 11);
  private glow = this.pool.batch(new THREE.IcosahedronGeometry(1, 1), haloMaterial(), 320, 12);
  private puff = this.pool.batch(facets(new THREE.DodecahedronGeometry(1)),
    new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true,
      opacity: .68, depthWrite: false, toneMapped: false }), 896, 7);

  constructor(parent: THREE.Object3D) {
    this.pool.group.name = "replay-fire";
    parent.add(this.pool.group);
  }

  begin() {
    this.pool.reset();
    this.scale = getAppearance().effects.scale;
  }

  end() { this.pool.flush(); }
  dispose() { this.pool.dispose(); }

  private ember(x: number, y: number, z: number, size: number) {
    this.pose.position.set(x, y, z);
    this.pose.scale.setScalar(size);
    this.spark(white);
    this.pose.scale.setScalar(size * 2.8);
    this.glow(warm);
  }

  private cloud(x: number, y: number, z: number, size: number, phase: number, tint: number) {
    this.pose.position.set(x, y, z);
    this.pose.rotation.set(phase * .37, phase, 0);
    this.pose.scale.set(size, size * .82, size * .91);
    this.puff(tint);
  }

  /** 短划线只说明开火方向，时长为显示参数，终点不产生火花或爆炸。 */
  gun(kind: Gun, age: number, seed: number, x: number, y: number, z: number, bx: number, by: number, bz: number) {
    if (age < 0 || age > 1400) return;
    const large = kind === "heavy", small = kind === "light";
    const flash = large ? 175 : small ? 85 : 110;
    const span = large ? 630 : small ? 300 : 380;
    if (age > span && !large) return;
    const axis = this.axis.set(bx - x, by - y, bz - z);
    const len = axis.length();
    if (len < 1) return;
    axis.normalize();
    const size = this.scale * (large ? 5 : small ? 1.65 : 2.7);
    this.pose.quaternion.setFromUnitVectors(forward, axis);
    if (age < flash) {
      const r = size * (1 - age / flash) ** .65;
      this.ember(x + axis.x * size, y + axis.y * size, z + axis.z * size, r);
      this.pose.scale.set(r * .74, r * .74, r * 2.7);
      this.spark(warm);
    }
    if (age < span) {
      const u = age / span;
      const half = Math.min(len * .075, size * 6);
      const d = half + (len - 2 * half) * u;
      const radius = Math.min(1.3, size * .34) * (1 - u ** 4);
      this.pose.position.set(x + axis.x * d, y + axis.y * d, z + axis.z * d);
      this.pose.scale.set(radius, radius, half);
      this.spark(white);
      this.pose.scale.set(radius * 1.9, radius * 1.9, half);
      this.glow(warm);
    }
    if (!large) return;
    const u = age / 1400;
    for (let i = 0; i < 5; i++) {
      const a = i * 2.4 + seed % 13, d = (3 + i * 2.7) * (1 + u);
      const spread = 2 + u * 6;
      this.cloud(x + axis.x * d + Math.cos(a) * spread, y + 1 + u * (10 + i),
        z + axis.z * d + Math.sin(a) * spread, size * (.5 + 2.4 * u) * (1 - u), a + u, 0xcac1ac);
    }
  }

  /** 主炮共用火光、棱片与烟尘批次。方向和弧高来自发射解，地形夸张只影响基线。 */
  direct(round: DirectRound, age: number, exag: number) {
    const { x, y, dx, dy, distance, duration, lift, kind, impact, vehicle } = round;
    const start = round.start * exag + 4, end = round.end * exag + 4 + round.offset;
    const s = this.scale, ap = kind === "AP";
    const seed = (round.shot.t + round.shot.shooterNetId) % 29;
    if (age < muzzleLife) {
      const t = age / muzzleLife, u = Math.sqrt(t);
      const nose = Math.min(7, distance * .1);
      const mx = x + dx * nose, mz = y + dy * nose;
      if (age < .145) {
        const r = (1 - age / .145) ** .65 * s;
        this.pose.quaternion.setFromUnitVectors(forward, this.axis.set(dx, (end - start + lift) / distance, dy).normalize());
        this.ember(mx, start, mz, 5.2 * r);
        this.pose.scale.set(3.3 * r, 3.3 * r, 13 * r);
        this.spark(0xffcb70);
      }
      // 炮口两翼贴地卷尘，中间一小缕炮烟沿炮线散开。
      for (let i = 0; i < 6; i++) {
        const side = (i % 2 ? 1 : -1) * (2 + u * (10 + 3 * i));
        const fwd = (i - 2) * 2.2 * u;
        this.cloud(mx - dy * side + dx * fwd, start - 2 + t * (2 + i % 3), mz + dx * side + dy * fwd,
          s * (1 + 11 * u) * (1 - t), seed + i + t, i % 3 ? 0xb7aa92 : 0xd4c5ab);
      }
      for (let i = 0; i < 3; i++) {
        const d = (5 + i * 7) * u;
        this.cloud(mx + dx * d, start + t * (9 + i * 3), mz + dy * d,
          s * (2 + 9 * u) * (1 - t), seed + 2 * i - t, 0xd3cfc3);
      }
    }
    if (age < duration) {
      const u = age / duration;
      const half = Math.min(distance * .09, ap ? 19 : 11, distance * u / 2);
      if (half < .1) return;
      const d = u * distance - half, k = d / distance;
      const size = s * (impact ? 1 : 1 - u ** 5);
      const h = start + (end - start) * k + lift * k * (1 - k);
      this.axis.set(dx, (end - start + lift * (1 - 2 * k)) / distance, dy).normalize();
      this.pose.quaternion.setFromUnitVectors(forward, this.axis);
      this.pose.position.set(x + dx * d, h, y + dy * d);
      this.pose.scale.set(1.15 * size, 1.15 * size, half);
      this.spark(ap ? 0xfff9dc : 0xffd18a);
      this.pose.scale.set(3.2 * size, 3.2 * size, half * 1.18);
      this.glow(ap ? 0xffc267 : 0xff822c);
      return;
    }
    if (!impact || impact === "kill" || age - duration >= .65) return;
    const glance = impact === "glance", blast = !ap && kind !== "HEAT";
    const t = (age - duration) / .65, u = Math.sqrt(t);
    const edge = vehicle ? Math.min(distance * .05, 3) : 0;
    const bx = x + dx * (distance - edge), bz = y + dy * (distance - edge);
    if (t < .25) {
      const r = s * (1 - t * 4) * (glance ? 2 : ap ? 3.8 : blast ? 6.5 : 5);
      this.pose.quaternion.identity();
      this.ember(bx, end, bz, r);
    }
    if (vehicle) {
      // 扇面朝来弹一侧；疑似未穿只画单侧银屑，不画第二枚飞行弹。
      for (let i = 0; i < (glance ? 5 : blast ? 6 : 10); i++) {
        const life = t / (.45 + (i % 4) * .115);
        if (life >= 1) continue;
        const a = glance ? (seed % 2 ? 1 : -1) * (1.1 + i * .12) : (i - (blast ? 2.5 : 4.5)) * (blast ? .55 : .32);
        const lateral = Math.sin(a), back = Math.cos(a);
        const vx = -dx * back - dy * lateral, vz = -dy * back + dx * lateral;
        const rise = .29 + ((seed + i * 7) % 9) * .12;
        const d = (1 - (1 - life) ** 2) * (10 + (i % 3) * 5);
        this.pose.position.set(bx + vx * d, end + rise * d - 14 * life * life, bz + vz * d);
        this.pose.quaternion.setFromUnitVectors(forward, this.axis.set(vx, rise - 1.5 * life, vz).normalize());
        const size = s * (1 - life);
        const width = size * (.42 + (i % 3) * .12);
        this.pose.scale.set(width, width, size * (glance ? 5.2 : ap ? 3.8 : 2.9));
        this.spark(glance ? 0xd7e9f2 : i % 3 ? white : 0xffb341);
      }
    }
    if (!glance) {
      for (let i = 0; i < (blast ? 7 : 4); i++) {
        const a = seed + 2.4 * i, d = (blast ? 13 : 7) * u;
        this.cloud(bx + Math.cos(a) * d, end + (7 + i) * t, bz + Math.sin(a) * d,
          (blast ? 12 : ap ? 5.5 : 8) * s * (.2 + u) * (1 - t), a + t, ap ? 0x7d7770 : 0xac9680);
      }
    }
  }

  missile(x: number, y: number, z: number, px: number, py: number, pz: number) {
    const back = this.axis.set(px - x, py - y, pz - z);
    const len = back.length();
    if (len < .2) return;
    back.normalize();
    this.pose.quaternion.setFromUnitVectors(forward, back);
    const d = Math.min(5 * this.scale, len * .5);
    this.pose.position.set(x + back.x * d, y + back.y * d, z + back.z * d);
    this.pose.scale.set(1.95 * this.scale, 1.95 * this.scale, d);
    this.spark(warm);
    this.ember(x, y, z, 1.9 * this.scale);
    // 仅在上一段真实轨迹内取样，不将直线外推到导弹转弯前。
    for (let i = 1; i <= 8; i++) {
      const t = i / 9, a = t * len;
      const r = Math.min(len / 10, (1.25 + 2.7 * t) * (1 - t * t) * this.scale);
      this.pose.position.set(x + a * back.x, y + a * back.y, z + a * back.z);
      this.pose.scale.set(r, .91 * r, Math.min(7, len * .077));
      this.pose.rotateZ(1.7);
      this.puff(0xe7e3d9);
    }
  }

  flare(age: number, seed: number, x: number, y: number, z: number, yaw: number, ground: number) {
    if (age < 0 || age >= FLARE_MS) return;
    const side = seed % 2 ? 1 : -1;
    const vx = Math.cos(yaw) * side * 31 - Math.sin(yaw) * 21;
    const vz = Math.sin(yaw) * side * 31 + Math.cos(yaw) * 21;
    for (let i = 0; i <= 7; i++) {
      const t = (age - 53 * i) / 1000;
      if (t < 0) break;
      const h = y - 6 * t - 4.9 * t * t;
      if (h <= ground) continue;
      const size = this.scale * (1 - age / FLARE_MS) ** .5;
      if (i === 0) {
        this.pose.rotation.set(0, 0, t * 5);
        this.ember(x + vx * t, h, z + vz * t, 3.2 * size);
      } else this.cloud(x + vx * t, h, z + vz * t, (2.6 - .22 * i) * size, i, 0xffddb4);
    }
  }

  collapse(age: number, seed: number, x: number, ground: number, z: number,
    footprints: readonly RubbleFootprint[] = []) {
    if (age < 0 || age >= DUST_MS) return;
    const t = age / DUST_MS;
    // 先塌顶，再向外翻起贴地的灰尘。近处碎石各自有短促的抛物线和一次回弹。
    const fragments = getAppearance().effects.fragments;
    for (let i = 0; i < fragments; i++) {
      const a = seed % 13 + 2.4 * i;
      const u = (age - 45 - (i * 43 % 170)) / (540 + i * 41);
      if (u <= 0 || u >= 1.32) continue;
      const bounce = u > 1;
      const p = bounce ? (u - 1) / .32 : u;
      const h = 4 * p * (1 - p) * (bounce ? 1.15 : 6 + (seed + i * 7) % 8);
      const wall = footprints.length ? footprints[i % footprints.length] : undefined;
      const start = edge(wall, a, x, z);
      const d = (wall ? 0 : 5) + (9 + i * 1.8) * (bounce ? 1 + .14 * p : u) * this.scale;
      const r = (1.1 + (i % 3) * .55) * (bounce ? 1 - p : 1) * this.scale;
      const drop = Math.max(0, 1 - u) * (wall?.ruinH ?? 0);
      this.pose.position.set(start.x + start.dx * d, ground + drop + h + r, start.z + start.dz * d);
      this.pose.rotation.set(a + 5 * u, i, 8 * u);
      this.pose.scale.set(r * .85, r * 1.42, r);
      this.spark(i % 2 ? 0x756252 : 0x938575);
    }
    const count = footprints.length ? Math.min(42, 22 + footprints.length * 3) : 17;
    for (let i = 0; i < count; i++) {
      const u = (t - (i % 4) * .039) / (1 - (i % 4) * .039);
      if (u <= 0) continue;
      const a = seed % 23 + 2.4 * i;
      const wall = footprints.length ? footprints[i % footprints.length] : undefined;
      const start = edge(wall, a, x, z);
      const d = (wall ? 14 : i % 3 === 0 ? 13 : 28) * Math.sqrt(u);
      const r = (8 + i % 4) * (1 - u) * (.32 + 3.75 * Math.sqrt(u)) * this.scale;
      this.cloud(start.x + d * start.dx, ground + 1 + (8 + i % 9) * u, start.z + d * start.dz,
        r, a + u, i % 2 ? 0xb9a68c : 0xd8c9af);
    }
  }
}
