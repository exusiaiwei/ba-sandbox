import * as THREE from "three";
import { EffectBatches } from "./batches.ts";
import { facets } from "./burst.ts";

export const MAX_SMOKES = 256;

/** 烟幕的半径和有效期由录像给定。底层先铺开，较晚升起的烟团在消散时分开。 */
export class SmokeLayer {
  private pool = new EffectBatches();
  private pose = this.pool.pose;
  private cloud = this.pool.fading(facets(new THREE.IcosahedronGeometry(1, 1)), 13 * MAX_SMOKES, 6);

  constructor(parent: THREE.Object3D) {
    this.pool.group.name = "replay-smoke";
    parent.add(this.pool.group);
  }

  begin() { this.pool.reset(); }
  end() { this.pool.flush(); }
  dispose() { this.pool.dispose(); }

  puff(x: number, ground: number, z: number, radius: number, height: number, seed: number,
    age: number, left: number, arty: boolean, brief: boolean, flat: boolean) {
    if (age < 0 || left <= 0) return;
    const base = brief ? (arty ? 0x7d92ac : 0x97abb8) : (arty ? 0xc3d1e4 : 0xd7d8d2);
    const top = brief ? 0xb7c9d0 : arty ? 0xe9f3ff : 0xfffcf4;
    for (let i = 0; i < 13; i++) {
      const crown = i >= 8;
      const phase = seed * 1.77 + i * 2.4;
      const roll = Math.sin(phase + age * .0016);
      const grow = Math.min(1, Math.max(0, (age - (crown ? 380 : 0)) / (960 + i * 63)));
      const expand = 1 - (1 - grow) ** 3;
      const thin = 1 - Math.min(1, left / (1850 + 100 * i));
      const spread = (.42 + .58 * expand) * radius;
      const a = phase + .11 * roll;
      const d = (i === 0 ? 0 : crown ? .29 : .51) * spread * (1 + thin * .32);
      const r = (i === 0 ? .67 : crown ? .39 : .47) * spread * (1 - .27 * thin + .05 * roll);
      const h = height * (flat ? .05 : .48 + expand * .52);
      const y = crown ? .63 + .16 * expand + .064 * roll : .29 + .045 * roll;
      this.pose.position.set(x + Math.cos(a) * d + thin * radius * .14,
        ground + (flat ? 2 : .45) + h * (y + thin * .24), z + Math.sin(a) * d);
      this.pose.rotation.set(0, phase + .23 * roll, 0);
      this.pose.scale.set(r, h * (crown ? .33 : .54) * (1 - thin * .3), r * .96);
      this.cloud(crown ? top : base, (crown ? .75 * expand : .82) * (1 - thin * thin));
    }
  }
}
