// 实景层：建筑体块（含油罐/气罐/冷却塔/集装箱等不可进人构筑物与可交互废墟）和低多边形树。
// 数据来自游戏的摆放表，外形只用包围盒和简单几何体，不用游戏模型。
import * as THREE from "three";
import { PackArt } from "./scene-art/pack";
import { getAppearance } from "./appearance";
import type { HeightField } from "./heightfield";
import { scenicStructures, siteStructures } from "./scene-art/structures";
import { createTreeArt } from "./scene-art/vegetation";
import { facadeStyle, wallBase, FACADE_VERTEX, FACADE_FRAG } from "./facade";
import type { Layers } from "./view";
import { loadMapBuffer, type MapInfo, type MapSource, type TreeType } from "./maps";
import { BuildingIndex, garrisonHeights, readBuildings, type BuildingOptions, type BuildingHit, type BuildingShape } from "./buildings.ts";
import type { Mark } from "./scene-contract.ts";
export type { BuildingHit, BuildingShape, BuildingType } from "./buildings.ts";
export type { TreeType } from "./maps.ts";

/** 楼体颜色（sRGB）：墙、原屋顶、日间沙盘屋顶 */
const BUILDING_COLORS: Record<string, [string, string, string]> = {
  brick: ["#a8705a", "#5d4a43", "#e5b696"],
  panel: ["#c9c4b8", "#6d6d6a", "#f3ecdc"],
  commercial: ["#d6cdb8", "#77736b", "#e5dcc5"],
  industrial: ["#9a9d9b", "#5b6266", "#c9d4db"],
  silo: ["#cfd5da", "#939ca3", "#e2e6e9"],
  container: ["#5c768a", "#43596b", "#94a9bb"],
  military: ["#8f957d", "#555a4c", "#c6c6b7"],
  farm: ["#9e6f4c", "#6b4f3e", "#d5aa83"],
  village: ["#d9c9a4", "#8a4a3a", "#e29770"],
  church: ["#e6e1d6", "#5f7a72", "#acc6c4"],
  misc: ["#b6afa2", "#6a6660", "#d8cebc"],
};

const RUBBLE_WALL = new THREE.Color("#49423c");
const RUBBLE_ROOF = new THREE.Color("#332e29");
const RUIN_WALL = new THREE.Color("#5a534c");
const RUIN_ROOF = new THREE.Color("#38332e");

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
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

type RenderShape = BuildingShape | "tower";
function shapeGeometry(shape: RenderShape): THREE.BufferGeometry {
  if (shape === "tower") {
    // 宽底、收腰、内凹塔口。低模剖面沿遮挡图中的同心等高线收窄。
    const profile = [[.50, -.5], [.50, -.43], [.49, -.41], [.46, -.19], [.40, .1],
      [.32, .33], [.29, .45], [.30, .47], [.30, .5], [.26, .5], [.26, .43], [.31, .18], [0, .18]];
    const geo = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 24).toNonIndexed();
    geo.computeVertexNormals();
    return geo;
  }
  if (shape === "cyl") return new THREE.CylinderGeometry(0.5, 0.5, 1, 18);
  if (shape === "sphere") return new THREE.SphereGeometry(0.5, 16, 12);
  return new THREE.BoxGeometry(1, 1, 1);
}

function buildingMaterial(brief: THREE.IUniform<boolean>, terrain: THREE.IUniform<boolean>): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
  // 日间 3D 单独使用浅色屋顶。废墟的 dayRoof 为零，保留原本的熏黑色。
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uBrief = brief;
    sh.uniforms.uTerrain = terrain;
    const varyings = "varying vec3 vRoof; varying float vUp, vFill; varying vec2 vFaceUV; flat varying vec4 vFace;";
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec3 roofColor, dayRoof;
        attribute vec2 facade;
        uniform bool uTerrain;
        ${varyings}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        bool day = uTerrain && !isOrthographic && dayRoof.r > 0.0;
        ${FACADE_VERTEX}
        vRoof = day ? dayRoof : roofColor;
        #ifdef HOLLOW_TOP
          if (position.y < .25) vRoof *= .065;
        #endif
        vUp = objectNormal.y;
        // 天光补在东侧立面，靠墙脚渐暗。方向固定在世界坐标，转镜头时不会跑动。
        vec3 wall = transformDirectionByInverseViewMatrix(transformedNormal, viewMatrix);
        float sky = .025 + .155 * max(0., wall.x);
        vFill = day ? sky * (1. - abs(vUp)) * (.85 + .48 * position.y) : 0.;`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform bool uBrief;
        ${varyings}
        ${FACADE_FRAG}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        diffuseColor.rgb = miniatureFinish(vUp > 0.5 ? vRoof : diffuseColor.rgb);
        if (uBrief) diffuseColor.rgb = (vUp > 0.5 ? vec3(.105,.156,.218) : vec3(.042,.069,.101)) * (.68 + .75 * diffuseColor.g);`)
      .replace("#include <opaque_fragment>", `
        outgoingLight += vFill * diffuseColor.rgb * vec3(.88,.96,1.);
        #include <opaque_fragment>`);
  };
  return m;
}

interface RuinPart {
  mesh: THREE.InstancedMesh;
  slot: number;
  topHeight: number;
  topCenter: number;
  ruinHeight: number;
  ruinCenter: number;
  blend: number;
}

interface ShapeBucket {
  shape: RenderShape;
  mesh: THREE.InstancedMesh;
  baseWall: Float32Array;
  baseRoof: Float32Array;
  baseDayRoof: Float32Array;
  dayRoof: THREE.InstancedBufferAttribute;
  wallAttr: THREE.InstancedBufferAttribute;
  roofAttr: THREE.InstancedBufferAttribute;
  bIdx: Int32Array;
  boxIdx: Uint16Array;
}

/** 只读取地图资源。调用者可在所有地图数据就绪后一次切换，也可以留存待回放结束时复用。 */
export async function loadScenery(info: MapInfo, signal?: AbortSignal, source?: MapSource) {
  signal?.throwIfAborted();
  const read = async (file: string, bytes: number) => {
    const buf = await loadMapBuffer(info.slug, file, signal, source);
    if (buf.byteLength !== bytes) throw new Error(`${file} 与地图清单不匹配`);
    return buf;
  };
  const [buildings, trees] = await Promise.all([
    info.buildings?.count ? read("buildings.bin", info.buildings.count * 32) : null,
    info.trees?.count ? read("trees.bin", info.trees.count * 8) : null,
  ]);
  signal?.throwIfAborted();
  return { buildings, trees, structures: source?.mapRoot === undefined ? siteStructures(info.slug) : undefined };
}

export class Scenery {
  readonly group = new THREE.Group();
  private buildings: { buckets: ShapeBucket[]; index: BuildingIndex; art: BuildingIndex["data"] } | null = null;
  private trees: { meshes: THREE.InstancedMesh[]; slots: { mesh: THREE.InstancedMesh; idx: Int32Array }[] } | null = null;
  private treeArt?: ReturnType<typeof createTreeArt>;
  private treeData: { x: Float32Array; y: Float32Array; w: Float32Array; h: Float32Array; t: Uint8Array; types: TreeType[] } | null = null;
  private hf: HeightField | null = null;
  private exag = 1;
  private ruins = new Map<number, RuinPart[]>();
  private brief = { value: false };
  private terrain = { value: true };
  private showBuildings = true;
  private showTrees = true;
  private castShadows = true;
  private pending?: AbortController;
  private art?: PackArt;
  private details?: readonly Pick<ShapeBucket, "mesh" | "bIdx">[];

  constructor(scene: THREE.Scene, private refresh = () => {}) {
    scene.add(this.group);
  }

  dispose() {
    this.pending?.abort();
    this.pending = undefined;
    this.hf = null;
    this.details = undefined;
    this.art?.dispose();
    this.art = undefined;
    this.ruins.clear();
    const materials = new Set<THREE.Material>();
    for (const { mesh } of this.buildings?.buckets ?? []) {
      mesh.geometry.dispose();
      mesh.dispose();
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(mat);
    }
    for (const mat of materials) mat.dispose();
    for (const mesh of this.trees?.meshes ?? []) mesh.dispose();
    this.treeArt?.dispose();
    this.treeArt = undefined;
    this.group.clear();
    this.buildings = null;
    this.trees = null;
    this.treeData = null;
  }

  async load(info: MapInfo, hf: HeightField, exag: number, signal?: AbortSignal, source?: MapSource) {
    signal?.throwIfAborted();
    this.pending?.abort();
    const request = this.pending = new AbortController();
    try {
      const data = await loadScenery(info, signal ? AbortSignal.any([signal, request.signal]) : request.signal, source);
      if (request.signal.aborted) return;
      signal?.throwIfAborted();
      this.pending = undefined;
      this.install(info, hf, exag, data);
    } catch (error) {
      if (!request.signal.aborted) throw error;
    } finally {
      if (this.pending === request) this.pending = undefined;
    }
  }

  /** 原始缓冲区只读，建筑损坏和树木布局属于当前场景。 */
  install(info: MapInfo, hf: HeightField, exag: number, data: Awaited<ReturnType<typeof loadScenery>>) {
    this.dispose();
    this.hf = hf;
    this.exag = exag;
    if (data.buildings) this.makeBuildings(new BuildingIndex(readBuildings(info, data.buildings), hf), data.structures);
    if (data.trees) this.makeTrees(data.trees, info, info.trees!.types);
    if (hf.data?.pack?.decor) {
      this.art = new PackArt(hf.data.pack.decor, this.refresh);
      this.art.layout(exag, i => this.isDestroyed(i));
      this.art.layers(this.showBuildings, this.showTrees, this.castShadows);
      this.setBuildingDetails(this.art.details);
      this.group.add(this.art.root);
    }
  }

  setVisible(buildings: boolean, trees: boolean, base: Layers["base"]) {
    this.brief.value = base === "brief";
    this.terrain.value = base === "terrain";
    this.showBuildings = buildings;
    if (this.buildings) for (const b of this.buildings.buckets) b.mesh.visible = buildings;
    this.showTrees = trees;
    this.art?.layers(buildings, trees, this.castShadows);
    if (this.trees) for (const m of this.trees.meshes) m.visible = trees;
  }

  /** 按距离剔除树木区块：3D 看离相机的距离，2D 看缩放程度（每像素多少米） */
  update(cam: THREE.Vector3, mode: "2d" | "3d", mpp: number) {
    if (this.art) this.art.root.visible = mode === "3d" && this.terrain.value;
    if (!this.trees) return;
    for (const m of this.trees.meshes) {
      if (!this.showTrees) { m.visible = false; continue; }
      const bush = m.userData.kind === "bush";
      const shapes = this.treeArt!.shape(m.userData.kind);
      if (mode === "2d") {
        m.geometry = shapes.far;
        m.visible = mpp < (bush ? 2.5 : 9);
      }
      else {
        const s = m.boundingSphere!;
        const d = s.center.distanceTo(cam) - s.radius;
        m.visible = d < (bush ? 2500 : 9000);
        const near = this.terrain.value && mpp < 1.65 && d < 1450;
        m.geometry = near ? shapes.near : shapes.far;
      }
    }
  }

  setShadows(on: boolean) {
    this.castShadows = on;
    this.art?.layers(this.showBuildings, this.showTrees, on);
    if (this.buildings) {
      for (const b of this.buildings.buckets) {
        b.mesh.castShadow = on;
        b.mesh.receiveShadow = on;
      }
    }
    if (this.trees) for (const m of this.trees.meshes) m.castShadow = on;
  }

  setExag(v: number) {
    this.exag = v;
    this.art?.layout(v, i => this.isDestroyed(i));
    if (this.buildings) this.layoutBuildings();
    if (this.trees) this.layoutTrees();
  }

  /** 地图包中的屋面和立面沿用楼体编号。显隐和资源释放由挂载方管理。 */
  setBuildingDetails(details?: readonly Pick<ShapeBucket, "mesh" | "bIdx">[]) {
    this.details = details;
  }

  get hasBuildingDetails() {
    return this.showBuildings && this.terrain.value && !!this.details?.length;
  }

  isDestroyed(idx: number) {
    return this.buildings?.index.isDestroyed(idx) ?? false;
  }

  /** 装饰与楼体共用同一条射线、同一次按距离排序，避免点穿前景楼体。 */
  pickBuilding(camera: THREE.Camera, ndcX: number, ndcY: number): BuildingHit | null {
    if (!this.buildings || !this.showBuildings) return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    const { buckets, index } = this.buildings;
    const surfaces = this.hasBuildingDetails && camera instanceof THREE.PerspectiveCamera
      ? [...buckets, ...this.details!] : buckets;
    const hit = ray.intersectObjects(surfaces.map(b => b.mesh), false)[0];
    if (hit?.instanceId === undefined) return null;
    const bucket = surfaces.find(b => b.mesh === hit.object)!;
    return index.building(bucket.bIdx[hit.instanceId]);
  }

  /** 供历史帧创建独立的废墟索引，不触碰当前画面。 */
  get buildingData() { return this.buildings?.index.data; }

  hasBuilding(idx: number) {
    return this.buildings?.index.hasBuilding(idx) ?? false;
  }

  setDestroyed(indices: Iterable<number>) {
    const result = this.buildings?.index.setDestroyed(indices) ?? { changed: false, footprints: [], sig: "" };
    if (result.changed) {
      this.layoutBuildings();
      this.art?.layout(this.exag, i => this.isDestroyed(i), true);
    }
    return result;
  }

  isDestroyedAt(x: number, y: number) {
    return this.buildings?.index.isDestroyedAt(x, y) ?? false;
  }

  garrisonAt(x: number, y: number) {
    return this.buildings?.index.garrisonAt(x, y) ?? null;
  }

  garrisonEye(mark: Pick<Mark, "pts" | "roof">) {
    return garrisonHeights(this.buildings?.index, mark).eye;
  }

  standHeight(mark: Pick<Mark, "pts" | "roof">) {
    return garrisonHeights(this.buildings?.index, mark).standH;
  }

  findBuilding(x: number, y: number, radius: number, opts?: BuildingOptions) {
    return this.buildings?.index.findBuilding(x, y, radius, opts) ?? null;
  }

  // ---------- 建筑 ----------

  private makeBuildings(index: BuildingIndex, structures?: number[]) {
    const art = scenicStructures(index.data, structures);
    const { src, types, count } = art;
    const byShape: Record<RenderShape, { bIdx: number[]; boxIdx: number[] }> = {
      box: { bIdx: [], boxIdx: [] },
      cyl: { bIdx: [], boxIdx: [] },
      sphere: { bIdx: [], boxIdx: [] },
      tower: { bIdx: [], boxIdx: [] },
    };
    for (let bIdx = 0; bIdx < count; bIdx++) {
      const t = types[src[bIdx * 8 + 7]];
      if (!t) continue;
      const sh: RenderShape = bIdx >= index.data.count && t.shape === "cyl" && src[bIdx * 8 + 5] > 50
        ? "tower" : t.shape ?? "box";
      const list = byShape[sh];
      for (let b = 0; b < t.boxes.length; b++) {
        list.bIdx.push(bIdx);
        list.boxIdx.push(b);
      }
    }

    const buckets: ShapeBucket[] = [];
    const c = new THREE.Color();
    for (const shape of ["box", "cyl", "sphere", "tower"] as const) {
      const list = byShape[shape];
      const n = list.bIdx.length;
      if (n === 0) continue;
      const geo = shapeGeometry(shape);
      const styles = new Float32Array(n * 2);
      const baseWall = new Float32Array(n * 3), baseRoof = new Float32Array(n * 3);
      const baseDayRoof = new Float32Array(n * 3);
      const wall = new Float32Array(n * 3), roof = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) {
        const bIdx = list.bIdx[k];
        const t = types[src[bIdx * 8 + 7]];
        const i = bIdx * 8;
        styles[2 * k] = shape === "tower" ? 0 : facadeStyle(t.cls, shape, t.boxes, list.boxIdx[k], t.name);
        if (styles[2 * k]) {
          const ground = this.hf!.ground(src[i], src[i + 1]);
          styles[2 * k + 1] = wallBase(t.boxes, list.boxIdx[k], src[i + 5], ground - src[i + 2] + .5);
        }
        const [wHex, rHex, dayHex] = BUILDING_COLORS[t.cls] ?? BUILDING_COLORS.misc;
        const j = rand(bIdx * 8) * 0.16 - 0.08;
        c.set(wHex).offsetHSL(0, 0, j);
        c.toArray(baseWall, k * 3);
        c.toArray(wall, k * 3);
        c.set(rHex).offsetHSL(0, 0, j * 0.6);
        c.toArray(baseRoof, k * 3);
        c.toArray(roof, k * 3);
        c.set(dayHex).offsetHSL(0, 0, j * 0.5).toArray(baseDayRoof, k * 3);
      }
      const dayRoof = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      geo.setAttribute("facade", new THREE.InstancedBufferAttribute(styles, 2));
      geo.setAttribute("dayRoof", dayRoof);
      const roofAttr = new THREE.InstancedBufferAttribute(roof, 3);
      const wallAttr = new THREE.InstancedBufferAttribute(wall, 3);
      geo.setAttribute("roofColor", roofAttr);
      const material = buildingMaterial(this.brief, this.terrain);
      if (shape === "tower") material.defines = { ...material.defines, HOLLOW_TOP: 1 };
      const mesh = new THREE.InstancedMesh(geo, material, n);
      mesh.instanceColor = wallAttr;
      mesh.userData.building = true;
      mesh.castShadow = mesh.receiveShadow = this.castShadows;
      mesh.visible = this.showBuildings;
      this.group.add(mesh);
      buckets.push({
        shape, mesh, baseWall, baseRoof, baseDayRoof, dayRoof, wallAttr, roofAttr,
        bIdx: Int32Array.from(list.bIdx),
        boxIdx: Uint16Array.from(list.boxIdx),
      });
    }

    this.buildings = { buckets, index, art };
    this.layoutBuildings();
  }

  /** 物理楼高已在倒楼事件时刻更新。仅让画面中的楼体从原高度沉到废墟，回拖时也能恢复。 */
  settleRuins(events: readonly { idx: number; t: number }[], time: number) {
    if (!this.ruins.size) return;
    const active = new Map<number, number>();
    for (let i = events.length - 1; i >= 0; i--) {
      const age = time - events[i].t;
      if (age >= 760) break;
      if (age >= 0) active.set(events[i].idx, age / 760);
    }
    for (const [idx, parts] of this.ruins) {
      const t = active.get(idx) ?? 1;
      const blend = 1 - t * t * (3 - 2 * t);
      for (const part of parts) {
        if (part.blend === blend) continue;
        part.blend = blend;
        const attr = part.mesh.instanceMatrix;
        const at = part.slot * 16;
        attr.array[at + 5] = part.ruinHeight + (part.topHeight - part.ruinHeight) * blend;
        attr.array[at + 13] = part.ruinCenter + (part.topCenter - part.ruinCenter) * blend;
        attr.addUpdateRange(at, 16);
        attr.needsUpdate = true;
      }
    }
  }

  private layoutBuildings() {
    this.ruins.clear();
    const { buckets, index } = this.buildings!;
    const { src, types } = this.buildings!.art;
    const e = this.exag;
    const hf = this.hf!;
    const rubbleHeight = hf.rules.rubbleHeight;

    for (const bucket of buckets) {
      const { mesh, baseWall, baseRoof, baseDayRoof, dayRoof, wallAttr, roofAttr, bIdx, boxIdx } = bucket;
      const a = mesh.instanceMatrix.array as Float32Array;
      const wall = wallAttr.array as Float32Array;
      const roof = roofAttr.array as Float32Array;

      for (let k = 0; k < bIdx.length; k++) {
        const bi = bIdx[k];
        const i = bi * 8;
        const t = types[src[i + 7]];
        const [cx, cy, cz, hx, hy, hz] = t.boxes[boxIdx[k]];
        const x = src[i], z = src[i + 1], yaw = src[i + 3];
        const sx = src[i + 4], sy = src[i + 5], sz = src[i + 6];
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const wx = x + c * sx * cx + s * sz * cz;
        const wz = z - s * sx * cx + c * sz * cz;
        const o = k * 16;

        if (bi < index.data.count && index.isDestroyed(bi)) {
          dayRoof.setXYZ(k, 0, 0, 0);
          const m = index.metricsOf(bi);
          if (m.ruinH <= rubbleHeight) {
            const g = hf.ground(wx, wz);
            const ax = sx * 2 * hx * 1.04, az = sz * 2 * hz * 1.04;
            const ay = rubbleHeight + 0.6;
            a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
            a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
            a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
            a[o + 12] = wx;
            a[o + 13] = g * e + rubbleHeight - ay * 0.5;
            a[o + 14] = wz;
            a[o + 15] = 1;
            RUBBLE_WALL.toArray(wall, k * 3);
            RUBBLE_ROOF.toArray(roof, k * 3);
          } else {
            // 可进人残骸：按真实 _D 预制体残骸高度塌陷并熏黑，保留较矮壳体以真实体现残骸遮挡与观察点下降
            const g0 = hf.ground(x, z);
            const baseY = g0 * e + (src[i + 2] - g0) - 0.5;
            const vr = Math.max(0.15, Math.min(m.visualRuinH / Math.max(m.intactH, 1), 0.88));
            const ax = sx * 2 * hx * 1.02, ay = Math.max(1.2, sy * 2 * hy * vr), az = sz * 2 * hz * 1.02;
            a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
            a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
            a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
            a[o + 12] = wx;
            a[o + 13] = baseY + sy * cy * vr;
            a[o + 14] = wz;
            a[o + 15] = 1;
            RUIN_WALL.toArray(wall, k * 3);
            RUIN_ROOF.toArray(roof, k * 3);
          }
          let parts = this.ruins.get(bi);
          if (!parts) this.ruins.set(bi, parts = []);
          const g = hf.ground(x, z);
          parts.push({ mesh, slot: k, topHeight: sy * 2 * hy,
            topCenter: g * e + src[i + 2] - g - .5 + sy * cy,
            ruinHeight: a[o + 5], ruinCenter: a[o + 13], blend: 0 });
        } else {
          dayRoof.setXYZ(k, baseDayRoof[k * 3], baseDayRoof[k * 3 + 1], baseDayRoof[k * 3 + 2]);
          // 地面随垂直夸张抬升，建筑底部相对地面的偏移（如半埋油罐、楼顶烟囱）与楼高本身不拉伸
          const g0 = hf.ground(x, z);
          const baseY = g0 * e + (src[i + 2] - g0) - 0.5;
          const ax = sx * 2 * hx, ay = sy * 2 * hy, az = sz * 2 * hz;
          a[o] = c * ax; a[o + 1] = 0; a[o + 2] = -s * ax; a[o + 3] = 0;
          a[o + 4] = 0; a[o + 5] = ay; a[o + 6] = 0; a[o + 7] = 0;
          a[o + 8] = s * az; a[o + 9] = 0; a[o + 10] = c * az; a[o + 11] = 0;
          a[o + 12] = wx;
          a[o + 13] = baseY + sy * cy;
          a[o + 14] = wz;
          a[o + 15] = 1;
          wall[k * 3] = baseWall[k * 3]; wall[k * 3 + 1] = baseWall[k * 3 + 1]; wall[k * 3 + 2] = baseWall[k * 3 + 2];
          roof[k * 3] = baseRoof[k * 3]; roof[k * 3 + 1] = baseRoof[k * 3 + 1]; roof[k * 3 + 2] = baseRoof[k * 3 + 2];
        }
      }
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, a.length);
      mesh.instanceMatrix.needsUpdate = true;
      wallAttr.needsUpdate = true;
      roofAttr.needsUpdate = true;
      dayRoof.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
    }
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
    const art = this.treeArt = createTreeArt(getAppearance().vegetation, this.brief, this.terrain);
    const meshes: THREE.InstancedMesh[] = [], slots: { mesh: THREE.InstancedMesh; idx: Int32Array }[] = [];
    const c = new THREE.Color();
    for (const [key, list] of groups) {
      const kind = key.split(":")[1] as TreeType["kind"];
      const mesh = new THREE.InstancedMesh(art.shape(kind).far, art.material, list.length);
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
      mesh.castShadow = this.castShadows;
      mesh.receiveShadow = false;
      mesh.visible = this.showTrees;
      meshes.push(mesh);
      slots.push({ mesh, idx: Int32Array.from(list) });
      this.group.add(mesh);
    }
    this.trees = { meshes, slots };
    this.layoutTrees();
  }

  /** 重新绑定所有区块后才回收旧资源。保持实例、细节选择、显隐与场景索引。 */
  refreshVegetation() {
    const previous = this.treeArt;
    if (!previous || !this.trees) return;
    const next = createTreeArt(getAppearance().vegetation, this.brief, this.terrain);
    try {
      const meshes = this.trees.meshes;
      const geometries = meshes.map(mesh => {
        const kind = mesh.userData.kind;
        return mesh.geometry === previous.shape(kind).near ? next.shape(kind).near : next.shape(kind).far;
      });
      meshes.forEach((mesh, i) => {
        mesh.geometry = geometries[i];
        mesh.material = next.material;
        mesh.computeBoundingSphere();
        mesh.computeBoundingBox();
      });
    } catch (error) {
      next.dispose();
      throw error;
    }
    this.treeArt = next;
    previous.dispose();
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
