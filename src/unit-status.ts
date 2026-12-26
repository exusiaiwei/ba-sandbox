// 单位状态的共享编码。回放流与标牌渲染均按此顺序读写。
export type CritLevel = 0 | 1 | 2;
export type CritParts = [CritLevel, CritLevel, CritLevel, CritLevel];
/** 随车步兵补给档位：0 无随车补给 / 1 绿(充足) / 2 黄(快吃完 ≤30%) / 3 红(吃空) */
export type IfvSupplyTier = 0 | 1 | 2 | 3;
/** 热诱 / 弹药预警档位：0 充足(隐藏) / 1 黄(偏低或部分打光) / 2 红(打光) */
export type DepletionTier = 0 | 1 | 2;

function clampCrit(v: unknown): CritLevel {
  return v === 2 ? 2 : v === 1 ? 1 : 0;
}

/** 将四部件损伤（火控 / 装填 / 观瞄 / 机动，各 0-2 级）打包进单字节。 */
export function packCrit(aim: unknown, load: unknown, opt: unknown, mob: unknown): number {
  return clampCrit(aim) | (clampCrit(load) << 2) | (clampCrit(opt) << 4) | (clampCrit(mob) << 6);
}

/** 解包单字节四部件损伤为 [火控, 装填, 观瞄, 机动]。 */
export function unpackCrit(bits: number): CritParts {
  return [
    (bits & 3) as CritLevel,
    ((bits >> 2) & 3) as CritLevel,
    ((bits >> 4) & 3) as CritLevel,
    ((bits >> 6) & 3) as CritLevel,
  ];
}
