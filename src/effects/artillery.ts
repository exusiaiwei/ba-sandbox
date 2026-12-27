import * as THREE from "three";
import { getAppearance } from "../appearance.ts";
import { afterglow, type Round } from "../replay-artillery.ts";
import { EffectBatches } from "./batches.ts";
import { facets } from "./burst.ts";

const forward = new THREE.Vector3(0, 0, 1);
const white = 0xfff8cf, gold = 0xffbd49, flame = 0xee571b;

/** 轨迹相对两端地面提升。高程夸张只作用于地面，不拉长弹道或飞行时间。 */
function position(p: THREE.Vector3, r: Round, t: number, exag: number) {
  const d = r.flight.travel(t), u = d / r.flight.distance;
  const h = (r.start + (r.end - r.start) * u) * exag + r.flight.height(d) - r.dh * u;
  return p.set(r.x + d * r.dx, h + 2.5 * (1 - u), r.y + d * r.dy);
}

/** 只画回放允许显示的曲射。烟迹沿先前的曲线取样，不从当前弹头反向延长直线。 */
export class ArtilleryLayer {
  private pool = new EffectBatches();
  private pose = this.pool.pose;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private scale = 1;
  private jet = this.pool.fading(facets(new THREE.IcosahedronGeometry(1)), 960, 11);
  private cloud = this.pool.fading(facets(new THREE.DodecahedronGeometry(1)), 1536, 8);
  private trail = this.pool.fading(facets(new THREE.IcosahedronGeometry(1)), 2048, 9);

  constructor(parent: THREE.Object3D) {
    this.pool.group.name = "replay-artillery";
    parent.add(this.pool.group);
  }

  begin() {
    this.pool.reset();
    this.scale = getAppearance().effects.scale;
  }
  end() { this.pool.flush(); }
  dispose() { this.pool.dispose(); }

  private streak(a: THREE.Vector3, b: THREE.Vector3, radius: number, tint: number, opacity: number, smoke = false) {
    const axis = this.dir.subVectors(b, a), length = axis.length();
    if (length < .01) return false;
    this.pose.position.lerpVectors(a, b, .5);
    this.pose.quaternion.setFromUnitVectors(forward, axis.normalize());
    this.pose.scale.set(radius, radius, length * (smoke ? .82 : .62));
    if (smoke) this.trail(tint, opacity);
    else this.jet(tint, opacity);
    return true;
  }

  draw(r: Round, age: number, exag: number) {
    const rocket = r.kind === 40, mortar = r.kind === 30;
    const k = this.scale * (rocket ? 1.24 : mortar ? .77 : 1);
    const seed = (r.shot.t + r.shot.shooterNetId) % 97;
    const { burn, duration } = r.flight;
    const a = this.a, b = this.b;
    if (age < 1.25) {
      // 炮口闪焰和向后翻卷的发射烟。火箭炮的尾流更长。
      position(a, r, 0, exag);
      const u = age / 1.25;
      if (age < .19) {
        position(b, r, rocket ? .32 : .075, exag);
        this.streak(a, b, (1 - age / .19) * 7 * k, gold, 1);
      }
      for (let i = 0; i < (rocket ? 9 : 5); i++) {
        const angle = seed + i * 2.4, d = (i + 2) * k * (1 + u);
        const back = rocket ? (i + 1) * (1 + 2.5 * u) : 0;
        const radius = (2 + 8 * Math.sqrt(u)) * k;
        this.pose.position.set(a.x + Math.cos(angle) * d - back * r.dx, a.y + (i + 5) * u,
          a.z + Math.sin(angle) * d - back * r.dy);
        this.pose.scale.set(radius, radius * .77, radius);
        this.pose.rotation.set(angle, u + i, 0);
        this.cloud(i % 2 ? 0xeadfc5 : 0xb9ae95, .7 * (1 - u));
      }
    }

    // 火箭燃尽后，已留下的烟迹在原处散去。炮弹仅留短暂的暖色弧线。
    const memory = rocket ? 3.2 : mortar ? .62 : .46;
    const head = Math.min(age, duration, rocket ? burn : duration);
    const oldest = Math.max(0, age - memory);
    if (head > oldest) {
      const dt = rocket ? .092 : .046;
      position(a, r, head, exag);
      for (let t = head; t > oldest;) {
        const next = Math.max(oldest, (Math.ceil(t / dt - 1e-6) - 1) * dt);
        position(b, r, next, exag);
        const u = (age - next) / memory;
        const width = rocket ? 2.15 + 4.2 * u : 1.4 - .55 * u;
        const segment = this.streak(a, b, width * k, rocket ? 0xfff5dc : 0xffdb94,
          (rocket ? .74 : .69) * (1 - u ** 1.5), true);
        if (segment && rocket) {
          const phase = seed + next * 16;
          this.pose.position.y += u * 6;
          this.pose.scale.multiplyScalar(1.35 + .35 * Math.sin(phase));
          this.pose.rotateZ(phase);
          this.trail(0xd0c8b7, .26 * (1 - u));
        }
        a.copy(b);
        t = next;
      }
    }
    if (age < duration) {
      const thrust = age < burn;
      position(a, r, age, exag);
      position(b, r, age - (rocket ? .083 : .048), exag);
      this.streak(a, b, k * (thrust ? 2.68 : 1.98), thrust ? 0xff8e29 : gold, .96);
      b.lerp(a, .46);
      if (this.streak(a, b, k * 1.37, white, 1) && rocket) {
        this.pose.position.copy(a).addScaledVector(this.dir, -4 * k);
        this.pose.scale.set(1.34 * k, 1.34 * k, 4.7 * k);
        this.jet(0x47483d, 1);
        this.pose.position.addScaledVector(this.dir, -2.1 * k);
        this.pose.scale.set(.91 * k, .91 * k, 3.2 * k);
        this.jet(0xffedc4, 1);
      }
      return;
    }
    // 烟幕在回放环境中已有独立事件，绝不重复爆炸或生成遮挡。
    if (r.effect === "smoke") return;
    const { x, y, z } = position(a, r, duration, exag);
    const t = age - duration;
    if (r.effect === "cluster") {
      // 多个短闪表现子母弹的覆盖感，不生成命中事件。
      for (let i = 0; i < 9; i++) {
        const angle = seed + i * 2.4, d = Math.sqrt(i) * k * 11;
        this.burst(x + Math.cos(angle) * d, y, z + Math.sin(angle) * d,
          (t - (i * 5 % 9) * .045) * 1.5, k * .49, angle, false);
      }
    } else {
      this.burst(x, y, z, t, k, seed, r.effect === "thermobaric" || r.effect === "incendiary");
    }
  }

  private burst(x: number, y: number, z: number, t: number, k: number, seed: number, hot: boolean) {
    if (t < 0 || t >= afterglow) return;
    const u = t / afterglow, pose = this.pose;
    const flash = Math.max(0, 1 - t / (hot ? 1.02 : .38));
    const spread = 1 - (1 - u) ** 5;
    for (let i = 0; i < (hot ? 10 : 6); i++) {
      const a = seed + i * 2.4;
      const d = (3 + i * 2.3) * spread * k;
      const lift = (i % 3 + 1) * (hot ? 4 : 7) * spread * k;
      pose.position.set(x + Math.cos(a) * d, y + lift, z + Math.sin(a) * d);
      pose.rotation.set(i + u, a + u, .4);
      const radius = (4 + 8 * spread) * k * (hot ? 1.34 : 1);
      pose.scale.set(radius, radius * (hot ? .83 : 1.16), radius);
      this.cloud(i % 2 ? 0x92745a : 0x695a4c, .82 * (1 - u));
      if (flash > 0) {
        pose.scale.multiplyScalar(flash * 1.22);
        pose.position.y += 1.8 * k;
        this.cloud(i % 3 ? flame : gold, .98);
      }
    }
    if (flash <= 0) return;
    pose.position.set(x, y + 6 * k, z);
    pose.scale.setScalar(11 * flash * k);
    this.jet(white, 1);
    for (let i = 0; i < 6; i++) {
      const angle = seed + i * 2.4, d = (4 + 36 * (1 - flash)) * k;
      this.b.set(x + Math.cos(angle) * d, y + (i % 3 + 1) * d * .48, z + Math.sin(angle) * d);
      this.a.set(x, y, z).lerp(this.b, .64);
      this.streak(this.a, this.b, k * 1.6 * flash, gold, flash);
    }
  }
}
