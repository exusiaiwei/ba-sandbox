// 实景层：建筑体块和低多边形树。数据来自游戏的摆放表，外形只用包围盒和简单几何体，不用游戏模型。
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { HeightField } from "./heightfield";
import type { MapInfo } from "./maps";

export interface BuildingType {
  name: string;
  cls: string;
  /** 体块：中心 xyz、半尺寸 xyz（预制体局部坐标，已换算到沙盘坐标系） */
  boxes: number[][];
}
export interface TreeType {
  name: string;
  height: number;
  radius: number;
  kind: "broadleaf" | "birch" | "conifer" | "bush";
  fall: boolean;
}

/** 楼体颜色（sRGB）：墙、屋顶 */
const BUILDING_COLORS: Record<string, [string, string]> = {
  brick: ["#a8705a", "#5d4a43"],
  panel: ["#c9c4b8", "#6d6d6a"],
  commercial: ["#d6cdb8", "#77736b"],
  industrial: ["#9a9d9b", "#5b6266"],
  military: ["#8f957d", "#555a4c"],
  farm: ["#9e6f4c", "#6b4f3e"],
  village: ["#d9c9a4", "#8a4a3a"],
  church: ["#e6e1d6", "#5f7a72"],
  misc: ["#b6afa2", "#6a6660"],
};

const TREE_COLORS: Record<string, string> = {
  broadleaf: "#4f6f33",
  birch: "#7c9a45",
  conifer: "#2f4c2c",
  bush: "#5b7a3a",
};
const FALL_COLORS = ["#b5752c", "#c79a35", "#8f5a2a", "#a3842f"];

/** 区块边长（米）：每块每种树一个 InstancedMesh，视锥剔除按块进行 */
const CHUNK = 1500;

function rand(i: number) {
  // 确定性的伪随机，同一棵树每次颜色一样
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function treeGeometry(kind: TreeType["kind"]): THREE.BufferGeometry {
  // 局部坐标：x/z 以冠幅半径为 1，y 以树高为 1；顶点色白色是树冠（实例色着色），深色是树干
  const paint = (g: THREE.BufferGeometry, c: THREE.Color) => {
    const n = g.getAttribute("position").count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(a, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(a, 3));
    return g.index ? g.toNonIndexed() : g; // 合并要求同为非索引几何
  };
  const crownC = new THREE.Color(1, 1, 1), trunkC = new THREE.Color(0.35, 0.3, 0.26);
  const trunk = (h: number, r: number) => paint(new THREE.CylinderGeometry(r * 0.7, r, h, 5, 1).translate(0, h / 2, 0), trunkC);
  let crown: THREE.BufferGeometry;
  switch (kind) {
    case "conifer":
      crown = new THREE.ConeGeometry(1, 0.85, 7, 1).translate(0, 0.15 + 0.425, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.2, 0.08)])!;
    case "birch":
      crown = new THREE.IcosahedronGeometry(1, 0).scale(0.75, 0.38, 0.75).translate(0, 0.6, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.35, 0.06)])!;
    case "bush":
      crown = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.5, 1).translate(0, 0.45, 0);
      return paint(crown, crownC);
    default:
      crown = new THREE.IcosahedronGeometry(1, 0).scale(1, 0.4, 1).translate(0, 0.6, 0);
      return mergeGeometries([paint(crown, crownC), trunk(0.3, 0.09)])!;
  }
}

function buildingMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
  // 朝上的面用屋顶色：屋顶色放在实例属性 roofColor 里
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 roofColor;\nvarying vec3 vRoof;\nvarying float vUp;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvRoof = roofColor;\nvUp = objectNormal.y;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRoof;\nvarying float vUp;")
      .replace("#include <color_fragment>", "#include <color_fragment>\nif (vUp > 0.5) diffuseColor.rgb = vRoof;");
  };
  return m;
}

export class Scenery {
  readonly group = new THREE.Group();
  private buildings: { mesh: THREE.InstancedMesh; src: Float32Array; types: BuildingType[] } | null = null;
  private trees: { meshes: THREE.InstancedMesh[]; slots: { mesh: THREE.InstancedMesh; idx: Int32Array }[] } | null = null;
  private treeData: { x: Float32Array; y: Float32Array; w: Float32Array; h: Float32Array; t: Uint8Array; types: TreeType[] } | null = null;
  private hf: HeightField | null = null;
  private exag = 1;

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    this.group.clear();
    this.buildings = null;
    this.trees = null;
    this.treeData = null;
  }

  async load(info: MapInfo, hf: HeightField, base: string, exag: number) {
    this.dispose();
    this.hf = hf;
    this.exag = exag;
    const jobs: Promise<void>[] = [];
    if (info.buildings?.count)
      jobs.push(fetch(`${base}buildings.bin`).then((r) => r.arrayBuffer()).then((b) => this.makeBuildings(new Float32Array(b), info.buildings!.types)));
    if (info.trees?.count)
      jobs.push(fetch(`${base}trees.bin`).then((r) => r.arrayBuffer()).then((b) => this.makeTrees(b, info, info.trees!.types)));
    await Promise.all(jobs);
  }

  setVisible(buildings: boolean, trees: boolean) {
    if (this.buildings) this.buildings.mesh.visible = buildings;
    this.showTrees = trees;
    if (this.trees) for (const m of this.trees.meshes) m.visible = trees;
  }

  private showTrees = true;

  /** 按距离剔除树木区块：3D 看离相机的距离，2D 看缩放程度（每像素多少米） */
  update(cam: THREE.Vector3, mode: "2d" | "3d", mpp: number) {
    if (!this.trees) return;
    for (const m of this.trees.meshes) {
      if (!this.showTrees) { m.visible = false; continue; }
      const bush = m.userData.kind === "bush";
      if (mode === "2d") m.visible = mpp < (bush ? 2.5 : 9);
      else {
        const s = m.boundingSphere!;
        const d = s.center.distanceTo(cam) - s.radius;
        m.visible = d < (bush ? 2500 : 9000);
      }
    }
  }

  setShadows(on: boolean) {
    if (this.buildings) {
      this.buildings.mesh.castShadow = on;
      this.buildings.mesh.receiveShadow = on;
    }
    if (this.trees) for (const m of this.trees.meshes) m.castShadow = on;
  }

  setExag(v: number) {
    this.exag = v;
    if (this.buildings) this.layoutBuildings();
    if (this.trees) this.layoutTrees();
  }

  /**
   * 找离 (x, y) 最近的建筑体块：点到体块轮廓（考虑朝向）的距离不超过 R 米就算。
   * 返回该体块的中心和楼顶高度；步兵"进楼"吸附用。
   */
  findBuilding(x: number, y: number, R: number): { x: number; y: number; top: number; dist: number } | null {
    if (!this.buildings) return null;
    const { src, types } = this.buildings;
    let best: { x: number; y: number; top: number; dist: number } | null = null;
    let hit = -1;
    for (let i = 0; i < src.length; i += 8) {
      const px = src[i], pz = src[i + 1];
      if (Math.abs(px - x) > 300 || Math.abs(pz - y) > 300) continue;
      const t = types[src[i + 7]];
      if (!t) continue;
      const yaw = src[i + 3], c = Math.cos(yaw), s = Math.sin(yaw);
      const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
      for (const [cx, cy, cz, hx, hy, hz] of t.boxes) {
        if (hy * sy < 1.5) continue; // 太矮的（围墙、棚子）不算
        const wx = px + c * sx * cx + s * sz * cz, wz = pz - s * sx * cx + c * sz * cz;
        // 世界 → 体块局部（旋转矩阵的逆）
        const dx = x - wx, dz = y - wz;
        const lx = dx * c - dz * s, lz = dx * s + dz * c;
        const d = Math.hypot(Math.max(Math.abs(lx) - hx * sx, 0), Math.max(Math.abs(lz) - hz * sz, 0));
        if (d <= R && (!best || d < best.dist)) {
          best = { x: wx, y: wz, top: src[i + 2] + sy * (cy + hy), dist: d };
          hit = i;
        }
      }
    }
    if (!best || hit < 0) return best;
    // 一栋楼由多个体块组成（裙楼 + 塔楼），步兵站到这栋楼最高的那块顶上
    const t = types[src[hit + 7]], yaw = src[hit + 3], c = Math.cos(yaw), s = Math.sin(yaw);
    const sx = src[hit + 4], sy = src[hit + 5], sz = src[hit + 6];
    for (const [cx, cy, cz, , hy] of t.boxes) {
      const top = src[hit + 2] + sy * (cy + hy);
      if (top > best.top) best = { ...best, top, x: src[hit] + c * sx * cx + s * sz * cz, y: src[hit + 1] - s * sx * cx + c * sz * cz };
    }
    return best;
  }

  // ---------- 建筑 ----------

  private makeBuildings(src: Float32Array, types: BuildingType[]) {
    let n = 0;
    for (let i = 0; i < src.length; i += 8) n += types[src[i + 7]]?.boxes.length ?? 0;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const wall = new Float32Array(n * 3), roof = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0, k = 0; i < src.length; i += 8) {
      const t = types[src[i + 7]];
      if (!t) continue;
      const [w, r] = BUILDING_COLORS[t.cls] ?? BUILDING_COLORS.misc;
      const j = rand(i) * 0.16 - 0.08;
      for (let b = 0; b < t.boxes.length; b++, k++) {
        c.set(w).offsetHSL(0, 0, j);
        c.toArray(wall, k * 3);
        c.set(r).offsetHSL(0, 0, j * 0.6);
        c.toArray(roof, k * 3);
      }
    }
    geo.setAttribute("roofColor", new THREE.InstancedBufferAttribute(roof, 3));
    const mesh = new THREE.InstancedMesh(geo, buildingMaterial(), n);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(wall, 3);
    mesh.castShadow = mesh.receiveShadow = true;
    this.buildings = { mesh, src, types };
    this.layoutBuildings();
    this.group.add(mesh);
  }

  private layoutBuildings() {
    const { mesh, src, types } = this.buildings!;
    const a = mesh.instanceMatrix.array as Float32Array;
    const e = this.exag;
    let k = 0;
    for (let i = 0; i < src.length; i += 8) {
      const t = types[src[i + 7]];
      if (!t) continue;
      const x = src[i], z = src[i + 1], y = src[i + 2] * e - 0.5, yaw = src[i + 3];
      const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
      const c = Math.cos(yaw), s = Math.sin(yaw);
      for (const [cx, cy, cz, hx, hy, hz] of t.boxes) {
        const o = k++ * 16;
        const ax = sx * 2 * hx, ay = sy * 2 * hy, az = sz * 2 * hz;
        a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
        a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
        a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
        a[o + 12] = x + c * sx * cx + s * sz * cz;
        a[o + 13] = y + sy * cy; // 只抬高底部，楼高不随垂直夸张拉伸
        a[o + 14] = z - s * sx * cx + c * sz * cz;
        a[o + 15] = 1;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
  }

  // ---------- 树 ----------

  private makeTrees(buf: ArrayBuffer, info: MapInfo, types: TreeType[]) {
    const n = buf.byteLength / 8;
    const u16 = new Uint16Array(buf), u8 = new Uint8Array(buf);
    const [W, H] = info.size;
    const x = new Float32Array(n), y = new Float32Array(n), w = new Float32Array(n), h = new Float32Array(n), t = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = (u16[i * 4] / 65535) * W;
      y[i] = (u16[i * 4 + 1] / 65535) * H;
      w[i] = u8[i * 8 + 4] / 100;
      h[i] = u8[i * 8 + 5] / 100;
      t[i] = u8[i * 8 + 6];
    }
    this.treeData = { x, y, w, h, t, types };

    // 按（区块, 形状）分组
    const geos = new Map<string, THREE.BufferGeometry>();
    const groups = new Map<string, number[]>();
    const cw = Math.ceil(W / CHUNK);
    for (let i = 0; i < n; i++) {
      const kind = types[t[i]]?.kind ?? "broadleaf";
      const ck = Math.floor(Math.max(0, x[i]) / CHUNK) + Math.floor(Math.max(0, y[i]) / CHUNK) * cw;
      const key = `${ck}:${kind}`;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(i);
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, flatShading: true });
    const meshes: THREE.InstancedMesh[] = [], slots: { mesh: THREE.InstancedMesh; idx: Int32Array }[] = [];
    const c = new THREE.Color();
    for (const [key, list] of groups) {
      const kind = key.split(":")[1] as TreeType["kind"];
      if (!geos.has(kind)) geos.set(kind, treeGeometry(kind));
      const mesh = new THREE.InstancedMesh(geos.get(kind)!, mat, list.length);
      mesh.userData.kind = kind;
      const col = new Float32Array(list.length * 3);
      list.forEach((i, k) => {
        const tt = types[t[i]];
        if (tt?.fall && rand(i * 7) < 0.4) c.set(FALL_COLORS[Math.floor(rand(i * 3) * FALL_COLORS.length)]);
        else c.set(TREE_COLORS[kind]);
        c.offsetHSL((rand(i) - 0.5) * 0.04, (rand(i * 5) - 0.5) * 0.15, (rand(i * 11) - 0.5) * 0.12);
        c.toArray(col, k * 3);
      });
      mesh.instanceColor = new THREE.InstancedBufferAttribute(col, 3);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      meshes.push(mesh);
      slots.push({ mesh, idx: Int32Array.from(list) });
      this.group.add(mesh);
    }
    this.trees = { meshes, slots };
    this.layoutTrees();
  }

  private layoutTrees() {
    const d = this.treeData!, hf = this.hf!, e = this.exag;
    for (const { mesh, idx } of this.trees!.slots) {
      const a = mesh.instanceMatrix.array as Float32Array;
      for (let k = 0; k < idx.length; k++) {
        const i = idx[k], tt = d.types[d.t[i]];
        const r = (tt?.radius ?? 5) * d.w[i], hh = (tt?.height ?? 15) * d.h[i];
        const yaw = rand(i * 13) * Math.PI * 2, c = Math.cos(yaw), s = Math.sin(yaw);
        const o = k * 16;
        a[o] = c * r; a[o + 1] = 0; a[o + 2] = -s * r; a[o + 3] = 0;
        a[o + 4] = 0; a[o + 5] = hh; a[o + 6] = 0; a[o + 7] = 0;
        a[o + 8] = s * r; a[o + 9] = 0; a[o + 10] = c * r; a[o + 11] = 0;
        a[o + 12] = d.x[i]; a[o + 13] = hf.meshHeight(d.x[i], d.y[i]) * e - 0.3; a[o + 14] = d.y[i]; a[o + 15] = 1;
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
    }
  }
}
