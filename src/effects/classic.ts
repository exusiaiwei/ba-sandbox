import * as THREE from "three";
import { dioramaFireGeometry, dioramaPlumeGeometry } from "../diorama-fx.ts";
import type { EffectBatches } from "./batches.ts";
import type { DestructionPainter } from "./layer.ts";

/** 原回放的金环、棱面火簇与烟柱。独立持有几何副本，释放不影响其他场景。 */
export function classic(pool: EffectBatches, capacity: number): DestructionPainter {
  const ring = pool.batch(new THREE.RingGeometry(.72, 1, 28).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffc857, transparent: true, opacity: .78,
      side: THREE.DoubleSide, depthWrite: false }), capacity, 8);
  const fire = pool.batch(dioramaFireGeometry().clone(), new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: .94, depthWrite: false,
  }), capacity, 9);
  const plume = pool.batch(dioramaPlumeGeometry().clone(), new THREE.MeshStandardMaterial({
    vertexColors: true, flatShading: true, roughness: .98, metalness: 0, transparent: true, opacity: .78, depthWrite: false,
  }), capacity, 8);

  const p = pool.pose;
  return ({ x, z, ground, atMs, seed }, ageMs, is3d, { scale }) => {
    const age = ageMs / 5000;
    const rad = (12 + age * 36) * scale;
    p.position.set(x, ground + 2.8, z);
    p.rotation.set(0, 0, 0);
    p.scale.set(rad, 1, rad);
    ring();

    const flameEnv = age < .14 ? age / .14 : Math.max(0, 1 - (age - .14) / .56);
    const flicker = .88 + .18 * Math.sin((atMs + ageMs) * .025 + seed);
    const yaw = (seed * 2.13 + age * 1.4) % (Math.PI * 2);
    if (flameEnv > .02) {
      const width = (6 + 9 * flameEnv) * flicker * scale;
      p.position.set(x, ground + .5, z);
      p.rotation.set(0, yaw, 0);
      p.scale.set(width, is3d ? (9 + 14 * flameEnv) * flicker * scale : 1.2, width);
      fire();
    }

    const fade = age > .72 ? Math.max(.05, 1 - (age - .72) / .28) : 1;
    const width = (8 + 10 * Math.min(1, .35 + age * 1.15)) * fade * scale;
    p.position.set(x, ground + 1.5 + (is3d ? age * 8 * scale : 0), z);
    p.rotation.set(0, -yaw * .5, 0);
    p.scale.set(width, is3d ? (12 + 24 * age) * fade * scale : 1.5, width);
    plume();
  };
}
