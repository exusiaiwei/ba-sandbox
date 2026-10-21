// 高程场：高度采样、射线拾取、通视。坐标单位米，x 向东，y 向南（原点地图左上角）。
import type { MapData } from "./maps";

export const WATER = 1, FOREST = 2, BUILDING = 4;
/** 通视里林地按多高算（米） */
export const FOREST_HEIGHT = 15;
/** 观察者/目标两端多少米内的林地、建筑不算遮挡（单位本身就在林子或房子边上） */
export const END_CLEARANCE = 40;

export interface LosResult {
  visible: boolean;
  /** 第一个遮挡点离起点的距离（米） */
  blockedAt: number | null;
  blockedBy: "地形" | "林地" | "建筑" | null;
}

export class HeightField {
  readonly W: number;
  readonly H: number;
  readonly w: number;
  readonly h: number;
  readonly px: number;
  private lcw: number;
  private lch: number;
  private lcpx: number;
  /** 渲染网格的采样间隔（米），标注贴地用同一套网格，避免浮空或钻地 */
  meshStep = 1;
  meshW = 1;
  meshH = 1;
  private mesh: Float32Array = new Float32Array(1);

  constructor(readonly data: MapData) {
    const { info } = data;
    [this.W, this.H] = info.size;
    this.w = info.height.w;
    this.h = info.height.h;
    this.px = info.height.px;
    this.lcw = info.landcover.w;
    this.lch = info.landcover.h;
    this.lcpx = info.landcover.px;
  }

  /** 双线性插值地面（视线）高度 */
  ground(x: number, y: number): number {
    const fx = Math.min(Math.max(x / this.px - 0.5, 0), this.w - 1.001);
    const fy = Math.min(Math.max(y / this.px - 0.5, 0), this.h - 1.001);
    const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy;
    const H = this.data.height, i = iy * this.w + ix;
    return (H[i] * (1 - ax) + H[i + 1] * ax) * (1 - ay) + (H[i + this.w] * (1 - ax) + H[i + this.w + 1] * ax) * ay;
  }

  building(x: number, y: number): number {
    const ix = Math.min(Math.max((x / this.px) | 0, 0), this.w - 1);
    const iy = Math.min(Math.max((y / this.px) | 0, 0), this.h - 1);
    return this.data.building[iy * this.w + ix];
  }

  cover(x: number, y: number): number {
    const ix = Math.min(Math.max((x / this.lcpx) | 0, 0), this.lcw - 1);
    const iy = Math.min(Math.max((y / this.lcpx) | 0, 0), this.lch - 1);
    return this.data.landcover[iy * this.lcw + ix];
  }

  inside(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x <= this.W && y <= this.H;
  }

  /** 建渲染网格：每边最多 maxSeg 段，返回顶点高度（行优先） */
  buildMesh(maxSeg: number): Float32Array {
    this.meshStep = Math.max(this.W, this.H) / maxSeg;
    this.meshW = Math.round(this.W / this.meshStep) + 1;
    this.meshH = Math.round(this.H / this.meshStep) + 1;
    const m = new Float32Array(this.meshW * this.meshH);
    const sx = this.W / (this.meshW - 1), sy = this.H / (this.meshH - 1);
    for (let j = 0; j < this.meshH; j++)
      for (let i = 0; i < this.meshW; i++) m[j * this.meshW + i] = this.ground(i * sx, j * sy);
    this.mesh = m;
    return m;
  }

  /** 按渲染网格三角面插值的高度（标注贴地用） */
  meshHeight(x: number, y: number): number {
    const sx = this.W / (this.meshW - 1), sy = this.H / (this.meshH - 1);
    const fx = Math.min(Math.max(x / sx, 0), this.meshW - 1.001);
    const fy = Math.min(Math.max(y / sy, 0), this.meshH - 1.001);
    const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy;
    const m = this.mesh, i = iy * this.meshW + ix;
    return (m[i] * (1 - ax) + m[i + 1] * ax) * (1 - ay) + (m[i + this.meshW] * (1 - ax) + m[i + this.meshW + 1] * ax) * ay;
  }

  /**
   * 射线与地形求交（世界坐标：X = x，Y = 高度 × exag，Z = y）。
   * 先按半个像素步进找到穿入点，再二分细化。
   */
  raycast(o: [number, number, number], d: [number, number, number], exag: number): [number, number] | null {
    const step = this.px * 0.75;
    const maxT = 4 * Math.max(this.W, this.H) + Math.abs(o[1]) * 4;
    let prevT = 0;
    // 跳到地图范围（加余量）以内再开始步进
    for (let t = 0; t < maxT; t += step) {
      const x = o[0] + d[0] * t, z = o[2] + d[2] * t, y = o[1] + d[1] * t;
      if (!this.inside(x, z)) {
        // 已经离开地图且越走越远就放弃
        if (t > 0 && d[1] >= 0) return null;
        prevT = t;
        continue;
      }
      if (y <= this.ground(x, z) * exag) {
        let a = prevT, b = t;
        for (let k = 0; k < 20; k++) {
          const m = (a + b) / 2;
          const mx = o[0] + d[0] * m, mz = o[2] + d[2] * m;
          if (o[1] + d[1] * m <= this.ground(mx, mz) * exag) b = m;
          else a = m;
        }
        return [o[0] + d[0] * b, o[2] + d[2] * b];
      }
      prevT = t;
    }
    return null;
  }

  /**
   * 视野范围：从 p 向 rays 个方向扫描到半径 R，每条射线记录沿途最大仰角。
   * 某点可见 = 该点离地 targetH 的目标仰角不低于此前所有遮挡（地形、离观察者 40 m 外的林地和建筑）。
   * 返回按（射线, 环）排列的可见标记，环间距 ringStep；用于贴地网格的顶点透明度。
   */
  viewshed(p: [number, number], eye: number, R: number, rays = 360, targetH = 2): { rings: number; ringStep: number; vis: Uint8Array } {
    const ringStep = Math.max(this.px * 2, R / 300);
    const rings = Math.ceil(R / ringStep);
    const vis = new Uint8Array(rays * (rings + 1));
    const z0 = this.ground(p[0], p[1]) + eye;
    const sub = Math.max(1, Math.round(ringStep / this.px));
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
      let maxSlope = -Infinity;
      vis[i * (rings + 1)] = 1;
      for (let k = 1; k <= rings; k++) {
        let seen = 0;
        for (let s = 1; s <= sub; s++) {
          const d = (k - 1 + s / sub) * ringStep;
          const x = p[0] + dx * d, y = p[1] + dy * d;
          if (!this.inside(x, y)) break;
          const g = this.ground(x, y);
          const st = (g + targetH - z0) / d;
          if (s === sub && st >= maxSlope) seen = 1;
          let top = g;
          if (d > END_CLEARANCE) {
            const b = this.building(x, y);
            if (b > 0) top = g + b;
            else if (this.cover(x, y) === FOREST) top = g + FOREST_HEIGHT;
          }
          const so = (top - z0) / d;
          if (so > maxSlope) maxSlope = so;
        }
        vis[i * (rings + 1) + k] = seen;
      }
    }
    return { rings, ringStep, vis };
  }

  /**
   * 对空遮蔽（圆锥模型）：从 p 处离地 eye 米的雷达/光学向 rays 个方向扫描到 R，
   * 每个方向上越过此前最高的遮挡物形成一条"遮蔽线"，线以下是盲区、以上全可见。
   * 返回每个（射线, 环）位置"目标至少要离地多高才能被看到"（米）：0 = 贴地也可见。
   * forest = 林地（按 FOREST_HEIGHT）是否算遮挡；建筑和地形总是算。离雷达 END_CLEARANCE 内的林地和建筑不算。
   */
  airShadow(p: [number, number], eye: number, R: number, rays = 360, forest = true, step?: number): { rings: number; ringStep: number; need: Float32Array } {
    const ringStep = step ?? Math.max(this.px * 2, R / 300);
    const rings = Math.ceil(R / ringStep);
    const need = new Float32Array(rays * (rings + 1)).fill(Infinity);
    const z0 = this.ground(p[0], p[1]) + eye;
    const sub = Math.max(1, Math.round(ringStep / this.px));
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a);
      let maxSlope = -Infinity;
      need[i * (rings + 1)] = 0;
      for (let k = 1; k <= rings; k++) {
        for (let s = 1; s <= sub; s++) {
          const d = (k - 1 + s / sub) * ringStep;
          const x = p[0] + dx * d, y = p[1] + dy * d;
          if (!this.inside(x, y)) break;
          const g = this.ground(x, y);
          // 先算这个位置的最低可见高度（只受它之前的遮挡物影响），再把它自己的遮挡物计入
          if (s === sub) need[i * (rings + 1) + k] = Math.max(0, z0 + maxSlope * d - g);
          let top = g;
          if (d > END_CLEARANCE) {
            const b = this.building(x, y);
            if (b > 0) top = g + b;
            else if (forest && this.cover(x, y) === FOREST) top = g + FOREST_HEIGHT;
          }
          const so = (top - z0) / d;
          if (so > maxSlope) maxSlope = so;
        }
      }
    }
    return { rings, ringStep, need };
  }

  /** 两点通视：eyeA/eyeB 为离地高度（米） */
  lineOfSight(a: [number, number], b: [number, number], eyeA = 2, eyeB = 2): LosResult {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const dist = Math.hypot(dx, dy);
    const za = this.ground(a[0], a[1]) + eyeA, zb = this.ground(b[0], b[1]) + eyeB;
    const n = Math.max(2, Math.ceil(dist / this.px));
    for (let k = 1; k < n; k++) {
      const t = k / n, x = a[0] + dx * t, y = a[1] + dy * t, s = dist * t;
      const ray = za + (zb - za) * t;
      const g = this.ground(x, y);
      if (g > ray) return { visible: false, blockedAt: s, blockedBy: "地形" };
      if (s < END_CLEARANCE || dist - s < END_CLEARANCE) continue;
      const bh = this.building(x, y);
      if (bh > 0 && g + bh > ray) return { visible: false, blockedAt: s, blockedBy: "建筑" };
      if (this.cover(x, y) === FOREST && g + FOREST_HEIGHT > ray) return { visible: false, blockedAt: s, blockedBy: "林地" };
    }
    return { visible: true, blockedAt: null, blockedBy: null };
  }
}
