// 地图外的静态场景：作战室里摆在桌上的沙盘。
// 沙盘四周是土层剖面，外面一圈刻着网格坐标的木框，再外面是作战桌和桌上的文件。贴图都用 canvas 程序生成。
import * as THREE from "three";
import type { HeightField } from "./heightfield";
import type { MapInfo } from "./maps";
import { GRID_STEP } from "./view";

/** 沙盘底面比地图最低点低多少（米） */
const BOARD_DEPTH = 160;
/** 木框宽度（米）、比地图最高处高出多少 */
const FRAME_W = 420;
const FRAME_RISE = 30;

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** 深色胡桃木纹 */
function woodTexture(base = "#3a2518", light = "#5a3a24"): THREE.CanvasTexture {
  return canvasTex(1024, 1024, (g) => {
    g.fillStyle = base;
    g.fillRect(0, 0, 1024, 1024);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 260; i++) {
      const y0 = rnd() * 1024, amp = 4 + rnd() * 18, freq = 0.002 + rnd() * 0.006, w = 0.6 + rnd() * 2.6;
      g.strokeStyle = rnd() < 0.5 ? light : "#24160e";
      g.globalAlpha = 0.08 + rnd() * 0.18;
      g.lineWidth = w;
      g.beginPath();
      for (let x = 0; x <= 1024; x += 8) {
        const y = y0 + Math.sin(x * freq + i) * amp + Math.sin(x * freq * 3.1) * amp * 0.3;
        if (x === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    }
    g.globalAlpha = 1;
  });
}

/** 一张作战文件：标题、几行字、可选红色印章 */
function paperTexture(title: string, lines: string[], stamp?: string, rot = 0): THREE.CanvasTexture {
  return canvasTex(768, 1024, (g) => {
    g.fillStyle = "#e9e1cc";
    g.fillRect(0, 0, 768, 1024);
    const grd = g.createRadialGradient(384, 512, 200, 384, 512, 700);
    grd.addColorStop(0, "rgba(0,0,0,0)");
    grd.addColorStop(1, "rgba(90,70,40,0.35)");
    g.fillStyle = grd;
    g.fillRect(0, 0, 768, 1024);
    g.fillStyle = "#2b2620";
    g.font = "bold 44px 'Noto Serif SC', 'Songti SC', serif";
    g.fillText(title, 64, 120);
    g.fillRect(64, 145, 640, 3);
    g.font = "28px 'Noto Serif SC', 'Songti SC', serif";
    lines.forEach((l, i) => g.fillText(l, 64, 210 + i * 52));
    // 模糊的"正文"
    g.globalAlpha = 0.35;
    for (let i = 0; i < 9; i++) g.fillRect(64, 210 + lines.length * 52 + 30 + i * 40, 520 + ((i * 97) % 120), 10);
    g.globalAlpha = 1;
    if (stamp) {
      g.save();
      g.translate(560, 860);
      g.rotate(rot);
      g.strokeStyle = "rgba(170,30,30,0.8)";
      g.fillStyle = "rgba(170,30,30,0.8)";
      g.lineWidth = 8;
      g.strokeRect(-150, -60, 300, 120);
      g.font = "bold 72px 'Noto Serif SC', 'Songti SC', serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(stamp, 0, 4);
      g.restore();
    }
  });
}

function compassTexture(): THREE.CanvasTexture {
  return canvasTex(1024, 1024, (g) => {
    g.translate(512, 512);
    g.strokeStyle = "rgba(225,205,160,0.85)";
    g.fillStyle = "rgba(225,205,160,0.85)";
    g.lineWidth = 6;
    for (const r of [440, 400, 250]) {
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.stroke();
    }
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2, l = i % 9 === 0 ? 40 : 18;
      g.beginPath();
      g.moveTo(Math.sin(a) * 400, -Math.cos(a) * 400);
      g.lineTo(Math.sin(a) * (400 - l), -Math.cos(a) * (400 - l));
      g.stroke();
    }
    for (let k = 0; k < 4; k++) {
      g.save();
      g.rotate((k * Math.PI) / 2);
      g.globalAlpha = k === 0 ? 1 : 0.65;
      g.beginPath();
      g.moveTo(0, -380);
      g.lineTo(46, 0);
      g.lineTo(-46, 0);
      g.closePath();
      g.fill();
      g.restore();
    }
    g.globalAlpha = 1;
    g.font = "bold 90px serif";
    g.textAlign = "center";
    g.fillText("北", 0, -450 + 10);
  });
}

/** 木框顶面：木纹 + 沿边刻网格坐标。along = 框长（米），labels 每格一个，offset = 第一个格中心离框起点的距离 */
function frameTopTexture(along: number, labels: string[], offset: number): THREE.CanvasTexture {
  const W = 4096, H = Math.round((4096 * FRAME_W) / along) || 64;
  const wood = woodTexture("#4a2f1c", "#6b4528").image as HTMLCanvasElement;
  return canvasTex(W, Math.max(H, 64), (g) => {
    for (let x = 0; x < W; x += 1024) g.drawImage(wood, x, 0, 1024, Math.max(H, 64));
    g.fillStyle = "rgba(240,220,170,0.92)";
    g.font = `bold ${Math.round(Math.max(H, 64) * 0.5)}px 'Noto Sans SC', sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    labels.forEach((l, i) => g.fillText(l, ((offset + i * GRID_STEP) / along) * W, Math.max(H, 64) / 2));
  });
}

export class Backdrop {
  readonly group = new THREE.Group();
  private textures: THREE.Texture[] = [];

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  private dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
    for (const t of this.textures) t.dispose();
    this.textures = [];
    this.group.clear();
  }

  build(hf: HeightField, info: MapInfo, exag: number) {
    this.dispose();
    const { W, H } = hf;
    const base = info.height.min - BOARD_DEPTH;
    const top = info.height.max + FRAME_RISE;

    // 1. 土层剖面：沿四条边从地表垂到底面，按高度分层上色
    const strata = ["#3b2c1f", "#5a4330", "#7a6247", "#8f7a5c", "#6e6253", "#5b5248"];
    const wallGeo = (pts: [number, number][]) => {
      const rows = strata.length + 1;
      const pos: number[] = [], col: number[] = [], idx: number[] = [];
      const c = new THREE.Color();
      pts.forEach(([x, y], i) => {
        const h = hf.meshHeight(x, y);
        for (let r = 0; r < rows; r++) {
          const t = r / (rows - 1);
          // 表土层薄，下层厚
          const yy = h - (h - base) * Math.pow(t, 1.6);
          pos.push(x, yy, y);
          c.set(strata[Math.min(r, strata.length - 1)]).convertSRGBToLinear();
          col.push(c.r, c.g, c.b);
          if (i > 0 && r > 0) {
            const a = (i - 1) * rows + r - 1, b = i * rows + r - 1;
            idx.push(a, b, a + 1, b, b + 1, a + 1);
          }
        }
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };
    const edge = (n: number, f: (t: number) => [number, number]) => Array.from({ length: n + 1 }, (_, i) => f(i / n));
    const n = Math.round(Math.max(W, H) / hf.meshStep);
    const wallMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide });
    for (const pts of [
      edge(n, (t) => [t * W, 0]), edge(n, (t) => [t * W, H]),
      edge(n, (t) => [0, t * H]), edge(n, (t) => [W, t * H]),
    ]) this.group.add(new THREE.Mesh(wallGeo(pts), wallMat));

    // 2. 木框：四条带木纹的盒子，顶面刻坐标
    const woodSide = woodTexture("#3d2717", "#5e3d25");
    this.textures.push(woodSide);
    const sideMat = new THREE.MeshStandardMaterial({ map: woodSide, roughness: 0.6 });
    const cols = Array.from({ length: Math.ceil(W / GRID_STEP) }, (_, i) => String.fromCharCode(65 + i));
    const rows = Array.from({ length: Math.ceil(H / GRID_STEP) }, (_, i) => String(i + 1));
    const fh = top - base + 8;
    const bar = (x0: number, z0: number, x1: number, z1: number, topTex: THREE.Texture, rotTop: boolean) => {
      const g = new THREE.BoxGeometry(x1 - x0, fh, z1 - z0);
      if (rotTop) {
        // 竖向的边：把顶面 UV 转 90°，文字沿框方向排列
        const uv = g.getAttribute("uv") as THREE.BufferAttribute;
        for (let i = 8; i < 12; i++) uv.setXY(i, uv.getY(i), 1 - uv.getX(i));
      }
      const topMat = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.55 });
      const mats = [sideMat, sideMat, topMat, sideMat, sideMat, sideMat];
      const m = new THREE.Mesh(g, mats);
      m.position.set((x0 + x1) / 2, base - 8 + fh / 2, (z0 + z1) / 2);
      // 木框比地形高，投影会在地图边缘压出一条暗带，所以只接收不投射
      m.receiveShadow = true;
      this.group.add(m);
    };
    const F = FRAME_W;
    const tTop = frameTopTexture(W + 2 * F, cols, F + GRID_STEP / 2);
    const tBottom = frameTopTexture(W + 2 * F, cols, F + GRID_STEP / 2);
    // 竖边顶面的 UV 转了 90°，贴图上从左到右对应地图从南到北，所以行号倒序写（第 1 行在北，和状态栏一致）
    const tLeft = frameTopTexture(H, [...rows].reverse(), GRID_STEP / 2);
    const tRight = frameTopTexture(H, [...rows].reverse(), GRID_STEP / 2);
    this.textures.push(tTop, tBottom, tLeft, tRight);
    bar(-F, -F, W + F, 0, tTop, false);
    bar(-F, H, W + F, H + F, tBottom, false);
    bar(-F, 0, 0, H, tLeft, true);
    bar(W, 0, W + F, H, tRight, true);

    // 3. 作战桌
    const tableTex = woodTexture();
    tableTex.wrapS = tableTex.wrapT = THREE.RepeatWrapping;
    const S = Math.max(W, H) * 7;
    tableTex.repeat.set(S / 3000, S / 3000);
    this.textures.push(tableTex);
    const table = new THREE.Mesh(new THREE.PlaneGeometry(S, S).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: tableTex, roughness: 0.7, metalness: 0 }));
    table.position.set(W / 2, base - 8, H / 2);
    table.receiveShadow = true;
    this.group.add(table);

    // 4. 桌上的文件和指北针（贴着桌面，略微抬高避免闪烁）
    const deco = (tex: THREE.Texture, w: number, h: number, x: number, z: number, rot: number, lift: number, transparent = false) => {
      this.textures.push(tex);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9, transparent, depthWrite: !transparent }));
      m.rotation.y = rot;
      m.position.set(x, base - 8 + lift, z);
      m.receiveShadow = true;
      this.group.add(m);
    };
    const P = Math.max(W, H) * 0.3;
    deco(paperTexture("作战命令", [`地域：${info.nameZh}`, info.name, `图幅 ${cols[0]}1–${cols[cols.length - 1]}${rows.length}`, "发起时刻：H 时"], "绝密", -0.2),
      P * 0.75, P, W + F + P * 0.6, H * 0.25, -0.12, 2);
    deco(paperTexture("敌情通报", ["敌主力动向不明", "注意制高点与林缘", "侦察分队前出"], "机密", 0.15),
      P * 0.75, P, W + F + P * 0.75, H * 0.62, 0.2, 3);
    deco(paperTexture("火力计划", ["炮兵阵地待定", "对空警戒：全程", "通信：按规定频率"]),
      P * 0.75, P, -F - P * 0.6, H * 0.4, 0.1, 2);
    deco(compassTexture(), P * 0.9, P * 0.9, -F - P * 0.65, -F - P * 0.3, 0, 1.5, true);

    this.setExag(exag);
  }

  setExag(v: number) {
    this.group.scale.y = v;
  }
}
