import { RingGeometry } from "three";

/** 规划棋子与回放共用底座的线宽比例，调用方决定场景尺寸。 */
export function baseRingGeometry(radius = .358) {
  return new RingGeometry(radius * (.34 / .358), radius, 56).rotateX(-Math.PI / 2);
}
