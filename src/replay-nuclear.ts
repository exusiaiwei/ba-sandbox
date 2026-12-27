import { ammoVersion, nuclear } from "./effects/ammo.ts";
import type { HeightField } from "./heightfield.ts";
import { sampleUnitAt, trackUnitDef, type ParsedReplay } from "./replay.ts";

export interface NuclearEvent {
  atMs: number;
  x: number;
  z: number;
  seed: number;
  clientId: number;
}

/** 仅供表现层使用。既不统计击杀，也不把弹着位置交给视野、地形或伤害计算。 */
export function nuclearTrack(r: ParsedReplay, hf: HeightField, siteVersion?: string) {
  const events: NuclearEvent[] = [];
  if (siteVersion !== ammoVersion || r.header.modName || r.header.modVersion) return events;
  for (const shot of r.shots) {
    if (nuclear.get(shot.weaponSlot) !== "bomb" || shot.targetNetId) continue;
    const { gx: x, gy: z, t } = shot;
    const plane = r.unitByNetId.get(shot.shooterNetId);
    if (!plane || trackUnitDef(plane)?.type !== "Plane" || !hf.inside(x, z)) continue;
    const from = sampleUnitAt(plane, t);
    if (!from || from.inTransport) continue;
    // B61 的 WeaponShot 只带投放与瞄准点。沿用沙盘战斗模拟普通航弹的游戏重力，
    // 以地形原始高度估计落时，不使用画面夸张高度或延后的击杀时间。
    const drop = from.elev - hf.ground(x, z);
    if (!(drop > 0 && Number.isFinite(drop))) continue;
    events.push({ x, z, atMs: t + Math.round(1000 * Math.sqrt(2 * drop / 70)),
      seed: plane.netId ^ t, clientId: plane.clientId });
  }
  for (const m of r.missiles) {
    if (!m.ammoId || nuclear.get(m.ammoId) !== "missile") continue;
    // 发射或轨迹中断都不算命中。只收带末次变换、原因 1 且已贴地的销毁包。
    const hit = m.terminal;
    if (!hit || hit.reason !== 1 || !(m.despawnMs > m.spawnMs)) continue;
    const { x, y: z, elev } = hit;
    if (!hf.inside(x, z) || !(Math.abs(elev - hf.ground(x, z)) <= 3)) continue;
    events.push({ x, z, atMs: m.despawnMs, seed: m.netId, clientId: m.clientId });
  }
  return events.sort((a, b) => a.atMs - b.atMs);
}
