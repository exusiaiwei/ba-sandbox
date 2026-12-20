// HelicopterNavigationSystem.InternalUpdate，均为引擎米。导航的林高与视线判定的树冠高度不同。
export const HELICOPTER_ALTITUDE = { low: 8, high: 40 } as const;
export type HelicopterMode = keyof typeof HELICOPTER_ALTITUDE;
const NAV_FOREST_HEIGHT = 25;

/** 摆放和视野预览只取当前位置的避障高度。回放的位置已包含飞行中的升降。 */
export function helicopterAltitude(mode: HelicopterMode, forest: boolean, roof: number): number {
  const preferred = HELICOPTER_ALTITUDE[mode];
  const obstacle = Math.max(forest ? NAV_FOREST_HEIGHT : 0, roof);
  return obstacle > preferred - 1 ? obstacle + 5 : preferred;
}

/** TryGetEntityEyePoint 使用碰撞盒中心。通用目标按常见的 3 m 机身预览。 */
export function helicopterEye(altitude: number, height = 3): number {
  return altitude + height / 2;
}
