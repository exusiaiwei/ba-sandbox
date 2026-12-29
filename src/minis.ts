// 兵模：给每个单位标注摆一个写实模型（Sketchfab CC-BY，见 CREDITS.md），像桌游里的兵棋。
// 地面单位按车长 × scale（默认 3 倍，顶栏可调）摆在地上，脚下一个阵营色底座；直升机和飞机悬在低空/高空，下面一根垂线和地面影子；
// 步兵在建筑上（且开启楼顶观察）时站在楼顶。大小固定，不随镜头远近缩放；缩远后靠头顶的标牌辨认。
import { renderAsset } from "./render-assets";
import * as THREE from "three";
import { baseRingGeometry } from "./board/base-ring";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { HeightField } from "./heightfield";
import { altitudeOf } from "./units";
export { ALTITUDE, altitudeOf } from "./units";
import { COLORS } from "./mark-colors.ts";
import type { Mark } from "./scene-contract.ts";
import type { UnitCatalog, UnitDef } from "./units";
import type { View } from "./view";

/** 只读绘制姿态，不把逐帧状态写进规划标记。 */
export type MiniMark = Mark & { liveAltitude?: number; liveBank?: number; livePitch?: number };

interface ModelInfo {
  file: string;
  kind: "unit" | "prop";
  size: [number, number, number];
}

/** 单位 → 兵模：按国家、类型、角色选 */
export function modelKey(u: UnitDef): string {
  const n = u.nation === "us" ? "us" : "ru";
  if (u.type === "Infantry") return `inf_${n}`;
  if (u.type === "Helicopter") return `heli_${n}`;
  if (u.type === "Plane") return `jet_${n}`;
  const r = u.role ?? "";
  if (r === "Main Battle Tank") return `tank_${n}`;
  if (r === "IFV") return `ifv_${n}`;
  if (r === "APC/Transport") return `apc_${n}`;
  if (r === "Tank Destroyer") return `light_${n}`;
  if (u.cat === "Support") return `truck_${n}`;
  return `ifv_${n}`;
}

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
let envMap: THREE.Texture | null = null;
type ModelIndex = Record<string, ModelInfo>;
const indexes = new Map<string, Promise<ModelIndex>>();
const cache = new Map<string, Promise<THREE.Object3D | null>>();

export function loadIndex(root?: string): Promise<ModelIndex> {
  const url = renderAsset("models", "index.json", root);
  let index = indexes.get(url);
  if (!index) {
    index = fetch(url).then(r => {
      if (!r.ok) throw new Error(`模型目录加载失败：${r.status}`);
      return r.json() as Promise<ModelIndex>;
    }).catch(() => {
      indexes.delete(url);
      return {};
    });
    indexes.set(url, index);
  }
  return index;
}

/** 模板仅在相同资源路径和版本内共享几何体和材质。 */
export async function template(key: string, root?: string): Promise<THREE.Object3D | null> {
  const info = (await loadIndex(root))[key];
  if (!info) return null;
  const url = renderAsset("models", info.file, root);
  let p = cache.get(url);
  if (!p) {
    p = loader.loadAsync(url).then(g => {
      g.scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.castShadow = m.receiveShadow = true;
        for (const mat of [m.material].flat() as THREE.MeshStandardMaterial[])
          if (mat.isMeshStandardMaterial && envMap) {
            mat.envMap = envMap;
            mat.envMapIntensity = 0.9;
          }
      });
      return g.scene;
    }).catch((err) => {
      // 网络中断时仍可使用标牌，下次放置或切图时再尝试加载。
      cache.delete(url);
      console.warn("模型加载失败", key, err);
      return null;
    });
    cache.set(url, p);
  }
  return p;
}

interface Mini {
  root: THREE.Group;
  body: THREE.Group;
  base: THREE.Mesh | null;
  stem: THREE.Line | null;
  shadow: THREE.Mesh | null;
  key: string;
  len: number;
  color: string;
}

export class Minis {
  readonly group = new THREE.Group();
  private minis = new Map<string, Mini>();
  private hf: HeightField | null = null;
  visible = true;
  /** 兵模相对真实尺寸的放大倍数（顶栏滑块） */
  scale = 3;
  /** 底座：一圈精致细线阵营环，紧贴兵棋轮廓，不喧宾夺主 */
  private baseGeo = baseRingGeometry().translate(0, 0.02, 0);
  private shadowGeo = new THREE.CircleGeometry(0.5, 32).rotateX(-Math.PI / 2);

  constructor(private view: View, private catalog?: UnitCatalog, private modelRoot?: string) {
    view.scene.add(this.group);
    envMap = view.envMap;
    view.onBeforeRender(() => this.layout());
  }

  bindScene(catalog: UnitCatalog, modelRoot?: string) {
    this.catalog = catalog;
    this.modelRoot = modelRoot;
    this.clear();
  }

  setMap(hf: HeightField) {
    this.hf = hf;
    this.clear();
  }

  private clear() {
    for (const id of this.minis.keys()) this.drop(id);
    this.view.requestRender();
  }

  setVisible(on: boolean) {
    this.visible = on;
    this.group.visible = on;
    this.view.requestRender();
  }

  private drop(id: string) {
    const m = this.minis.get(id);
    if (!m) return;
    this.group.remove(m.root);
    m.stem?.removeFromParent();
    m.shadow?.removeFromParent();
    m.base?.material && (m.base.material as THREE.Material).dispose();
    m.stem?.geometry.dispose();
    (m.stem?.material as THREE.Material | undefined)?.dispose();
    (m.shadow?.material as THREE.Material | undefined)?.dispose();
    this.minis.delete(id);
  }

  /** 和标注列表同步：新增的建模型，删掉的移除，颜色变了换底座色 */
  sync(marks: readonly Mark[]) {
    const units = marks.filter((m) => m.type === "unit");
    const keep = new Set(units.map((m) => m.id));
    for (const id of [...this.minis.keys()]) if (!keep.has(id)) this.drop(id);
    for (const m of units) {
      const u = this.catalog?.unitDef(m.unitId);
      if (!u) {
        this.drop(m.id);
        continue;
      }
      const key = modelKey(u);
      const col = COLORS[m.color]?.hex ?? "#ffffff";
      const have = this.minis.get(m.id);
      const len = u.type === "Infantry" ? 4 : Math.max(u.len || 6, 2);
      if (have && have.key === key) {
        have.len = len;
        if (have.color !== col) {
          have.color = col;
          if (have.base) (have.base.material as THREE.MeshBasicMaterial).color.set(col);
          if (have.stem) (have.stem.material as THREE.LineBasicMaterial).color.set(col);
        }
        continue;
      }
      if (have) this.drop(m.id);
      this.build(m, u, key, col, len);
    }
    this.view.requestRender();
  }

  private build(m: Mark, u: UnitDef, key: string, col: string, len: number) {
    const root = new THREE.Group(), body = new THREE.Group();
    root.add(body);
    const air = u.type === "Helicopter" || u.type === "Plane";
    const mini: Mini = { root, body, base: null, stem: null, shadow: null, key, len, color: col };
    if (!air) {
      mini.base = new THREE.Mesh(
        this.baseGeo,
        new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.78, depthWrite: false }),
      );
      root.add(mini.base);
    } else {
      mini.stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]),
        new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.8 }));
      mini.shadow = new THREE.Mesh(this.shadowGeo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }));
      this.group.add(mini.stem, mini.shadow);
    }
    this.group.add(root);
    this.minis.set(m.id, mini);
    template(key, this.modelRoot).then((t) => {
      if (!t || this.minis.get(m.id) !== mini) return;
      if (u.type === "Infantry") {
        // 步兵是一个班：三个人站成小三角
        // 模型身高约为宽度的 2 倍，0.25 × 2 × 4 m ≈ 2 m
        for (const [dx, dz, r] of [[0, -0.2, 0], [-0.22, 0.16, 0.4], [0.22, 0.16, -0.3]]) {
          const s = t.clone();
          s.position.set(dx, 0, dz);
          s.rotation.y = r;
          s.scale.setScalar(0.25);
          body.add(s);
        }
      } else body.add(t.clone());
      this.view.requestRender();
    });
  }

  private layout() {
    if (!this.hf || !this.visible) return;
    const hf = this.hf, e = this.view.exag;
    const maxLift = this.view.mode === "3d" ? 6 * this.view.metersPerPixel() : 0;
    for (const [id, mini] of this.minis) {
      const m = (this.marks?.get(id));
      if (!m) continue;
      const u = this.catalog?.unitDef(m.unitId);
      if (!u) continue;
      const [x, y] = m.pts[0];
      // 固定大小：真实车长 × 放大倍数，不随镜头远近变化
      const s = mini.len * this.scale;
      const g = hf.meshHeight(x, y) * e;
      const alt = m.liveAltitude ?? altitudeOf(u, m, hf);
      let top = g;
      const roof = this.effectiveRoof ? this.effectiveRoof(m) : (m.roof ?? 0);
      if (u.type === "Infantry" && (m.garrison ?? true)) top += roof;
      const yy = alt > 0 ? g + alt : top;
      mini.root.position.set(x, yy, y);
      mini.root.rotation.y = m.yaw ?? 0;
      mini.root.scale.setScalar(s);
      // 只抬模型本体。底座、空中投影、名牌和眼高沿用真实落点。
      const lift = maxLift ? Math.max(0, this.lift?.(id) ?? 0) : 0;
      mini.body.position.y = Math.min(.23, maxLift / s) * lift;
      mini.body.rotation.set(m.livePitch ?? 0, 0, m.liveBank ?? .028 * lift);
      if (mini.base) mini.base.visible = alt === 0;
      if (mini.stem) {
        mini.stem.position.set(x, g, y);
        mini.stem.scale.set(1, Math.max(yy - g, 0.01), 1);
      }
      if (mini.shadow) {
        mini.shadow.position.set(x, g + 0.5, y);
        mini.shadow.scale.setScalar(s * 0.8);
      }
    }
  }

  /** 由外部提供当前标注（按 id 查），layout 时读取最新位置和朝向 */
  marks: { get(id: string): MiniMark | undefined } | null = null;
  lift?: (id: string) => number;
  /** 有效楼顶高度（如果所在建筑已摧毁则返回 0） */
  effectiveRoof: ((m: Mark) => number) | null = null;

  /** 兵模顶部离地面多高（米，不含垂直夸张），名牌放在上面 */
  topOf(m: MiniMark): number {
    const u = this.catalog?.unitDef(m.unitId), hf = this.hf;
    if (!u || !hf) return 0;
    const mini = this.minis.get(m.id);
    const s = (mini?.len ?? 6) * this.scale;
    const r = this.effectiveRoof ? this.effectiveRoof(m) : (m.roof ?? 0);
    const roof = u.type === "Infantry" && (m.garrison ?? true) ? r : 0;
    return (m.liveAltitude ?? altitudeOf(u, m, hf)) + roof + s * 0.45;
  }
}
