// 微缩沙盘低多边形 3D 特效与道具几何库（与 scenery.ts 低模树同宗的平直着色玩具质感）
// 供规划沙盘、回放模式、以及后续战斗模拟三端共享（单例几何体，零重复分配）
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { RubbleFootprint } from "./heightfield";

/** 将单个 BufferGeometry 转为非索引几何并按高度渐变涂上顶点色（支持轻度亮度微调） */
function paintGradient(
  raw: THREE.BufferGeometry,
  bottomHex: number,
  topHex: number,
  yMin: number,
  yMax: number,
  shade = 1,
): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw;
  g.deleteAttribute("uv");
  const pos = g.getAttribute("position");
  const cols = new Float32Array(pos.count * 3);
  const c0 = new THREE.Color(bottomHex);
  const c1 = new THREE.Color(topHex);
  const tmp = new THREE.Color();
  const span = Math.max(1e-4, yMax - yMin);
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - yMin) / span));
    tmp.copy(c0).lerp(c1, t).multiplyScalar(shade);
    tmp.toArray(cols, i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(cols, 3));
  g.computeVertexNormals();
  return g;
}

function paintSolid(raw: THREE.BufferGeometry, hex: number, shade = 1): THREE.BufferGeometry {
  return paintGradient(raw, hex, hex, 0, 1, shade);
}

function markShared(g: THREE.BufferGeometry): THREE.BufferGeometry {
  g.userData.shared = true;
  return g;
}

let cachedSmokeGeo: THREE.BufferGeometry | null = null;
let cachedSupplyGeo: THREE.BufferGeometry | null = null;
let cachedSupplyBeaconGeo: THREE.BufferGeometry | null = null;
let cachedFireGeo: THREE.BufferGeometry | null = null;
let cachedPlumeGeo: THREE.BufferGeometry | null = null;
let cachedGroundFireGeo: THREE.BufferGeometry | null = null;
let cachedGroundScorchGeo: THREE.BufferGeometry | null = null;
let cachedGroundSmokeGeo: THREE.BufferGeometry | null = null;
let cachedWallFlameGeo: THREE.BufferGeometry | null = null;

/**
 * 低模立体高耸棉絮烟团（归一化水平半径 1.0、墙体高度 ~0.82、顶冠 ~1.12）
 * 三层错落积云堆叠（底裙厚墙 + 中腰滚云 + 顶冠亮云），搭配 26–32 m 高度与树林齐高或略高，彻底告别扁平感。
 */
export function dioramaSmokeGeometry(): THREE.BufferGeometry {
  if (cachedSmokeGeo) return cachedSmokeGeo;
  const lobes: [number, number, number, number, number, number, number, number][] = [
    // [x, y, z, rx, ry, rz, yaw, shade]
    // 1. 中心厚墙核
    [0.0, 0.42, 0.0, 0.60, 0.46, 0.58, 0.2, 1.0],
    // 2. 下层外围厚裙（6 团饱满圆丘，外沿就能顶到 0.72–0.78 高度）
    [0.48, 0.34, 0.14, 0.48, 0.40, 0.46, 0.8, 0.96],
    [-0.46, 0.33, 0.20, 0.46, 0.38, 0.47, 1.6, 0.98],
    [0.16, 0.36, -0.47, 0.47, 0.41, 0.45, 2.3, 0.95],
    [-0.38, 0.34, -0.36, 0.45, 0.39, 0.45, 3.0, 0.97],
    [0.18, 0.32, 0.47, 0.46, 0.38, 0.45, 3.9, 0.96],
    [-0.14, 0.35, -0.44, 0.40, 0.36, 0.42, 4.7, 0.94],
    // 3. 中上层翻涌肩云（4 团错位拔高，形成真正立体的烟墙侧面剪影）
    [0.28, 0.64, -0.14, 0.42, 0.36, 0.40, 0.5, 1.02],
    [-0.28, 0.66, 0.18, 0.40, 0.35, 0.41, 2.1, 1.01],
    [0.10, 0.62, 0.30, 0.39, 0.34, 0.38, 3.5, 0.99],
    [-0.22, 0.63, -0.24, 0.38, 0.34, 0.39, 4.9, 1.00],
    // 4. 顶冠积云（2 团暖白高光峰，托出树冠之上的蓬松感）
    [-0.08, 0.88, 0.06, 0.36, 0.26, 0.34, 1.2, 1.04],
    [0.16, 0.83, -0.10, 0.30, 0.24, 0.29, 3.7, 1.03],
  ];
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, y, z, rx, ry, rz, yaw, shade] of lobes) {
    // 使用 detail=1（每团 80 面）匹配近景低模树冠的细腻折面密度，呈现蓬松棉絮云感而非尖锐白石块
    const g = new THREE.IcosahedronGeometry(1, 1);
    g.rotateY(yaw);
    g.scale(rx, ry, rz);
    g.translate(x, y, z);
    parts.push(paintGradient(g, 0xbcc8d4, 0xf8fafc, 0.0, 1.12, shade));
  }
  cachedSmokeGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedSmokeGeo;
}

/**
 * 低模微缩军用补给垛（基础占地约 13 × 10 × 6.5 引擎米，与兵模及低模树等比协调）
 * 组成：深木托盘 + 4 个错位叠放军绿/沙黄弹药箱（带箱盖与黄铜扣条）+ 2 个立式油桶 + 斜披帆布。
 */
export function dioramaSupplyGeometry(): THREE.BufferGeometry {
  if (cachedSupplyGeo) return cachedSupplyGeo;
  const parts: THREE.BufferGeometry[] = [];

  // 1. 底层木托盘 + 3 条垫木（偏暖浅木色，林影下依旧清晰可辨）
  parts.push(paintSolid(new THREE.BoxGeometry(12.6, 0.65, 9.6).translate(0, 0.85, 0), 0x9c764e));
  for (const oz of [-3.6, 0, 3.6]) {
    parts.push(paintSolid(new THREE.BoxGeometry(12.2, 0.52, 0.9).translate(0, 0.26, oz), 0x694c31));
  }

  // 2. 军用弹药箱（箱体 + 微凸箱盖 + 居中微黄铜扣条）
  const addCrate = (
    w: number, h: number, d: number,
    x: number, y: number, z: number,
    yaw: number, bodyHex: number, lidHex: number,
  ) => {
    const body = new THREE.BoxGeometry(w, h, d).rotateY(yaw).translate(x, y + h / 2, z);
    parts.push(paintSolid(body, bodyHex));
    const lid = new THREE.BoxGeometry(w + 0.24, 0.34, d + 0.24).rotateY(yaw).translate(x, y + h + 0.14, z);
    parts.push(paintSolid(lid, lidHex));
    const strap = new THREE.BoxGeometry(0.32, h + 0.42, d + 0.3).rotateY(yaw).translate(x, y + h / 2 + 0.08, z);
    parts.push(paintSolid(strap, 0xe0c488));
  };

  addCrate(5.2, 2.5, 3.6, -2.5, 1.18, -1.7, 0.08, 0x6c8653, 0x829e66);
  addCrate(4.5, 2.2, 3.2, 2.3, 1.18, -2.0, -0.14, 0x587043, 0x6f8b57);
  addCrate(4.3, 2.0, 2.9, -1.9, 1.18, 2.1, 0.18, 0xc9ae7a, 0xdfc694);
  addCrate(3.8, 1.85, 2.6, -1.8, 3.92, -1.4, -0.22, 0x77925e, 0x8fad72);

  // 3. 2 枚低模 7 棱军用油桶（铁灰 + 警示红）
  const addDrum = (x: number, z: number, bodyHex: number, capHex: number) => {
    const cyl = new THREE.CylinderGeometry(1.12, 1.16, 3.05, 7).translate(x, 1.18 + 1.525, z);
    parts.push(paintSolid(cyl, bodyHex));
    const rim = new THREE.CylinderGeometry(1.2, 1.2, 0.28, 7).translate(x, 1.18 + 3.02, z);
    parts.push(paintSolid(rim, capHex));
  };
  addDrum(2.6, 1.9, 0x61717d, 0x9aaab5);
  addDrum(4.6, 0.6, 0xc2543e, 0xeb8870);

  // 4. 斜搭在右侧箱垛上的微缩防雨帆布
  const tarp = new THREE.BoxGeometry(3.4, 0.36, 3.0);
  tarp.rotateZ(-0.28);
  tarp.rotateY(0.24);
  tarp.translate(1.5, 3.7, -1.5);
  parts.push(paintSolid(tarp, 0xb5a47d));

  cachedSupplyGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedSupplyGeo;
}

/** 补给垛底座的精致细阵营色识别环（贴地细边圈，不抢箱垛质感） */
export function dioramaSupplyBeaconGeometry(): THREE.BufferGeometry {
  if (cachedSupplyBeaconGeo) return cachedSupplyBeaconGeo;
  const g = new THREE.RingGeometry(7.35, 7.85, 36).rotateX(-Math.PI / 2);
  g.deleteAttribute("uv");
  cachedSupplyBeaconGeo = markShared(g);
  return cachedSupplyBeaconGeo;
}

/**
 * 低模紧凑棱面爆燃火簇（归一化半径 1.0、高度 1.0）
 * 5 枚错落倾斜五棱尖焰 + 中心亮金白焰芯 + 地面余烬盘，适合载具击毁瞬时爆燃。
 */
export function dioramaFireGeometry(): THREE.BufferGeometry {
  if (cachedFireGeo) return cachedFireGeo;
  const parts: THREE.BufferGeometry[] = [];

  const bed = new THREE.CylinderGeometry(0.68, 0.88, 0.14, 7).translate(0, 0.07, 0);
  parts.push(paintGradient(bed, 0x8c1e0e, 0xff5e1f, 0, 0.15));

  const core = new THREE.ConeGeometry(0.32, 1.0, 5);
  core.rotateZ(0.06);
  core.translate(0, 0.52, 0);
  parts.push(paintGradient(core, 0xfff6be, 0xffae33, 0.05, 1.0));

  const tongues: [number, number, number, number, number, number][] = [
    [0.34, 0.08, 0.24, 0.76, -0.22, 0.14],
    [-0.32, 0.16, 0.23, 0.68, 0.24, -0.12],
    [0.08, -0.34, 0.25, 0.72, 0.10, 0.25],
    [-0.18, -0.26, 0.20, 0.56, -0.18, -0.22],
  ];
  for (const [x, z, r, h, rx, rz] of tongues) {
    const t = new THREE.ConeGeometry(r, h, 5);
    t.rotateX(rx);
    t.rotateZ(rz);
    t.translate(x, h * 0.48, z);
    parts.push(paintGradient(t, 0xff491a, 0xffd15c, 0, h));
  }

  cachedFireGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedFireGeo;
}

/**
 * 喷火兵/燃烧弹 · 地面燃烧区焦痕与余烬边界盘（归一化半径 1.0）
 * 暗炭焦斑 + 内缘炽橙余烬环 + 零星灼热炭块，让开阔地/林地火海的真实杀伤半径一眼清晰。
 */
export function dioramaGroundScorchGeometry(): THREE.BufferGeometry {
  if (cachedGroundScorchGeo) return cachedGroundScorchGeo;
  const parts: THREE.BufferGeometry[] = [];

  // 焦黑不规则底斑（11 边微扁棱盘）
  const scorch = new THREE.CylinderGeometry(0.95, 1.0, 0.06, 11).translate(0, 0.03, 0);
  parts.push(paintSolid(scorch, 0x201815));

  // 炽热内圈余烬炭层
  const embers = new THREE.CylinderGeometry(0.68, 0.80, 0.09, 9).translate(0.03, 0.045, -0.02);
  parts.push(paintGradient(embers, 0x7c1d09, 0xd84612, 0, 0.09));

  // 外缘细微余烬边界环（标定实际灼伤半径，比纯平面圆圈自然得多）
  const rim = new THREE.RingGeometry(0.90, 1.0, 28).rotateX(-Math.PI / 2).translate(0, 0.08, 0);
  parts.push(paintSolid(rim, 0xff7b29));

  // 几处偏心灼热余烬斑块
  const coals: [number, number, number][] = [
    [0.44, 0.24, 0.16],
    [-0.48, 0.18, 0.15],
    [0.14, -0.46, 0.18],
    [-0.28, -0.40, 0.14],
    [0.36, -0.26, 0.12],
  ];
  for (const [x, z, r] of coals) {
    const c = new THREE.CylinderGeometry(r * 0.72, r, 0.1, 6).translate(x, 0.06, z);
    parts.push(paintGradient(c, 0xc8370d, 0xff9a33, 0, 0.12));
  }

  cachedGroundScorchGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedGroundScorchGeo;
}

/**
 * 喷火兵/燃烧弹 · 地面火海低模火焰毯（归一化半径 1.0、最高尖焰 1.0）
 * 区别于单点爆炸，由 9 簇错落分布在灼伤圈内的低矮棱面火舌组成，呈现铺地蔓延的凝固汽油燃烧感。
 */
export function dioramaGroundFireGeometry(): THREE.BufferGeometry {
  if (cachedGroundFireGeo) return cachedGroundFireGeo;
  const parts: THREE.BufferGeometry[] = [];

  const addFlameCluster = (cx: number, cz: number, scaleR: number, scaleH: number, yaw: number) => {
    // 主火舌（五棱倾斜锥：深红根 → 炽橙 → 金黄尖）
    const main = new THREE.ConeGeometry(scaleR * 0.62, scaleH, 5);
    main.rotateX(0.14 * Math.sin(yaw));
    main.rotateZ(0.16 * Math.cos(yaw));
    main.rotateY(yaw);
    main.translate(cx, scaleH * 0.48, cz);
    parts.push(paintGradient(main, 0xe8380c, 0xffe478, 0, scaleH));

    // 亮白金小内芯
    const core = new THREE.ConeGeometry(scaleR * 0.34, scaleH * 0.56, 5);
    core.rotateY(yaw + 0.6);
    core.translate(cx, scaleH * 0.28, cz);
    parts.push(paintGradient(core, 0xfff8c8, 0xffb338, 0, scaleH * 0.6));

    // 侧舔副火舌
    const dx = Math.cos(yaw + 1.1) * scaleR * 0.42;
    const dz = Math.sin(yaw + 1.1) * scaleR * 0.42;
    const side = new THREE.ConeGeometry(scaleR * 0.44, scaleH * 0.68, 5);
    side.rotateX(-0.24 * Math.cos(yaw));
    side.rotateZ(0.24 * Math.sin(yaw));
    side.translate(cx + dx, scaleH * 0.32, cz + dz);
    parts.push(paintGradient(side, 0xd42508, 0xffa630, 0, scaleH * 0.72));
  };

  // 中心较旺 + 中圈 5 簇 + 外缘 3 簇低矮蔓延火苗
  addFlameCluster(0.0, 0.0, 0.24, 1.0, 0.3);
  addFlameCluster(0.42, 0.22, 0.21, 0.84, 1.2);
  addFlameCluster(-0.44, 0.16, 0.20, 0.78, 2.4);
  addFlameCluster(0.12, -0.45, 0.22, 0.88, 3.6);
  addFlameCluster(-0.30, -0.36, 0.19, 0.74, 4.7);
  addFlameCluster(0.32, -0.28, 0.18, 0.70, 5.5);
  addFlameCluster(-0.10, 0.52, 0.17, 0.64, 0.9);
  addFlameCluster(0.68, -0.06, 0.15, 0.54, 2.0);
  addFlameCluster(-0.62, -0.12, 0.15, 0.52, 4.1);

  cachedGroundFireGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedGroundFireGeo;
}

/**
 * 地面火海上层稀薄低模黑烟豆（归一化半径 1.0、高度 1.0）
 * 稀疏三股炭灰烟球，视觉上明显区别于厚实白烟幕，同时不遮挡周边单位。
 */
export function dioramaGroundFireSmokeGeometry(): THREE.BufferGeometry {
  if (cachedGroundSmokeGeo) return cachedGroundSmokeGeo;
  const puffs: [number, number, number, number, number, number][] = [
    [0.05, 0.34, -0.04, 0.24, 0.18, 0x242629],
    [0.28, 0.62, 0.14, 0.28, 0.20, 0x35393e],
    [-0.24, 0.52, -0.18, 0.23, 0.17, 0x2d3136],
    [0.10, 0.88, 0.08, 0.32, 0.22, 0x4b5158],
  ];
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, y, z, rx, ry, hex] of puffs) {
    const g = new THREE.IcosahedronGeometry(1, 0);
    g.rotateY(x * 5 + z * 3);
    g.scale(rx, ry, rx * 0.92);
    g.translate(x, y, z);
    parts.push(paintSolid(g, hex));
  }
  cachedGroundSmokeGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedGroundSmokeGeo;
}

/**
 * 建筑起火专用 · 窗檐/女儿墙外舔火簇（局部 +Z 为向墙外喷出方向，归一化宽度 1.0、高度 1.0）
 * 专为贴合建筑立面与屋顶边缘设计，火舌朝墙外斜卷上冲，不会埋进实心楼体内部。
 */
export function dioramaWallFlameGeometry(): THREE.BufferGeometry {
  if (cachedWallFlameGeo) return cachedWallFlameGeo;
  const parts: THREE.BufferGeometry[] = [];

  // 1. 贴墙窗洞暗红火口
  const vent = new THREE.BoxGeometry(0.68, 0.24, 0.18).translate(0, 0.14, 0.06);
  parts.push(paintSolid(vent, 0xff5a1a));

  // 2. 主外卷火舌（朝 +Z 墙外斜探再向上舔起）
  const main = new THREE.ConeGeometry(0.30, 1.0, 5);
  main.rotateX(0.38);
  main.translate(0, 0.50, 0.22);
  parts.push(paintGradient(main, 0xe6320b, 0xffe67a, 0.05, 1.0));

  // 3. 亮金火芯
  const core = new THREE.ConeGeometry(0.18, 0.58, 5);
  core.rotateX(0.32);
  core.translate(0, 0.32, 0.16);
  parts.push(paintGradient(core, 0xfff8cf, 0xffb336, 0.05, 0.62));

  // 4. 左右两簇略矮副火舌
  const left = new THREE.ConeGeometry(0.21, 0.68, 5);
  left.rotateX(0.34);
  left.rotateZ(0.22);
  left.translate(-0.26, 0.34, 0.18);
  parts.push(paintGradient(left, 0xd82809, 0xffad38, 0, 0.72));

  const right = new THREE.ConeGeometry(0.19, 0.62, 5);
  right.rotateX(0.30);
  right.rotateZ(-0.24);
  right.translate(0.25, 0.31, 0.16);
  parts.push(paintGradient(right, 0xd82809, 0xffad38, 0, 0.68));

  cachedWallFlameGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedWallFlameGeo;
}

/**
 * 低模焦黑烟柱豆（3 颗斜升二十面体炭灰烟球，归一化高度 1.0）
 * 用于击毁残骸短时黑烟与起火建筑屋顶烟柱。
 */
export function dioramaPlumeGeometry(): THREE.BufferGeometry {
  if (cachedPlumeGeo) return cachedPlumeGeo;
  const puffs: [number, number, number, number, number, number][] = [
    [0.0, 0.24, 0.0, 0.30, 0.24, 0x26292b],
    [0.14, 0.56, -0.08, 0.38, 0.30, 0x3b4044],
    [-0.08, 0.88, 0.10, 0.44, 0.32, 0x565e63],
  ];
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, y, z, rx, ry, hex] of puffs) {
    const g = new THREE.IcosahedronGeometry(1, 0);
    g.rotateY(x * 4 + y * 2);
    g.scale(rx, ry, rx * 0.94);
    g.translate(x, y, z);
    parts.push(paintSolid(g, hex));
  }
  cachedPlumeGeo = markShared(mergeGeometries(parts, false)!);
  for (const p of parts) p.dispose();
  return cachedPlumeGeo;
}

/** 创建低模棉絮烟团共享材质（与地形/低模树同源哑光 MeshStandardMaterial + flatShading） */
export function makeDioramaSmokeMaterial(
  opacity = 0.86,
  depthTest = true,
  tintHex = 0xffffff,
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: tintHex,
    vertexColors: true,
    flatShading: true,
    roughness: 0.96,
    metalness: 0,
    transparent: true,
    opacity,
    depthWrite: false,
    depthTest,
  });
}

/** 创建低模补给垛共享材质（哑光军绿/木质质感，支持阴影投射与接收） */
export function makeDioramaSupplyMaterial(opacity = 1): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.92,
    metalness: 0.04,
    transparent: opacity < 1,
    opacity,
  });
}

/** 创建低模火焰自发光材质（不受阴影压暗，在日间/深色模式下皆保持炽烈微缩质感） */
export function makeDioramaFireMaterial(opacity = 0.95): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite: false,
  });
}

/** 创建低模焦黑升烟材质（与低模树同源哑光平直着色） */
export function makeDioramaPlumeMaterial(opacity = 0.72): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    roughness: 0.98,
    metalness: 0,
    transparent: true,
    opacity,
    depthWrite: false,
  });
}

export interface AnimatedDioramaHandle {
  group: THREE.Group;
  update: (timeSec: number) => void;
  dispose: () => void;
}

/**
 * 构建可实时微颤动画的「喷火兵地面火海」对象（适用于开阔地/林地持续燃烧区）
 */
export function createGroundFireDiorama(
  x: number,
  groundY: number,
  z: number,
  radius: number,
): AnimatedDioramaHandle {
  const group = new THREE.Group();
  group.position.set(x, groundY, z);

  const scorchMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const scorch = new THREE.Mesh(dioramaGroundScorchGeometry(), scorchMat);
  scorch.position.y = 0.25;
  scorch.scale.set(radius, 1, radius);
  scorch.renderOrder = 5;
  group.add(scorch);

  const fireMat = makeDioramaFireMaterial(0.95);
  const fire = new THREE.Mesh(dioramaGroundFireGeometry(), fireMat);
  const baseFireH = Math.max(5.5, Math.min(11.5, radius * 0.56));
  fire.position.y = 0.25;
  fire.scale.set(radius * 0.96, baseFireH, radius * 0.96);
  fire.renderOrder = 8;
  group.add(fire);

  const smokeMat = makeDioramaPlumeMaterial(0.62);
  const smoke = new THREE.Mesh(dioramaGroundFireSmokeGeometry(), smokeMat);
  const baseSmokeH = Math.max(10, Math.min(20, radius * 1.05));
  smoke.position.y = 2.5;
  smoke.scale.set(radius * 0.92, baseSmokeH, radius * 0.92);
  smoke.renderOrder = 7;
  group.add(smoke);

  const phase = (x * 0.13 + z * 0.19) % (Math.PI * 2);
  return {
    group,
    update(t: number) {
      const flick = 0.88 + 0.16 * Math.sin(t * 9.5 + phase) + 0.08 * Math.sin(t * 16.3 + phase * 1.7);
      fire.scale.set(radius * 0.96, baseFireH * flick, radius * 0.96);
      fire.rotation.y = Math.sin(t * 1.8 + phase) * 0.06;
      const drift = (t * 0.35 + phase) % 1;
      smoke.position.y = 2.0 + drift * 5.2;
      smoke.rotation.y = t * 0.22 + phase;
      smokeMat.opacity = 0.42 + 0.24 * Math.sin(drift * Math.PI);
    },
    dispose() {
      scorchMat.dispose();
      fireMat.dispose();
      smokeMat.dispose();
    },
  };
}

/**
 * 构建可实时微颤动画的「喷火兵烧楼 / 建筑起火」对象（严格贴合建筑足迹轮廓：屋顶余烬光面 + 窗檐/女儿墙外舔火舌 + 屋顶焦黑烟柱）
 */
export function createBuildingFireDiorama(
  footprints: readonly RubbleFootprint[],
  groundY: number,
  buildingHeight: number,
): AnimatedDioramaHandle {
  const group = new THREE.Group();
  const disposables: { geo?: THREE.BufferGeometry; mat: THREE.Material }[] = [];
  const flames: { mesh: THREE.Mesh; baseH: number; phase: number }[] = [];
  const plumes: { mesh: THREE.Mesh; baseY: number; phase: number }[] = [];

  const roofGlowMat = new THREE.MeshBasicMaterial({
    color: 0xff5a18,
    transparent: true,
    opacity: 0.46,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const roofRimMat = new THREE.MeshBasicMaterial({
    color: 0xffb347,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const wallFlameMat = makeDioramaFireMaterial(0.96);
  const plumeMat = makeDioramaPlumeMaterial(0.72);
  disposables.push({ mat: roofGlowMat }, { mat: roofRimMat }, { mat: wallFlameMat }, { mat: plumeMat });

  const h = Math.max(4, buildingHeight);
  const roofY = groundY + h + 0.22;

  for (let fi = 0; fi < footprints.length; fi++) {
    const fp = footprints[fi];
    const cos = fp.c;
    const sin = fp.s;
    const yaw = Math.atan2(sin, cos);
    const toWorld = (lx: number, lz: number): [number, number] => [
      fp.wx + cos * lx + sin * lz,
      fp.wz - sin * lx + cos * lz,
    ];

    // 1. 屋顶矩形暗红余烬光面 + 亮橙女儿墙火框（3D/2D 都能一眼认出整栋楼在烧）
    const glowGeo = new THREE.PlaneGeometry(fp.hx * 1.94, fp.hz * 1.94).rotateX(-Math.PI / 2);
    const glow = new THREE.Mesh(glowGeo, roofGlowMat);
    glow.position.set(fp.wx, roofY, fp.wz);
    glow.rotation.y = yaw;
    glow.renderOrder = 6;
    group.add(glow);
    disposables.push({ geo: glowGeo, mat: roofGlowMat });

    const rimPts = [
      new THREE.Vector3(-fp.hx, 0, -fp.hz),
      new THREE.Vector3(fp.hx, 0, -fp.hz),
      new THREE.Vector3(fp.hx, 0, fp.hz),
      new THREE.Vector3(-fp.hx, 0, fp.hz),
      new THREE.Vector3(-fp.hx, 0, -fp.hz),
    ];
    const rimGeo = new THREE.BufferGeometry().setFromPoints(rimPts);
    const rimLine = new THREE.Line(rimGeo, roofRimMat);
    rimLine.position.set(fp.wx, roofY + 0.12, fp.wz);
    rimLine.rotation.y = yaw;
    rimLine.renderOrder = 7;
    group.add(rimLine);
    disposables.push({ geo: rimGeo, mat: roofRimMat });

    // 2. 沿四面墙体上沿与窗口布置外舔火舌（局部 +Z 朝墙外）
    const sides: { lx: number; lz: number; outYaw: number; span: number }[] = [
      { lx: 0, lz: fp.hz, outYaw: yaw, span: fp.hx * 2 },
      { lx: 0, lz: -fp.hz, outYaw: yaw + Math.PI, span: fp.hx * 2 },
      { lx: fp.hx, lz: 0, outYaw: yaw + Math.PI / 2, span: fp.hz * 2 },
      { lx: -fp.hx, lz: 0, outYaw: yaw - Math.PI / 2, span: fp.hz * 2 },
    ];
    const tiers = h >= 10 ? [h * 0.58, h * 0.96] : [h * 0.92];
    for (let si = 0; si < sides.length; si++) {
      const s = sides[si];
      const slots = Math.max(1, Math.min(3, Math.round(s.span / 10)));
      for (let ti = 0; ti < tiers.length; ti++) {
        const tierH = tiers[ti];
        for (let k = 0; k < slots; k++) {
          // 跳过个别格位，制造更自然的不规则火势
          if (tiers.length > 1 && ti === 0 && (si + k) % 2 === 1) continue;
          const frac = slots === 1 ? 0 : (k / (slots - 1) - 0.5) * 0.68;
          const along = s.span * frac;
          const isZFace = si < 2;
          const lx = isZFace ? along : s.lx;
          const lz = isZFace ? s.lz : along;
          const [wx, wz] = toWorld(lx, lz);
          const fW = Math.max(3.6, Math.min(6.4, s.span * 0.28));
          const fH = Math.max(4.6, Math.min(8.5, h * 0.45 + 2.2)) * (ti === 0 && tiers.length > 1 ? 0.78 : 1.0);
          const m = new THREE.Mesh(dioramaWallFlameGeometry(), wallFlameMat);
          m.position.set(wx, groundY + tierH, wz);
          m.rotation.y = s.outYaw;
          m.scale.set(fW, fH, fW * 0.9);
          m.renderOrder = 9;
          group.add(m);
          flames.push({ mesh: m, baseH: fH, phase: fi * 2.1 + si * 1.4 + k * 0.9 + ti * 2.7 });
        }
      }
    }

    // 3. 屋顶升腾焦黑烟柱（按楼体占地放 1–2 束）
    const pCount = Math.max(1, Math.min(2, Math.round(Math.max(fp.hx, fp.hz) / 8)));
    for (let pi = 0; pi < pCount; pi++) {
      const off = pCount === 1 ? 0 : (pi === 0 ? -0.35 : 0.35);
      const [px, pz] = toWorld(fp.hx * off, fp.hz * off * 0.5);
      const pm = new THREE.Mesh(dioramaPlumeGeometry(), plumeMat);
      const pXZ = Math.max(6.5, Math.min(12.5, Math.min(fp.hx, fp.hz) * 1.15));
      const pH = Math.max(14, Math.min(24, h * 1.1 + 8));
      pm.position.set(px, roofY + 1.0, pz);
      pm.scale.set(pXZ, pH, pXZ);
      pm.renderOrder = 8;
      group.add(pm);
      plumes.push({ mesh: pm, baseY: roofY + 0.8, phase: fi * 1.9 + pi * 2.8 });
    }
  }

  return {
    group,
    update(t: number) {
      roofGlowMat.opacity = 0.38 + 0.14 * Math.sin(t * 7.2);
      for (const f of flames) {
        const flick = 0.82 + 0.24 * Math.sin(t * 10.5 + f.phase) + 0.10 * Math.sin(t * 17.8 + f.phase * 1.6);
        f.mesh.scale.y = f.baseH * flick;
      }
      for (const p of plumes) {
        const cyc = (t * 0.28 + p.phase) % 1;
        p.mesh.position.y = p.baseY + cyc * 4.5;
        p.mesh.rotation.y = t * 0.18 + p.phase;
      }
    },
    dispose() {
      const seenMat = new Set<THREE.Material>();
      for (const d of disposables) {
        if (d.geo && !d.geo.userData?.shared) d.geo.dispose();
        if (!seenMat.has(d.mat)) {
          seenMat.add(d.mat);
          d.mat.dispose();
        }
      }
    },
  };
}
