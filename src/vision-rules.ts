// ---------- 游戏实测视野参数（FowOfWarConfig & FogOfWarFilter.FilterCore） ----------
/** 林地基础阻光值：前 21 引擎米（界面 42 m）无额外衰减，之后每米递增 +0.75 */
export const FOREST_OPACITY = -15.0;
export const FOREST_MULTIPLAY = 0.75;
/** 林地树冠高度（米）：射线在地面 +15 m 以上可越过林线 */
export const FOREST_HEIGHT = 15.0;
export const FOREST_COVER = 2.0;
export const BUILDING_COVER = 2.0;
/** 烟幕阻光：每米成本 1 + 3n，高度 20 m */
export const SMOKE_OPACITY = 1.0;
export const SMOKE_MULTIPLAY = 3.0;
export const SMOKE_HEIGHT = 20.0;
/** 极近距强行发现阈值（引擎 m，界面 90 m）：此距离内跳过林地额外衰减、烟幕只计物理距离 */
export const MIN_DETECT_DIST = 45.0;
/** 队友点亮后允许“隔林射击”的最大穿林厚度（引擎 m，界面 90 m） */
export const MAX_SHOOTABLE_FOREST = 45.0;
/** 驻楼观察时自身建筑周围豁免遮挡的距离（米，FOWToolService.Filter） */
export const SELF_CLEARANCE = 30.0;
/** 非驻楼单位贴近障碍的微小容差（米），避免图标边缘误挡自身 */
export const OPEN_CLEARANCE = 8.0;
/** 地形微起伏遮挡容差（米，FowOfWarConfig.TerrainOcclusionHeightThreshold） */
export const TERRAIN_OCCLUSION_THRESH = 1.0;
/** 反隐蔽倍率上限（FowOfWarConfig.MaxAntiVisible） */
export const MAX_ANTI_VISIBLE = 1.5;
/** 建筑被摧毁后的废墟残骸高度（米）：不再遮挡地面 2 m 视线 */
export const RUBBLE_HEIGHT = 1.5;

/** 规则以普通数值传给 Worker，派生数据不参与序列化。 */
export const DEFAULT_VISION_RULES = Object.freeze({
  forestOpacity: FOREST_OPACITY,
  forestMultiplay: FOREST_MULTIPLAY,
  forestHeight: FOREST_HEIGHT,
  forestCover: FOREST_COVER,
  buildingCover: BUILDING_COVER,
  smokeOpacity: SMOKE_OPACITY,
  smokeMultiplay: SMOKE_MULTIPLAY,
  smokeHeight: SMOKE_HEIGHT,
  minDetectDist: MIN_DETECT_DIST,
  maxShootableForest: MAX_SHOOTABLE_FOREST,
  selfClearance: SELF_CLEARANCE,
  openClearance: OPEN_CLEARANCE,
  terrainOcclusionThresh: TERRAIN_OCCLUSION_THRESH,
  maxAntiVisible: MAX_ANTI_VISIBLE,
  rubbleHeight: RUBBLE_HEIGHT,
  firingReveal: 1.5,
});

export type VisionRules = { readonly [K in keyof typeof DEFAULT_VISION_RULES]: number };

const ruleKeys = Object.keys(DEFAULT_VISION_RULES) as (keyof VisionRules)[];
export function sameVisionRules(a: VisionRules, b: VisionRules) {
  return ruleKeys.every(key => a[key] === b[key]);
}

/** 每个场景持有独立快照。Worker 收到结构化克隆后也经过相同的校验。 */
export function createVisionRules(overrides: Partial<VisionRules> = {}): VisionRules {
  const values = { ...DEFAULT_VISION_RULES, ...overrides };
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(DEFAULT_VISION_RULES, key) || !Number.isFinite(value)
      || (key !== "forestOpacity" && value < 0)) {
      throw new RangeError(`无效的视野参数 ${key}`);
    }
  }
  if (!values.maxAntiVisible || !values.forestCover || !values.buildingCover || !values.firingReveal) {
    throw new RangeError("反隐蔽、掩护和暴露倍率必须大于 0");
  }
  return Object.freeze(values);
}

/** 逐米累加 max(1, forestOpacity + forestMultiplay × n) 的闭式结果。 */
export function forestTotalCost(m: number, rules: VisionRules = DEFAULT_VISION_RULES): number {
  if (m <= 0) return 0;
  const { forestOpacity: base, forestMultiplay: slope } = rules;
  if (slope === 0) return m * Math.max(1, base);
  const free = Math.max(0, Math.floor((1 - base) / slope));
  if (m <= free) return m;
  return free + (m - free) * (base + slope * (m + free + 1) / 2);
}

/** 默认按每米 1 + 3n 估算，允许烟幕边缘存在非整米的穿越长度。 */
export function smokeTotalCost(m: number, rules: VisionRules = DEFAULT_VISION_RULES): number {
  if (m <= 0) return 0;
  return rules.smokeOpacity * m + rules.smokeMultiplay / 2 * m * (m + 1);
}

/** 近距豁免由起终点三维距离一次判定。远处目标从观察点第 0 步算到 floor(距离)。 */
export function sightCost(rules: VisionRules, distance: number, forestSteps: number, smokeMeters: number): number {
  if (distance <= rules.minDetectDist) return distance;
  return Math.floor(distance) + 1
    + (forestTotalCost(forestSteps, rules) - forestSteps)
    + (smokeTotalCost(smokeMeters, rules) - smokeMeters);
}
