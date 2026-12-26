// 只持有回放的 WebGL 对象，按已取样的帧更新。选中、筛选、点亮与播放时钟均由调用方提供。
import * as THREE from "three";
import type { HeightField } from "./heightfield";
import type { View } from "./view";
import { DEFAULT_SUPPLY_R } from "./overlay";
import { teamColor, type ReplayColors, type Team } from "./replay-colors";
import { trackUnitDef, type ParsedReplay, type ReplayFrame, type ReplayUnitTrack } from "./replay";
import { smokeRingTexture } from "./smoke-tex";
import {
  dioramaFireGeometry,
  dioramaPlumeGeometry,
  dioramaSmokeGeometry,
  dioramaSupplyBeaconGeometry,
  dioramaSupplyGeometry,
  makeDioramaSmokeMaterial,
  makeDioramaSupplyMaterial,
} from "./diorama-fx";

const MAX_UNITS = 512;
const MAX_SMOKES = 256;
const MAX_SUPPLIES = 128;
const MAX_KILLS = 64;
const MAX_LINES = 1024;

interface ReplayLayers {
  colors: ReplayColors;
  selectedNetId: number | null;
  filterPlayerId: number | null;
  showSmokes: boolean;
  showSupplies: boolean;
  showTracers: boolean;
  brief: boolean;
  matchesCat(track: ReplayUnitTrack): boolean;
  hideUnit(id: number, team: Team): boolean;
  hideSupply(id: number, team: Team): boolean;
}

function flush(mesh: THREE.InstancedMesh, count: number) {
  mesh.count = count;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

export class ReplayMeshes {
  readonly group = new THREE.Group();
  private readonly unitMesh: THREE.InstancedMesh;
  private readonly smokeCloudMesh: THREE.InstancedMesh;
  private readonly smokeRingMesh: THREE.InstancedMesh;
  private readonly supplyRingMesh: THREE.InstancedMesh;
  private readonly supplyFillMesh: THREE.InstancedMesh;
  private readonly supplyPileMesh: THREE.InstancedMesh;
  private readonly supplyBeaconMesh: THREE.InstancedMesh;
  private readonly killMesh: THREE.InstancedMesh;
  private readonly killFireMesh: THREE.InstancedMesh;
  private readonly killPlumeMesh: THREE.InstancedMesh;
  private readonly lineGeo: THREE.BufferGeometry;
  private readonly linePos = new Float32Array(MAX_LINES * 6);
  private readonly lineCol = new Float32Array(MAX_LINES * 6);
  private readonly lineObj: THREE.LineSegments;
  private readonly pools: THREE.InstancedMesh[] = [];
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();

  constructor(private view: View) {
    this.group.visible = false;
    view.scene.add(this.group);

    // 1. 单位地面精致细环（按玩家分色，贴合标牌底座不喧宾夺主）
    const uGeo = new THREE.RingGeometry(4.4, 5.9, 36).rotateX(-Math.PI / 2);
    const uMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.84, depthWrite: false });
    this.unitMesh = this.pool(uGeo, uMat, MAX_UNITS, 6);

    // 2. 低模立体高耸棉絮烟幕（与低模树同宗平直着色 + 地面精确 LOS 虚线遮蔽环）
    const sPlane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    const sCloudMat = makeDioramaSmokeMaterial(0.86, true);
    this.smokeCloudMesh = this.pool(dioramaSmokeGeometry(), sCloudMat, MAX_SMOKES, 6);

    const sRingMat = new THREE.MeshBasicMaterial({
      map: smokeRingTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.smokeRingMesh = this.pool(sPlane, sRingMat, MAX_SMOKES, 7);

    // 3. 活跃补给堆（低模军用补给垛 + 阵营色细底环 + 50 引擎米 = 100 m 细补给半径圈）
    const srGeo = new THREE.RingGeometry(DEFAULT_SUPPLY_R - 0.9, DEFAULT_SUPPLY_R, 64).rotateX(-Math.PI / 2);
    const srMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.56, depthWrite: false });
    this.supplyRingMesh = this.pool(srGeo, srMat, MAX_SUPPLIES, 5);

    const sfGeo = new THREE.CircleGeometry(DEFAULT_SUPPLY_R, 32).rotateX(-Math.PI / 2);
    const sfMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.065, depthWrite: false });
    this.supplyFillMesh = this.pool(sfGeo, sfMat, MAX_SUPPLIES, 4);

    this.supplyPileMesh = this.pool(dioramaSupplyGeometry(), makeDioramaSupplyMaterial(1), MAX_SUPPLIES, 5);
    this.supplyPileMesh.castShadow = true;
    this.supplyPileMesh.receiveShadow = true;

    const sbMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.78, depthWrite: false });
    this.supplyBeaconMesh = this.pool(dioramaSupplyBeaconGeometry(), sbMat, MAX_SUPPLIES, 5);

    // 4. 击杀闪环 + 低模棱面爆燃火簇 + 升腾炭灰黑烟豆
    const kGeo = new THREE.RingGeometry(0.72, 1.0, 28).rotateX(-Math.PI / 2);
    const kMat = new THREE.MeshBasicMaterial({
      color: 0xffc857,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.killMesh = this.pool(kGeo, kMat, MAX_KILLS, 8);

    const kfMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
    });
    this.killFireMesh = this.pool(dioramaFireGeometry(), kfMat, MAX_KILLS, 9);

    const kpMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.98,
      metalness: 0,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.killPlumeMesh = this.pool(dioramaPlumeGeometry(), kpMat, MAX_KILLS, 8);

    // 5. 弹道 / 导弹尾迹 / 空中单位高度垂线
    this.lineGeo = new THREE.BufferGeometry();
    this.lineGeo.setAttribute("position", new THREE.BufferAttribute(this.linePos, 3));
    this.lineGeo.setAttribute("color", new THREE.BufferAttribute(this.lineCol, 3));
    this.lineGeo.setDrawRange(0, 0);
    this.lineObj = new THREE.LineSegments(
      this.lineGeo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    this.lineObj.frustumCulled = false;
    this.lineObj.renderOrder = 9;
    this.group.add(this.lineObj);
  }

  private pool(geometry: THREE.BufferGeometry, material: THREE.Material, size: number, order: number) {
    const mesh = new THREE.InstancedMesh(geometry, material, size);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    this.group.add(mesh);
    this.pools.push(mesh);
    return mesh;
  }

  clear() {
    this.group.visible = false;
    for (const mesh of this.pools) mesh.count = 0;
    this.lineGeo.setDrawRange(0, 0);
  }

  draw(hf: HeightField, frame: ReplayFrame, replay: ParsedReplay, layers: ReplayLayers) {
    this.drawSmokes(hf, frame, layers);
    this.drawSupplies(hf, frame, layers);
    this.drawUnitsAndTracers(hf, frame, replay, layers);
    this.drawKills(hf, frame);
  }

  private drawSmokes(hf: HeightField, f: ReplayFrame, layers: ReplayLayers) {
    const { dummy, col } = this;
    const e = this.view.exag;
    // 1. 绘制活跃烟幕和地面边界环
    const smList = layers.showSmokes ? f.smokes : [];
    const sCount = Math.min(MAX_SMOKES, smList.length);
    const is3d = this.view.mode === "3d";
    const brief = layers.brief;
    for (let i = 0; i < sCount; i++) {
      const sm = smList[i];
      const g = hf.meshHeight(sm.x, sm.y) * e;
      const age = f.tMs - sm.t;
      const rem = sm.endT - f.tMs;
      // 平滑展开（1.5s）与消散（最后 3s），让低模立体烟团缓缓鼓起又缓缓扁塌消散
      const grow = Math.min(1, 0.42 + 0.58 * (age / 1500));
      const fade = Math.min(1, 0.35 + 0.65 * (rem / 3000));
      const life = Math.min(grow, fade);
      const sc = sm.r * life;
      // 完整烟幕高度 26–30 m，与树林齐高或略高于树冠，还原战术烟墙的立体压迫感
      const h = is3d ? Math.max(18, Math.min(34, hf.rules.smokeHeight * 1.42 * life)) : 1.5;
      const rot = ((sm.unitNetId * 1.73 + sm.t * 0.0013 + age * 0.00004) % (Math.PI * 2));
      col.set(
        brief
          ? (sm.source === "arty" ? 0x8ea6be : 0xa0b4c6)
          : (sm.source === "arty" ? 0xe0ecfa : 0xf4f6f8),
      );

      dummy.position.set(sm.x, g + (is3d ? 0.4 : 2.2), sm.y);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(sc * 1.04, h, sc * 1.04);
      dummy.updateMatrix();
      this.smokeCloudMesh.setMatrixAt(i, dummy.matrix);
      this.smokeCloudMesh.setColorAt(i, col);

      dummy.position.set(sm.x, g + 2.4, sm.y);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sc, 1, sc);
      dummy.updateMatrix();
      this.smokeRingMesh.setMatrixAt(i, dummy.matrix);
      this.smokeRingMesh.setColorAt(i, col);
    }
    flush(this.smokeCloudMesh, sCount);
    flush(this.smokeRingMesh, sCount);
  }

  private drawSupplies(hf: HeightField, f: ReplayFrame, layers: ReplayLayers) {
    const { dummy, col } = this;
    const e = this.view.exag;
    // 2. 活跃补给堆（低模军用补给垛按剩余量缩放 + 阵营底环 + 50 m 补给半径圈）
    let supIdx = 0;
    if (layers.showSupplies) {
      for (const sp of f.supplies) {
        if (supIdx >= MAX_SUPPLIES) break;
        const s = sp.supply;
        if (layers.hideSupply(s.netId, s.team)) continue;
        if (layers.filterPlayerId !== null && s.clientId !== layers.filterPlayerId) continue;
        if (!hf.inside(s.x, s.y)) continue;
        const g = hf.meshHeight(s.x, s.y) * e;
        const ratio = s.initialPoints > 0 ? Math.max(0.15, Math.min(1, sp.points / s.initialPoints)) : 1;
        const pileScaleXZ = 1.05 + 0.35 * ratio;
        const pileScaleY = 0.65 + 0.7 * ratio;
        const yaw = ((s.netId * 1.91) % (Math.PI * 2));
        col.set(layers.colors.player(s.clientId, s.team));

        dummy.position.set(s.x, g + 1.6, s.y);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        this.supplyRingMesh.setMatrixAt(supIdx, dummy.matrix);
        this.supplyRingMesh.setColorAt(supIdx, col);
        this.supplyFillMesh.setMatrixAt(supIdx, dummy.matrix);
        this.supplyFillMesh.setColorAt(supIdx, col);

        dummy.position.set(s.x, g + 0.15, s.y);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(pileScaleXZ, pileScaleY, pileScaleXZ);
        dummy.updateMatrix();
        this.supplyPileMesh.setMatrixAt(supIdx, dummy.matrix);

        dummy.position.set(s.x, g + 0.6, s.y);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(pileScaleXZ, 1, pileScaleXZ);
        dummy.updateMatrix();
        this.supplyBeaconMesh.setMatrixAt(supIdx, dummy.matrix);
        this.supplyBeaconMesh.setColorAt(supIdx, col);
        supIdx++;
      }
    }
    flush(this.supplyRingMesh, supIdx);
    flush(this.supplyFillMesh, supIdx);
    flush(this.supplyPileMesh, supIdx);
    flush(this.supplyBeaconMesh, supIdx);
  }

  private drawUnitsAndTracers(hf: HeightField, f: ReplayFrame, r: ParsedReplay, layers: ReplayLayers) {
    const { dummy, col } = this;
    const e = this.view.exag;
    // 3. 单位地面光圈（按玩家分色）+ 空中单位垂线
    let uIdx = 0;
    let lIdx = 0;
    const pushLine = (
      ax: number, ay: number, az: number,
      bx: number, by: number, bz: number,
      r1: number, g1: number, b1: number,
      r2: number, g2: number, b2: number,
    ) => {
      if (lIdx >= MAX_LINES) return;
      const o = lIdx * 6;
      this.linePos[o] = ax; this.linePos[o + 1] = ay; this.linePos[o + 2] = az;
      this.linePos[o + 3] = bx; this.linePos[o + 4] = by; this.linePos[o + 5] = bz;
      this.lineCol[o] = r1; this.lineCol[o + 1] = g1; this.lineCol[o + 2] = b1;
      this.lineCol[o + 3] = r2; this.lineCol[o + 4] = g2; this.lineCol[o + 5] = b2;
      lIdx++;
    };

    for (const u of f.units) {
      if (u.inTransport) continue;
      if (!layers.matchesCat(u.track)) continue;
      if (layers.hideUnit(u.track.netId, u.track.team)) continue;
      if (layers.filterPlayerId !== null && u.track.clientId !== layers.filterPlayerId) continue;
      if (!hf.inside(u.x, u.y)) continue;
      const pHex = layers.colors.player(u.track.clientId, u.track.team);
      const g = hf.meshHeight(u.x, u.y) * e;
      const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
      if (uIdx < MAX_UNITS) {
        dummy.position.set(u.x, g + 2.2, u.y);
        dummy.rotation.set(0, 0, 0);
        const sc = u.track.netId === layers.selectedNetId ? 1.55 : u.firing ? 1.25 : 1.0;
        dummy.scale.set(sc, 1, sc);
        dummy.updateMatrix();
        this.unitMesh.setMatrixAt(uIdx, dummy.matrix);
        col.set(u.track.netId === layers.selectedNetId ? "#eab308" : u.firing ? "#fde047" : pHex);
        this.unitMesh.setColorAt(uIdx, col);
        uIdx++;
      }
      if (alt > 12 || (alt > 2.2 && trackUnitDef(u.track)?.type === "Helicopter")) {
        const c = col.set(pHex);
        pushLine(u.x, g + 1, u.y, u.x, g + alt, u.y, c.r * 0.4, c.g * 0.4, c.b * 0.4, c.r, c.g, c.b);
      }
    }
    flush(this.unitMesh, uIdx);

    // 4. 火力弹道（按射手玩家色过渡到弹头亮黄）与导弹尾迹
    if (layers.showTracers) {
      for (const sh of f.shots) {
        if (!hf.inside(sh.ax, sh.ay) || !hf.inside(sh.bx, sh.by)) continue;
        if (layers.hideUnit(sh.shot.shooterNetId, sh.team)) continue;
        const shooter = r.unitByNetId.get(sh.shot.shooterNetId);
        const fade = Math.max(0.2, 1 - sh.ageMs / 1400);
        const ga = hf.meshHeight(sh.ax, sh.ay) * e + Math.max(3, sh.ae - hf.ground(sh.ax, sh.ay));
        const gb = hf.meshHeight(sh.bx, sh.by) * e + Math.max(3, sh.be - hf.ground(sh.bx, sh.by));
        const c = col.set(shooter ? layers.colors.player(shooter.clientId, sh.team) : teamColor(sh.team, layers.colors.own));
        pushLine(sh.ax, ga, sh.ay, sh.bx, gb, sh.by, c.r * fade, c.g * fade, c.b * fade, 1.0 * fade, 0.88 * fade, 0.35 * fade);
      }
      for (const m of f.missiles) {
        if (!hf.inside(m.x, m.y)) continue;
        const gy0 = hf.meshHeight(m.px, m.py) * e + Math.max(4, m.pe - hf.ground(m.px, m.py));
        const gy1 = hf.meshHeight(m.x, m.y) * e + Math.max(4, m.elev - hf.ground(m.x, m.y));
        const c = col.set(layers.colors.player(m.track.clientId, m.track.team));
        pushLine(m.px, gy0, m.py, m.x, gy1, m.y, c.r, c.g, c.b, 1.0, 1.0, 1.0);
      }
    }
    (this.lineGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.lineGeo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    this.lineGeo.setDrawRange(0, lIdx * 2);
  }

  private drawKills(hf: HeightField, f: ReplayFrame) {
    const { dummy } = this;
    const e = this.view.exag;
    const is3d = this.view.mode === "3d";
    // 5. 阵亡爆燃（扩散金环 + 低模棱面火簇 + 升腾低模黑烟豆）
    let kIdx = 0;
    let kfIdx = 0;
    for (const k of f.recentKills) {
      if (kIdx >= MAX_KILLS || !hf.inside(k.x, k.y)) continue;
      const age = Math.max(0, Math.min(1, (f.tMs - k.t) / 5000));
      const gy = hf.meshHeight(k.x, k.y) * e;
      const rad = 12 + age * 36;
      dummy.position.set(k.x, gy + 2.8, k.y);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(rad, 1, rad);
      dummy.updateMatrix();
      this.killMesh.setMatrixAt(kIdx, dummy.matrix);
      kIdx++;

      // 前 3.2 秒低模尖焰爆燃脉动，随后渐隐；整段 5 秒伴有低模黑烟豆缓缓抬升
      const flameEnv = age < 0.14 ? age / 0.14 : Math.max(0, 1 - (age - 0.14) / 0.56);
      const flicker = 0.88 + 0.18 * Math.sin(f.tMs * 0.025 + k.victimNetId);
      const fXZ = Math.max(0.01, (6 + 9 * flameEnv) * flicker);
      const fY = is3d ? Math.max(0.01, (9 + 14 * flameEnv) * flicker) : 1.2;
      const yaw = (k.victimNetId * 2.13 + age * 1.4) % (Math.PI * 2);
      if (flameEnv > 0.02) {
        dummy.position.set(k.x, gy + 0.5, k.y);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(fXZ, fY, fXZ);
        dummy.updateMatrix();
        this.killFireMesh.setMatrixAt(kfIdx, dummy.matrix);
        kfIdx++;
      }

      const plumeGrow = Math.min(1, 0.35 + age * 1.15);
      const plumeFade = age > 0.72 ? Math.max(0.05, 1 - (age - 0.72) / 0.28) : 1;
      const pXZ = (8 + 10 * plumeGrow) * plumeFade;
      const pY = is3d ? (12 + 24 * age) * plumeFade : 1.5;
      dummy.position.set(k.x, gy + 1.5 + (is3d ? age * 8 : 0), k.y);
      dummy.rotation.set(0, -yaw * 0.5, 0);
      dummy.scale.set(pXZ, pY, pXZ);
      dummy.updateMatrix();
      this.killPlumeMesh.setMatrixAt(kIdx - 1, dummy.matrix);
    }
    flush(this.killMesh, kIdx);
    flush(this.killFireMesh, kfIdx);
    flush(this.killPlumeMesh, kIdx);
  }
}
