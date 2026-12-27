// 只持有回放的 WebGL 对象，按已取样的帧更新。选中、筛选、点亮与播放时钟均由调用方提供。
import * as THREE from "three";
import type { HeightField } from "./heightfield";
import type { View } from "./view";
import { DEFAULT_SUPPLY_R } from "./overlay";
import type { ReplayColors, Team } from "./replay-colors";
import { sampleUnitAt, trackUnitDef, type ParsedReplay, type ReplayFrame, type ReplayKill, type ReplayUnitTrack } from "./replay";
import type { ReplayTimelineFrame } from "./replay-timeline";
import { DUST_MS, FireLayer, FLARE_MS, gunForAmmo } from "./effects/fire.ts";
import { ammoVersion } from "./effects/ammo.ts";
import { EffectsLayer, MAX_DESTRUCTIONS, type Destruction } from "./effects/layer.ts";
import { smokeRingTexture } from "./smoke-tex";
import {
  dioramaSmokeGeometry,
  dioramaSupplyBeaconGeometry,
  dioramaSupplyGeometry,
  makeDioramaSmokeMaterial,
  makeDioramaSupplyMaterial,
} from "./diorama-fx";

const MAX_UNITS = 512;
const MAX_SMOKES = 256;
const MAX_SUPPLIES = 128;
const MAX_LINES = 1024;

interface ReplayLayers {
  colors: ReplayColors;
  selectedNetId: number | null;
  filterPlayerId: number | null;
  showSmokes: boolean;
  showSupplies: boolean;
  showTracers: boolean;
  team: "all" | Team;
  siteVersion?: string;
  visible(id: number, team: Team): boolean;
  spottedMissiles: ReadonlyMap<number, number>;
  visibleLoss(kill: ReplayKill): boolean;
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
  private fire?: FireLayer;
  private readonly effects = new EffectsLayer(this.group);
  private readonly events: Destruction[] = [];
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

    // 4. 弹道 / 导弹尾迹 / 空中单位高度垂线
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
    this.events.length = 0;
    this.effects.clear();
    this.fire?.dispose();
    this.fire = undefined;
    for (const mesh of this.pools) mesh.count = 0;
    this.lineGeo.setDrawRange(0, 0);
  }

  draw(hf: HeightField, frame: ReplayTimelineFrame, replay: ParsedReplay, layers: ReplayLayers) {
    this.drawSmokes(hf, frame, layers);
    this.drawSupplies(hf, frame, layers);
    this.drawUnitsAndTracers(hf, frame, replay, layers);
    this.drawEffects(hf, frame, layers);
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
      const billow = 1 + .038 * Math.sin(age * .002 + sm.unitNetId);
      const h = is3d ? Math.min(34, hf.rules.smokeHeight * 1.42) * Math.sqrt(life) * billow : 1.5;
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

  private drawUnitsAndTracers(hf: HeightField, f: ReplayTimelineFrame, r: ParsedReplay, layers: ReplayLayers) {
    const { dummy, col } = this;
    const e = this.view.exag;
    const fire = this.view.mode === "3d" && layers.showTracers
      ? this.fire ??= new FireLayer(this.group) : undefined;
    this.fire?.begin();
    if (fire) for (let i = f.collapses.length - 1; i >= 0; i--) {
      const event = f.collapses[i];
      if (f.tMs - event.t >= DUST_MS) break;
      const { x, y } = event;
      if (x != null && y != null && hf.inside(x, y))
        fire.collapse(f.tMs - event.t, event.idx, x, hf.meshHeight(x, y) * e, y);
    }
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
      if (fire && u.track.flareT && layers.visible(u.track.netId, u.track.team)) {
        const { flareT, flareV, flareMax } = u.track;
        let lo = 0, hi = flareT.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (flareT[mid] <= f.tMs) lo = mid + 1;
          else hi = mid;
        }
        // 释放时的坐标固定在时间轴上，补给造成的数量增加不发射。
        for (let i = lo - 1; i >= 0 && f.tMs - flareT[i] < FLARE_MS; i--) {
          if (!flareV || flareV[i] >= (i ? flareV[i - 1] : flareMax ?? 0)) continue;
          const p = sampleUnitAt(u.track, flareT[i]);
          if (!p || p.inTransport || !hf.inside(p.x, p.y)) continue;
          const ground = hf.meshHeight(p.x, p.y) * e;
          fire.flare(f.tMs - flareT[i], i, p.x, ground + p.elev - hf.ground(p.x, p.y), p.y, p.yaw, ground);
        }
      }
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
        const shooter = r.unitByNetId.get(sh.shot.shooterNetId);
        if (!shooter || !layers.visible(shooter.netId, sh.team) || !layers.matchesCat(shooter) ||
            (layers.filterPlayerId !== null && layers.filterPlayerId !== shooter.clientId)) continue;
        const target = r.unitByNetId.get(sh.shot.targetNetId);
        if (target && !layers.visible(target.netId, target.team)) continue;
        const fade = Math.max(0.2, 1 - sh.ageMs / 1400);
        const ga = hf.meshHeight(sh.ax, sh.ay) * e + Math.max(3, sh.ae - hf.ground(sh.ax, sh.ay));
        const gb = hf.meshHeight(sh.bx, sh.by) * e + Math.max(3, sh.be - hf.ground(sh.bx, sh.by));
        const kind = fire && layers.siteVersion === ammoVersion ? gunForAmmo(sh.shot.weaponSlot) : undefined;
        if (fire && kind) {
          fire.gun(kind, sh.ageMs, sh.shot.t + shooter.netId, sh.ax, ga, sh.ay, sh.bx, gb, sh.by);
          continue;
        }
        const c = col.set(layers.colors.player(shooter.clientId, sh.team));
        pushLine(sh.ax, ga, sh.ay, sh.bx, gb, sh.by, c.r * fade, c.g * fade, c.b * fade, 1.0 * fade, 0.88 * fade, 0.35 * fade);
      }
      for (const m of f.missiles) {
        if (!hf.inside(m.x, m.y) ||
            (layers.filterPlayerId !== null && m.track.clientId !== layers.filterPlayerId)) continue;
        const tail = layers.team === "all" || m.track.team === layers.team
          ? 1 : layers.spottedMissiles.get(m.track.netId);
        if (!tail) continue;
        const px = m.x + (m.px - m.x) * tail, py = m.y + (m.py - m.y) * tail;
        const pe = m.elev + (m.pe - m.elev) * tail;
        if (!hf.inside(px, py)) continue;
        const gy0 = hf.meshHeight(px, py) * e + Math.max(4, pe - hf.ground(px, py));
        const gy1 = hf.meshHeight(m.x, m.y) * e + Math.max(4, m.elev - hf.ground(m.x, m.y));
        if (fire) {
          fire.missile(m.x, gy1, m.y, px, gy0, py);
          continue;
        }
        const c = col.set(layers.colors.player(m.track.clientId, m.track.team));
        pushLine(px, gy0, py, m.x, gy1, m.y, c.r, c.g, c.b, 1.0, 1.0, 1.0);
      }
    }
    this.fire?.end();
    (this.lineGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.lineGeo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    this.lineGeo.setDrawRange(0, lIdx * 2);
  }

  /** 沿用回放已公开的击毁事件，不从射击终点或伤害量推断命中。 */
  private drawEffects(hf: HeightField, frame: ReplayFrame, layers: ReplayLayers) {
    this.events.length = 0;
    for (const k of frame.recentKills) {
      const { x, y } = k.airborneLoss ?? k;
      if (!hf.inside(x, y) || !layers.visibleLoss(k)) continue;
      const altitude = k.airborneLoss ? Math.max(0, k.airborneLoss.elev - hf.ground(x, y)) : 0;
      this.events.push({
        kind: "destruction", atMs: k.t, seed: k.victimNetId,
        x, z: y, ground: hf.meshHeight(x, y) * this.view.exag + altitude,
      });
      if (this.events.length === MAX_DESTRUCTIONS) break;
    }
    this.effects.draw(this.events, frame.tMs, this.view.mode);
  }
}
