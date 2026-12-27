import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";

type Point = [number, number];
export type StrokeKind = "pen" | "arrow" | "route" | "area" | "ring";

// 屏幕像素。占领边界仍为单色线；只有人手标绘的线条带细墨边。
const weights = { pen: 2.45, arrow: 3.25, route: 2.6, area: 2.05, ring: 1.8 };
const edge = "#0e1a18";
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** 在折点的两侧各取一小段作二次曲线。只处理手绘笔迹，保留原始端点。 */
export function softenStroke(pts: Point[]): Point[] {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const left = dist(a, b), right = dist(b, c);
    const r = Math.min(9, .4 * left, .4 * right);
    if (r < .1) { out.push(b); continue; }
    const ax = (a[0] - b[0]) / left, ay = (a[1] - b[1]) / left;
    const cx = (c[0] - b[0]) / right, cy = (c[1] - b[1]) / right;
    // 近直线与回折的尖端保留。短笔画的圆角也随之缩小。
    if (ax * cx + ay * cy < -.996 || ax * cx + ay * cy > .6) { out.push(b); continue; }
    const steps = r > 3 ? 5 : 3;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, u = (1 - t) ** 2 * r, v = t * t * r;
      out.push([b[0] + ax * u + cx * v, b[1] + ay * u + cy * v]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

type Surface = (x: number, y: number) => number;
type InkMaterial = LineMaterial | THREE.MeshBasicMaterial;

/** 同一场景共用有限的色笔，拖动时只换笔迹，不反复销毁着色器。 */
export class MapInk {
  private pens = new Map<string, LineMaterial>();
  private tips = new Map<string, THREE.MeshBasicMaterial>();
  private scale = 1;
  private managed = new WeakSet<THREE.Material>();
  private resolution = new THREE.Vector2(1, 1);

  resize(w: number, h: number) {
    this.resolution.set(w, h);
    for (const mat of this.pens.values()) mat.resolution.copy(this.resolution);
  }

  owns(mat: THREE.Material) { return this.managed.has(mat); }

  dispose() {
    for (const mat of this.pens.values()) mat.dispose();
    for (const mat of this.tips.values()) mat.dispose();
    this.pens.clear();
    this.tips.clear();
  }

  zoom(mpp: number) {
    this.scale = 1 / mpp;
    for (const mat of this.pens.values()) if (mat.dashed) mat.dashScale = this.scale;
  }

  private paint<M extends InkMaterial>(cache: Map<string, M>, key: string, create: () => M) {
    let mat = cache.get(key);
    if (!mat) {
      mat = create();
      mat.depthTest = mat.depthWrite = false;
      mat.transparent = true;
      mat.toneMapped = false;
      mat.fog = false;
      cache.set(key, mat);
      this.managed.add(mat);
    }
    return mat;
  }

  draw(group: THREE.Group, kind: StrokeKind, coords: number[], color: string, preview: boolean, mpp: number, surface: Surface) {
    if (coords.length < 6) return;
    const arrow = kind === "arrow" || kind === "route";
    const dashed = kind === "ring" || (arrow && preview);
    const width = weights[kind] * (preview ? .9 : 1);
    const geo = new LineGeometry().setPositions(coords);
    const opacity = preview ? .72 : 1;
    const pass = (rim: boolean) => {
      const hex = rim ? edge : color;
      const key = kind + (rim ? "rim" : hex) + preview;
      const mat = this.paint(this.pens, key, () => new LineMaterial({
        color: hex, linewidth: width + (rim ? 1.55 : 0), opacity: rim ? .62 * opacity : opacity,
        dashed, dashScale: this.scale, dashSize: kind === "ring" ? 9 : 11, gapSize: 5, resolution: this.resolution,
      }));
      const line = new Line2(geo, mat);
      line.renderOrder = rim ? 14 : 16;
      group.add(line);
      if (rim && dashed) line.computeLineDistances();
      if (!arrow) return;
      const tipMat = this.paint(this.tips, (rim ? "rim" : hex) + preview, () => new THREE.MeshBasicMaterial({
        color: hex, opacity: rim ? .8 * opacity : opacity, side: THREE.DoubleSide,
      }));
      tipMat.forceSinglePass = true;
      const tip = new THREE.BufferGeometry();
      tip.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
      tip.setIndex([0, 1, 2, 0, 2, 3]);
      const mesh = new THREE.Mesh(tip, tipMat);
      mesh.frustumCulled = false;
      mesh.renderOrder = rim ? 15 : 17;
      group.add(mesh);
      return tip;
    };
    const rim = pass(true), fill = pass(false);
    if (!rim || !fill) return;
    const head = new ArrowHead(geo, coords, rim, fill, kind === "route" ? 17 : 20);
    head.layout(mpp, surface);
    return head;
  }
}

/** 在贴地折线上向后量出箭颈，把圆笔端收在箭头里，尖端始终落在用户指定的点上。 */
export class ArrowHead {
  private length = 0;
  private trimmed = -1;
  private readonly line: LineGeometry;
  private readonly path: number[];
  private readonly rim: THREE.BufferGeometry;
  private readonly fill: THREE.BufferGeometry;
  private readonly pixels: number;
  constructor(line: LineGeometry, path: number[], rim: THREE.BufferGeometry, fill: THREE.BufferGeometry, pixels: number) {
    this.line = line;
    this.path = path;
    this.rim = rim;
    this.fill = fill;
    this.pixels = pixels;
    for (let j = 3; j < path.length; j += 3) this.length += Math.hypot(path[j] - path[j-3], path[j+2] - path[j-1]);
  }

  layout(mpp: number, surface: Surface) {
    const p = this.path, last = p.length - 3;
    const tx = p[last], ty = p[last+2];
    const size = Math.min(this.length * .62, this.pixels * mpp, 220);
    if (size < .001) return;
    const attr = this.line.attributes.instanceEnd;
    if (this.trimmed >= 0) {
      const j = (this.trimmed + 1) * 3;
      attr.setXYZ(this.trimmed, p[j], p[j+1], p[j+2]);
    }
    let rest = size * .56;
    for (let j = last; j >= 3; j -= 3) {
      const dx = p[j-3] - p[j], dy = p[j-1] - p[j+2];
      const d = Math.hypot(dx, dy);
      if (d < rest) { rest -= d; continue; }
      const x = p[j] + dx * rest / d, y = p[j+2] + dy * rest / d;
      this.line.instanceCount = j / 3;
      this.trimmed = j / 3 - 1;
      attr.setXYZ(this.trimmed, x, surface(x, y), y);
      attr.needsUpdate = true;
      const span = Math.hypot(tx - x, ty - y);
      const ux = span > .001 ? (tx - x) / span : -dx / d;
      const uy = span > .001 ? (ty - y) / span : -dy / d;
      const place = (geo: THREE.BufferGeometry, inset: number) => {
        const pos = geo.attributes.position;
        const point = (i: number, back: number, side: number) => {
          const px = tx + size * (-ux * back - uy * side), py = ty + size * (-uy * back + ux * side);
          // 两翼同高，避免小坡或路肩把箭头压歪。
          pos.setXYZ(i, px, surface(tx - ux * size * back, ty - uy * size * back), py);
        };
        point(0, inset * 1.5, 0);
        point(1, 1 - inset, .46 - inset);
        point(2, .69 - inset, 0);
        point(3, 1 - inset, -.46 + inset);
        pos.needsUpdate = true;
      };
      place(this.rim, 0);
      place(this.fill, .05);
      return;
    }
  }
}
