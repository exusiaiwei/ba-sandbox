import * as THREE from "three";
import type { HeightField, SmokePuff, ViewshedResult } from "./heightfield";
import { FOG_RAYS as rays, type GroundObserver } from "./fog-scan.ts";
import { FogSampler } from "./fog-sampler.ts";
import type { View } from "./view";

export type { GroundObserver } from "./fog-scan.ts";

type Mask = { outer: Path2D; inner: Path2D };

const dA = (Math.PI * 2) / rays;
const halfA = dA * 0.56;
const cos0 = new Float32Array(rays);
const sin0 = new Float32Array(rays);
const cos1 = new Float32Array(rays);
const sin1 = new Float32Array(rays);
for (let i = 0; i < rays; i++) {
  const a = i * dA;
  cos0[i] = Math.cos(a - halfA);
  sin0[i] = Math.sin(a - halfA);
  cos1[i] = Math.cos(a + halfA);
  sin1[i] = Math.sin(a + halfA);
}

// Ground coverage is a visual aid. Unit detection uses the individual sight lines.
export class TeamFog {
  private terrain?: HeightField;
  private fogMesh: THREE.Mesh | null = null;
  private fogCanvas: HTMLCanvasElement;
  private fogCtx: CanvasRenderingContext2D;
  private fogOuterCanvas: HTMLCanvasElement;
  private fogOuterCtx: CanvasRenderingContext2D;
  private fogInnerCanvas: HTMLCanvasElement;
  private fogInnerCtx: CanvasRenderingContext2D;
  private fogTex: THREE.CanvasTexture;
  private masks = new Map<string, Mask>();
  private rubbleSignature = "";
  private sampler = new FogSampler();
  private requested?: Set<string>;

  private readonly view: View;
  private readonly group: THREE.Group;

  constructor(view: View, group: THREE.Group) {
    this.view = view;
    this.group = group;
    // 阵营固定视角战争迷雾离屏画布（512×384，双掩码合成避免多单位叠透伪影）
    const makeCanvas = () => {
      const c = document.createElement("canvas");
      c.width = 512;
      c.height = 384;
      return { c, ctx: c.getContext("2d")! };
    };
    const f0 = makeCanvas();
    const f1 = makeCanvas();
    const f2 = makeCanvas();
    this.fogCanvas = f0.c;
    this.fogCtx = f0.ctx;
    this.fogOuterCanvas = f1.c;
    this.fogOuterCtx = f1.ctx;
    this.fogInnerCanvas = f2.c;
    this.fogInnerCtx = f2.ctx;
    this.fogTex = new THREE.CanvasTexture(this.fogCanvas);
    this.fogTex.minFilter = THREE.LinearFilter;
    this.fogTex.magFilter = THREE.LinearFilter;
  }

  // A seek or side change must not leave the previous coverage on screen.
  invalidate() {
    this.requested = undefined;
    this.sampler.cancel();
    if (this.fogMesh) this.fogMesh.visible = false;
  }

  hide() {
    this.invalidate();
    this.sampler.stop();
  }

  private clearMesh() {
    this.hide();
    this.masks.clear();
    this.terrain = undefined;
    if (this.fogMesh) {
      this.group.remove(this.fogMesh);
      this.fogMesh.geometry.dispose();
      (this.fogMesh.material as THREE.Material).dispose();
      this.fogMesh = null;
    }
  }

  dispose() {
    this.clearMesh();
    this.fogTex.dispose();
  }

  refresh3D() {
    if (this.fogMesh) {
      this.fogMesh.scale.y = this.view.exag;
      (this.fogMesh.material as THREE.MeshBasicMaterial).depthTest = this.view.mode === "3d";
    }
  }

  build() {
    this.clearMesh();
    const hf = this.view.hf;
    if (!hf) return;
    this.terrain = hf;
    // Never call hf.buildMesh here: that replaces the terrain used by map labels.
    const step = Math.max(hf.W, hf.H) / 160;
    const nw = Math.round(hf.W / step) + 1, nh = Math.round(hf.H / step) + 1;
    const pos = new Float32Array(nw * nh * 3);
    const uv = new Float32Array(nw * nh * 2);
    const sx = hf.W / (nw - 1), sy = hf.H / (nh - 1);
    for (let j = 0, k = 0; j < nh; j++) {
      const v = 1 - j / (nh - 1);
      for (let i = 0; i < nw; i++, k++) {
        pos[k * 3] = i * sx;
        pos[k * 3 + 1] = hf.ground(i * sx, j * sy) + 2.4;
        pos[k * 3 + 2] = j * sy;
        uv[k * 2] = i / (nw - 1);
        uv[k * 2 + 1] = v;
      }
    }
    const idx = new Uint32Array((nw - 1) * (nh - 1) * 6);
    for (let j = 0, k = 0; j < nh - 1; j++) {
      for (let i = 0; i < nw - 1; i++) {
        const a = j * nw + i, b = a + 1, c = a + nw, d = c + 1;
        idx.set([a, c, b, b, c, d], k);
        k += 6;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.MeshBasicMaterial({
      map: this.fogTex,
      transparent: true,
      depthWrite: false,
      depthTest: this.view.mode === "3d",
      side: THREE.DoubleSide,
    });
    this.fogMesh = new THREE.Mesh(geo, mat);
    this.fogMesh.scale.y = this.view.exag;
    this.fogMesh.renderOrder = 3;
    this.fogMesh.visible = false;
    this.group.add(this.fogMesh);
  }

  private makeMask(hf: HeightField, u: GroundObserver, vs: ViewshedResult): Mask {
    const sx = this.fogCanvas.width / hf.W, sy = this.fogCanvas.height / hf.H;
    const outer = new Path2D(), inner = new Path2D();
    const cx = u.x * sx;
    const cy = u.y * sy;
    // 首个可见扇区可从圆心开始，不能用实心圆覆盖近距离的建筑和地形遮挡。
    const rings = vs.rings;
    const stride = rings + 1;
    const step = vs.ringStep;
    const vis = vs.vis;
    for (let i = 0; i < rays; i++) {
      const base = i * stride;
      const c0 = cos0[i], s0 = sin0[i], c1 = cos1[i], s1 = sin1[i];
      // 外圈可见段（vis >= 1）
      let k = 1;
      while (k <= rings) {
        if (vis[base + k] < 1) { k++; continue; }
        const k0 = k;
        while (k <= rings && vis[base + k] >= 1) k++;
        const r0 = (k0 - 1) * step;
        const r1 = (k - 1) * step;
        outer.moveTo(cx + c0 * r0 * sx, cy + s0 * r0 * sy);
        outer.lineTo(cx + c0 * r1 * sx, cy + s0 * r1 * sy);
        outer.lineTo(cx + c1 * r1 * sx, cy + s1 * r1 * sy);
        outer.lineTo(cx + c1 * r0 * sx, cy + s1 * r0 * sy);
        outer.closePath();
      }
      // 内圈高确定性可见段（vis === 2）
      k = 1;
      while (k <= rings) {
        if (vis[base + k] < 2) { k++; continue; }
        const k0 = k;
        while (k <= rings && vis[base + k] >= 2) k++;
        const r0 = (k0 - 1) * step;
        const r1 = (k - 1) * step;
        inner.moveTo(cx + c0 * r0 * sx, cy + s0 * r0 * sy);
        inner.lineTo(cx + c0 * r1 * sx, cy + s0 * r1 * sy);
        inner.lineTo(cx + c1 * r1 * sx, cy + s1 * r1 * sy);
        inner.lineTo(cx + c1 * r0 * sx, cy + s1 * r0 * sy);
        inner.closePath();
      }
    }
    return { outer, inner };
  }

  paint(observers: GroundObserver[], extraSmokes?: readonly SmokePuff[]) {
    const hf = this.view.hf;
    // Even identical observer positions need new masks after a scene/rules switch.
    if (this.terrain !== hf) this.build();
    if (!hf || !this.fogMesh) return;
    if (this.rubbleSignature !== hf.rubbleSignature) {
      this.masks.clear();
      this.requested = undefined;
      this.rubbleSignature = hf.rubbleSignature;
    }

    // Keep only the last set of viewpoints. A moving unit or a replay seek
    // must not accumulate paths, and identical garrison observers count once.
    const points = new Map<string, GroundObserver>();
    for (const u of observers) {
      if (u.optics <= 0 || !hf.inside(u.x, u.y)) continue;
      // Smoke is mutable. Only its geometry within the outer visibility budget
      // can affect this observer, even when the replay updates distant smokes.
      const range = Math.max(hf.rules.minDetectDist, u.optics);
      const smoke = hf.smokesInRange(u.x, u.y, range, extraSmokes);
      const key = JSON.stringify([u.x, u.y, u.eye, u.optics, u.inBuilding, u.footprints,
        smoke.map(s => [s.x, s.y, s.r])]);
      points.set(key, u);
    }
    const keys = [...points.keys()];
    const previous = this.requested;
    if (previous && points.size === previous.size && keys.every(k => previous.has(k))) return;
    this.requested = new Set(keys);
    const missing = keys.filter(k => !this.masks.has(k));

    this.sampler.sample(hf, missing.map(k => points.get(k)!), extraSmokes, fields => {
      if (this.view.hf !== hf) return;
      const updated = new Map<string, Mask>();
      for (let i = 0; i < missing.length; i++) {
        const key = missing[i];
        updated.set(key, this.makeMask(hf, points.get(key)!, fields[i]));
      }
      const next = new Map<string, Mask>();
      for (const k of keys) next.set(k, this.masks.get(k) ?? updated.get(k)!);
      this.masks = next;
      this.draw(next);
      this.view.requestRender();
    });
    // Until the first asynchronous response use full fog, never another team's coverage.
    if (!this.fogMesh.visible) this.draw(new Map());
  }

  private draw(next: Map<string, Mask>) {
    if (!this.fogMesh) return;
    const cw = this.fogCanvas.width, ch = this.fogCanvas.height;
    const oCtx = this.fogOuterCtx, iCtx = this.fogInnerCtx;
    oCtx.clearRect(0, 0, cw, ch);
    iCtx.clearRect(0, 0, cw, ch);
    oCtx.fillStyle = iCtx.fillStyle = "#fff";
    // One opaque fill per observer avoids tessellating a single path with
    // thousands of overlapping sectors. Apply transparency only at composite.
    for (const { outer, inner } of next.values()) {
      oCtx.fill(outer);
      iCtx.fill(inner);
    }

    // 合成最终战争迷雾纹理（未照亮区深暗 0.68，外圈载具视野 74% 清除，内圈高确定性视野 100% 清透）
    const ctx = this.fogCtx;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "rgba(6, 9, 13, 0.68)";
    ctx.fillRect(0, 0, cw, ch);
    ctx.globalCompositeOperation = "destination-out";
    ctx.globalAlpha = 0.74;
    ctx.drawImage(this.fogOuterCanvas, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(this.fogInnerCanvas, 0, 0);
    ctx.globalCompositeOperation = "source-over";

    this.fogTex.needsUpdate = true;
    this.fogMesh.visible = true;
  }
}
