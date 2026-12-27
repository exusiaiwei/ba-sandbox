// 只持有回放的 WebGL 对象，按已取样的帧更新。选中、筛选、点亮与播放时钟均由调用方提供。
import * as THREE from "three";
import { getAppearance } from "./appearance";
import { baseRingGeometry } from "./board/base-ring";
import { iconTint } from "./icons";
import type { HeightField } from "./heightfield";
import type { View } from "./view";
import { DEFAULT_SUPPLY_R } from "./overlay";
import type { ReplayColors, Team } from "./replay-colors";
import { sampleUnitAt, trackUnitDef, type ParsedReplay, type ReplayFrame, type ReplayKill, type ReplayUnitTrack } from "./replay";
import type { VisualFrame } from "./replay-impacts.ts";
import { DUST_MS, FireLayer, FLARE_MS, gunForAmmo } from "./effects/fire.ts";
import { ArtilleryLayer } from "./effects/artillery.ts";
import { NuclearLayer, NUCLEAR_MS } from "./effects/nuclear.ts";
import { nuclearTrack, type NuclearEvent } from "./replay-nuclear.ts";
import { directTrack } from "./replay-direct.ts";
import { artilleryTrack } from "./replay-artillery.ts";
import { MotionLayer } from "./effects/motion.ts";
import { MAX_SMOKES, SmokeLayer } from "./effects/smoke.ts";
import { ammoVersion, nuclear } from "./effects/ammo.ts";
import { EffectsLayer, MAX_DESTRUCTIONS, type Destruction } from "./effects/layer.ts";
import { smokeRingTexture } from "./smoke-tex";
import {
  dioramaSupplyBeaconGeometry,
  dioramaSupplyGeometry,
  makeDioramaSupplyMaterial,
} from "./diorama-fx";

const MAX_UNITS = 512;
const MAX_SUPPLIES = 128;
const MAX_LINES = 1024;

interface ReplayLayers {
  colors: ReplayColors;
  selectedNetId: number | null;
  hoveredNetId: number | null;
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
  private smoke?: SmokeLayer;
  private motion?: MotionLayer;
  private readonly smokeRingMesh: THREE.InstancedMesh;
  private readonly supplyRingMesh: THREE.InstancedMesh;
  private readonly supplyFillMesh: THREE.InstancedMesh;
  private readonly supplyPileMesh: THREE.InstancedMesh;
  private readonly supplyBeaconMesh: THREE.InstancedMesh;
  private fire?: FireLayer;
  private artillery?: ArtilleryLayer;
  private nuclear?: NuclearLayer;
  private blasts?: { replay: ParsedReplay; hf: HeightField; events: NuclearEvent[] };
  private rounds?: ReturnType<typeof artilleryTrack> & { direct: ReturnType<typeof directTrack> };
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

    // 1. 单位定位细环
    const uMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: .78, depthWrite: false });
    this.unitMesh = this.pool(baseRingGeometry(5.9), uMat, MAX_UNITS, 6);
    this.unitMesh.name = "replay-bases";

    // 2. 低模立体高耸棉絮烟幕（与低模树同宗平直着色 + 地面精确 LOS 虚线遮蔽环）
    const sPlane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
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
    this.artillery?.dispose();
    this.artillery = undefined;
    this.nuclear?.dispose();
    this.nuclear = undefined;
    this.blasts = undefined;
    this.rounds = undefined;
    this.motion?.dispose();
    this.motion = undefined;
    this.smoke?.dispose();
    this.smoke = undefined;
    for (const mesh of this.pools) mesh.count = 0;
    this.lineGeo.setDrawRange(0, 0);
  }

  draw(hf: HeightField, frame: VisualFrame, replay: ParsedReplay, layers: ReplayLayers) {
    this.drawSmokes(hf, frame, layers);
    this.drawSupplies(hf, frame, layers);
    this.drawUnitsAndTracers(hf, frame, replay, layers);
    this.drawEffects(hf, frame, layers);
    this.drawNuclear(hf, frame.tMs, replay, layers);
  }

  private drawNuclear(hf: HeightField, now: number, replay: ParsedReplay, layers: ReplayLayers) {
    this.nuclear?.begin();
    if (layers.showTracers && layers.siteVersion === ammoVersion) {
      if (this.blasts?.replay !== replay || this.blasts.hf !== hf) {
        this.blasts = { replay, hf, events: nuclearTrack(replay, hf, layers.siteVersion) };
      }
      // 双方都能看到爆炸，不在命中前透露坐标、发射平台或隐藏弹道。
      for (const event of this.blasts.events) {
        if (now < event.atMs) break;
        if (now - event.atMs >= NUCLEAR_MS ||
            (layers.filterPlayerId !== null && event.clientId !== layers.filterPlayerId)) continue;
        this.nuclear ??= new NuclearLayer(this.group);
        const { x, z } = event;
        this.nuclear.draw(x, hf.meshHeight(x, z) * this.view.exag, z, now - event.atMs, event.seed, this.view.mode);
      }
    }
    this.nuclear?.end();
  }

  private drawSmokes(hf: HeightField, f: ReplayFrame, layers: ReplayLayers) {
    const { dummy, col } = this;
    const e = this.view.exag;
    // 1. 绘制活跃烟幕和地面边界环
    const smList = layers.showSmokes ? f.smokes : [];
    const sCount = Math.min(MAX_SMOKES, smList.length);
    const is3d = this.view.mode === "3d";
    if (sCount) this.smoke ??= new SmokeLayer(this.group);
    this.smoke?.begin();
    for (let i = 0; i < sCount; i++) {
      const sm = smList[i];
      const g = hf.meshHeight(sm.x, sm.y) * e;
      const age = f.tMs - sm.t;
      const rem = sm.endT - f.tMs;
      this.smoke!.puff(sm.x, g, sm.y, sm.r, Math.min(34, hf.rules.smokeHeight * 1.42),
        sm.unitNetId * 1.73 + sm.t * .0013, age, rem, sm.source === "arty", layers.brief, !is3d);
      col.set(layers.brief ? 0x96aabf : sm.source === "arty" ? 0xe0ecfa : 0xf4f6f8);
      dummy.position.set(sm.x, g + 2.4, sm.y);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(sm.r, 1, sm.r);
      dummy.updateMatrix();
      this.smokeRingMesh.setMatrixAt(i, dummy.matrix);
      this.smokeRingMesh.setColorAt(i, col);
    }
    this.smoke?.end();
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

  private drawUnitsAndTracers(hf: HeightField, f: VisualFrame, r: ParsedReplay, layers: ReplayLayers) {
    const { dummy, col } = this;
    const e = this.view.exag;
    const fire = this.view.mode === "3d" && layers.showTracers
      ? this.fire ??= new FireLayer(this.group) : undefined;
    this.fire?.begin();
    const motion = fire ? this.motion ??= new MotionLayer(this.group) : undefined;
    this.motion?.begin();
    if (fire) for (let i = f.collapses.length - 1; i >= 0; i--) {
      const event = f.collapses[i];
      if (f.tMs - event.t >= DUST_MS) break;
      const { x, y } = event;
      if (x != null && y != null && hf.inside(x, y))
        fire.collapse(f.tMs - event.t, event.idx, x, hf.meshHeight(x, y) * e, y, event.footprints);
    }
    // 3. 悬停、选中与空中投影共用一枚定位环。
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

    for (const u of f.displayUnits) {
      if (u.inTransport) continue;
      if (!layers.matchesCat(u.track)) continue;
      if (layers.hideUnit(u.track.netId, u.track.team)) continue;
      if (layers.filterPlayerId !== null && u.track.clientId !== layers.filterPlayerId) continue;
      if (!hf.inside(u.x, u.y)) continue;
      if (fire && !u.falling && u.track.flareT && layers.visible(u.track.netId, u.track.team)) {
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
      const g = hf.meshHeight(u.x, u.y) * e;
      const alt = Math.max(0, u.elev - hf.ground(u.x, u.y));
      const type = trackUnitDef(u.track)?.type;
      if (motion && !u.falling && !u.inBuilding && layers.visible(u.track.netId, u.track.team)) {
        const tr = u.track;
        if (type === "Vehicle" && alt < 4 && tr.t.length > 1 && f.tMs - tr.t[tr.t.length - 1] < 2800) {
          motion.vehicle(hf, e, f.tMs, tr.netId, t => sampleUnitAt(tr, t));
        } else if (type === "Helicopter" && alt < 28) {
          motion.rotor(hf, e, f.tMs, tr.netId, u.x, u.y, alt);
        }
      }
      // 低空也标出投影点，机身高于环面后才连接垂线。缺少定义时沿用录像高度判定。
      const projected = type === "Plane" || type === "Helicopter" ? alt > 0 : !type && alt > 12;
      const selected = u.track.netId === layers.selectedNetId;
      if (!projected && !selected && u.track.netId !== layers.hoveredNetId) continue;
      const tint = iconTint(layers.colors.player(u.track.clientId, u.track.team));
      const base = g + 2.2 + (u.inBuilding ? hf.building(u.x, u.y) : 0);
      if (uIdx < MAX_UNITS) {
        dummy.position.set(u.x, base, u.y);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        this.unitMesh.setMatrixAt(uIdx, dummy.matrix);
        this.unitMesh.setColorAt(uIdx++, col.set(selected ? getAppearance().board.accent : tint));
      }
      if (projected && g + alt > base) {
        const c = col.set(tint);
        pushLine(u.x, base, u.y, u.x, g + alt, u.y, c.r * 0.4, c.g * 0.4, c.b * 0.4, c.r, c.g, c.b);
      }
    }
    flush(this.unitMesh, uIdx);

    // 直射、曲射都可能跨越开火提示的 1.4 秒窗口。仅在站点目录下解释弹药编号。
    const detailed = fire && layers.siteVersion === ammoVersion && r.shots?.length;
    if (detailed && (this.rounds?.replay !== r || this.rounds.hf !== hf)) {
      this.rounds = { ...artilleryTrack(r, hf), direct: directTrack(r, hf) };
    }
    const rounds = detailed ? this.rounds : undefined;
    const artillery = rounds?.shots.size ? this.artillery ??= new ArtilleryLayer(this.group) : undefined;
    this.artillery?.begin();
    const visibleShooter = (id: number) => {
      const shooter = r.unitByNetId.get(id);
      return shooter && layers.visible(shooter.netId, shooter.team) && layers.matchesCat(shooter) &&
        (layers.filterPlayerId === null || layers.filterPlayerId === shooter.clientId) ? shooter : undefined;
    };
    if (artillery && rounds) rounds.at(f.tMs, (round, age) => {
      if (visibleShooter(round.shot.shooterNetId)) artillery.draw(round, age, e);
    });
    this.artillery?.end();
    if (fire && rounds) rounds.direct.at(f.tMs, (round, age) => {
      if (!visibleShooter(round.shot.shooterNetId)) return;
      const target = r.unitByNetId.get(round.shot.targetNetId);
      if (target && !layers.visible(target.netId, target.team)) return;
      fire.direct(round, age, e);
    });

    // 4. 火力弹道（按射手玩家色过渡到弹头亮黄）与导弹尾迹
    if (layers.showTracers) {
      for (const sh of f.shots) {
        if (layers.siteVersion === ammoVersion && nuclear.has(sh.shot.weaponSlot)) continue;
        if (!hf.inside(sh.ax, sh.ay) || !hf.inside(sh.bx, sh.by)) continue;
        if (rounds?.shots.has(sh.shot) || rounds?.direct.shots.has(sh.shot)) continue;
        const shooter = visibleShooter(sh.shot.shooterNetId);
        if (!shooter) continue;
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
    this.motion?.end();
    (this.lineGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (this.lineGeo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    this.lineGeo.setDrawRange(0, lIdx * 2);
  }

  /** 沿用回放已公开的击毁事件，不从射击终点或伤害量推断命中。 */
  private drawEffects(hf: HeightField, frame: VisualFrame, layers: ReplayLayers) {
    this.events.length = 0;
    for (const { loss, t, x, y } of frame.impacts) {
      if (!hf.inside(x, y) || !layers.visibleLoss(loss)) continue;
      this.events.push({
        kind: "destruction", atMs: t, seed: loss.victimNetId,
        x, z: y, ground: hf.meshHeight(x, y) * this.view.exag,
      });
      if (this.events.length === MAX_DESTRUCTIONS) break;
    }
    this.effects.draw(this.events, frame.tMs, this.view.mode);
  }
}
