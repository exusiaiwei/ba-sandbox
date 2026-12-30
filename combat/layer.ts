import { opticsRange, type Unit, type Encounter } from "./engine/engagement.ts";
import { eye } from "./helicopters.ts";
import { RoomTracks } from "./room-view-state.ts";
import { canControl, type Control } from "./drill-orders.ts";
import { canCommand, observed, type Perspective } from "./perspective.ts";
import { TeamFog, type GroundObserver } from "../src/team-fog";
import { crowdedNames, type AirLabel } from "./air-labels.ts";
import { position } from "./engine/drill-flight.ts";
import type { UnitCatalog } from "../src/units";
import { unitIcon } from "../src/icons";
import type { Mark } from "../src/scene-contract.ts";
import { COLORS } from "../src/mark-colors.ts";
import { FOREST } from "../src/heightfield";
import { packCrit } from "../src/unit-status.ts";
import { BoardLayer } from "../src/board/layer";
import { createPiece, type Piece } from "../src/board/renderer";
import type { MiniMark } from "../src/minis";
import { combatEffects } from "./effects";
import type { Point } from "../src/route";
import type { View } from "../src/view";
import type { localBoard } from "../src/main";
import type { UI } from "./input";
import type { Session } from "./session";
import { createGroundFireDiorama, createBuildingFireDiorama, type AnimatedDioramaHandle } from "../src/diorama-fx";

export type Preview = ReturnType<NonNullable<typeof localBoard>["beginPreview"]>;
export type Box = { x: number; y: number; x2: number; y2: number };

// View owns permanent frame hooks. Reuse one per view and detach the current
// layer on exit so repeated room visits never retain past battle sessions.
const smoothing = new WeakMap<View, (() => void) | undefined>();

export function createLayer(view: View, preview: Preview, session: Session, catalog: UnitCatalog, follower = false) {
  const { houses } = session;
  const roofs = new Map<number, Unit[]>();
  const fires = new Map<string,AnimatedDioramaHandle>();
  let perspective: Perspective = "all", control: Control = "all";
  let fog: TeamFog | undefined;
  let lastPaint = -Infinity, paintedSim: Encounter | undefined;
  let effects = "";
  function syncFog(units:Unit[], side:Perspective) {
    if (side === "all") {
      fog?.hide();
      return;
    }
    const now = performance.now();
    // Only the shaded ground is throttled. Models, hit tests and plates use
    // the combat scan immediately, even while paused or stepping a frame.
    if (side === perspective && paintedSim === session.sim && session.running && now-lastPaint < 240) return;
    lastPaint = now;
    if (side !== perspective || paintedSim !== session.sim) fog?.invalidate();
    paintedSim = session.sim;
    if (!fog) {
      fog = new TeamFog(view, view.overlay);
      fog.build();
    }
    const observers: GroundObserver[] = [];
    for (const u of units) {
      if (u.team !== side || !u.card.optics) continue;
      const b = houses.current(u);
      observers.push({ x:u.pos[0], y:u.pos[1], eye:b?.eye || eye(u), optics:opticsRange(u),
        inBuilding:!!b, footprints:b?.footprints });
    }
    fog.paint(observers, houses.smoke);
  }
  function syncEffects(sim:Encounter, depots:ReturnType<typeof observed>["depots"]) {
    const marks:Mark[] = houses.smoke.map(({x,y,r},i)=>({
      type:"smoke", id:"puff/"+i, pts:[[x,y]], r, color:"neutral", map:preview.map, at:0,
    }));
    for (const d of depots) marks.push({
      type:"supply", id:d.id, pts:[d.pos], r:d.radius, color:d.team==="A"?"own":"enemy", map:preview.map, at:0,
    });
    const key = JSON.stringify(marks);
    if (key !== effects) { preview.showEffects(marks); effects=key; }
    const active = new Set<string>();
    for (const f of sim.infantry.fires) {
      const [x,y]=f.point;
      const b=preview.garrisonAt(f.point);
      const id=b?"roof/"+b.idx:"fire/"+x+"/"+y;
      active.add(id);
      if(fires.has(id)) continue;
      const handle=b ? createBuildingFireDiorama(b.footprints, preview.hf.meshHeight(b.x,b.y), b.standH)
        : createGroundFireDiorama(x,preview.hf.meshHeight(x,y),y,f.gun.fire!.hp);
      view.overlay.add(handle.group);
      fires.set(id,handle);
    }
    for (const [id,f] of fires) {
      if(active.has(id)) f.update(sim.time);
      else { f.group.removeFromParent(); f.dispose(); fires.delete(id); }
    }
  }
  const root = document.createElement("div");
  root.className = "battle-layer";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  root.append(canvas);
  view.canvas.parentElement!.append(root);
  const board = new BoardLayer<string>(root, () => view.requestRender());
  const visuals = combatEffects(view, root);
  const items = new Map<string, { id: string; el: HTMLElement; mark: MiniMark; piece: Piece }>();

  const tracks = follower ? new RoomTracks() : undefined;
  let tracked: Encounter | undefined, mode = view.mode, moving = false;
  function advance() {
    if (!tracks || !moving) return;
    const now = performance.now();
    for (const { id, mark } of items.values()) {
      if (mark.roof !== undefined) continue;
      const pose = tracks.sample(id, now);
      if (!pose) continue;
      mark.pts[0] = pose.pos;
      mark.yaw = -pose.heading;
      if (mark.liveAltitude !== undefined) mark.liveAltitude = pose.altitude;
    }
    moving = tracks.moving(now);
    view.requestRender();
  }
  if (tracks) {
    // Update before Miniatures.layout. The 3D model, plate and hit test all
    // read this same mark; no interpolated value is fed back to the session.
    if (!smoothing.has(view)) view.onFrameStart(() => smoothing.get(view)?.());
    smoothing.set(view, advance);
  }

  let rosterVersion = 0, iconsChanged = false;
  function syncRoster(units: Unit[]) {
    // The simulation may notify us after the view has drawn this frame.
    // Keep survivor nodes and the canvas attached, even across a kill or spawn.
    const live = new Set(units.map(u => u.id));
    let changed = false;
    for (const [id, item] of items) {
      if (live.has(id)) continue;
      item.piece.dispose();
      item.el.remove();
      items.delete(id);
      changed = true;
    }
    for (const u of units) {
      const color = u.team === "A" ? "own" : "enemy";
      const old = items.get(u.id);
      if (!iconsChanged && old && old.mark.unitId === u.card.id && old.mark.color === color && old.mark.mods === u.card.mods) continue;
      old?.piece.dispose();
      old?.el.remove();
      changed = true;
      const def = catalog.resolve(u.card.id, u.card.mods)!;
      const mark: Mark = { id: u.id, map: preview.map, type: "unit", pts: [u.pos], color,
        unitId: def.id, mods:u.card.mods, yaw: -u.heading, at: 0 };
      const el = document.createElement("div");
      el.className = "battle-unit rlbl " + color;
      el.style.display = "none";
      el.classList.toggle("aircraft", !!u.flight);
      el.dataset.unit = u.id;
      el.style.setProperty("--c", COLORS[color].hex);
      const piece = createPiece(el, { mode: "replay", icon: unitIcon(def, color, 18), name: def.name });
      // Use the same anchor, inset, selected offset and clip as health.
      const progress = document.createElement("span");
      progress.className = "mh-hp exit-meter";
      progress.innerHTML = "<i></i>";
      (el.querySelector(".mini-hud, .side-frame") ?? el).append(progress);
      root.append(el);
      items.set(u.id, { id: u.id, el, mark, piece });
    }
    iconsChanged = false;
    if (changed) {
      rosterVersion++;
      preview.show(units.map(u => items.get(u.id)!.mark));
    }
  }

  function sync(side: Perspective, role: Control = side) {
    control = role;
    const sim=session.sim, { units, depots }=observed(session,side);
    if (tracks) {
      const now = performance.now();
      tracks.sync({ tick:sim.time, time:sim.time, paused:!session.running, units:units.map(u => ({
        id:u.id, team:u.team, unitId:u.card.id, hp:u.hp, pos:[...u.pos],
        heading:u.heading, altitude:u.air?.height, roof:houses.current(u)?.standH,
      })) }, now, tracked !== sim || side !== perspective || mode !== view.mode);
      tracked = sim;
      mode = view.mode;
      moving = tracks.moving(now);
    }
    syncFog(units,side);
    perspective=side;
    syncRoster(units);
    syncEffects(sim,depots);
    const loaded = new Set(sim.units.filter(u=>u.hp && u.carrierId).map(u=>u.carrierId));
    roofs.clear();
    for (const u of units) {
      const item = items.get(u.id);
      if (!item) continue;
      item.mark.alt = u.air?.mode;
      if (!moving || item.mark.liveAltitude === undefined) item.mark.liveAltitude = u.air?.height;
      item.mark.liveBank = u.flight?.bank;
      item.mark.livePitch = u.flight?.pitch;
      const b = houses.current(u);
      if (!moving || b || item.mark.roof !== undefined) {
        item.mark.pts[0] = u.pos;
        item.mark.yaw = -u.heading;
      }
      item.mark.roof = b?.standH;
      const exit = houses.exitProgress(u);
      const progress = exit ?? (u.radarPending && u.card.radar
        ? Math.max(0, 1 - (u.radarReady - sim.time) / u.card.radar.delay) : undefined);
      item.el.classList.toggle("exiting", exit !== undefined);
      item.el.classList.toggle("radar-starting", !!u.radarPending);
      if (progress !== undefined) item.el.style.setProperty("--exit-progress", progress * 100 + "%");
      else item.el.style.removeProperty("--exit-progress");
      const levels = u.parts?.levels;
      const bits = levels ? packCrit(levels.火控, levels.装填, levels.观瞄, levels.机动) : 0;
      const supply = u.card.support?.points;
      const empty = u.ammo.filter(n => n === 0).length;
      item.piece.update({
        hpPct: 100 * u.hp / u.card.hp,
        stressPct: 100 * u.pressure / (u.card.maxStress || 1),
        crit: u.squad ? 0 : bits,
        flank: {
          inForest: !b && !u.air && preview.hf.cover(...u.pos) === FOREST,
          ifvSupplyTier: !supply ? 0 : u.supply<=.5 ? 3 : u.supply<=supply*.3 ? 2 : 1,
          flareTier: !u.cm || !u.card.defense?.count ? 0 : !u.cm.count ? 2 : u.cm.count<=Math.max(2,Math.floor(u.card.defense.count*.25)) ? 1 : 0,
          weaponsOff:u.weaponsOff, holdFire:u.returnFire, radarActive:u.radar, cargoInfantry:loaded.has(u.id),
          sprintActive:u.sprintEnd>sim.time,
          ammoTier: empty ? empty === u.ammo.length ? 2 : 1 : 0,
        },
      });
      if (b) {
        if (!roofs.has(b.idx)) roofs.set(b.idx, []);
        roofs.get(b.idx)!.push(u);
      }
    }
    // Keep the simulated shoot position common. Spread only the miniatures
    // and screen labels so that each squad remains independently selectable.
    for (const group of roofs.values()) {
      if (group.length < 2) continue;

      const b = houses.current(group[0])!;
      const f = b.footprints.find(f => Math.hypot(f.wx - b.x, f.wz - b.y) < 1);
      group.forEach((u, i) => {
        const item = items.get(u.id)!;
        const n = i - (group.length - 1) / 2;
        if (f) {
          const alongZ = f.hz > f.hx;
          const sign = (alongZ ? f.s : f.c) < 0 ? -1 : 1;
          const d = n * sign * Math.min(12, Math.max(f.hx, f.hz) * 1.25 / (group.length - 1));
          item.mark.pts[0] = alongZ ? [b.x + f.s * d, b.y + f.c * d] : [b.x + f.c * d, b.y - f.s * d];
        }
      });
    }
    visuals.sync(sim, units, side);
    view.requestRender();
  }

  function wakes(sim:Encounter) {
    for(const u of sim.units) {
      if (!u.hp || !u.flight || !items.has(u.id)) continue;
      const path=u.flight.trail;
      const mark = items.get(u.id)!.mark;
      const p=view.project(...mark.pts[0],mark.liveAltitude!/view.exag);
      if (!p.visible || !path.length) continue;
      const a=view.project(...path[0].p,path[0].h/view.exag);
      const grad=ctx.createLinearGradient(a.x,a.y,p.x,p.y);
      grad.addColorStop(0,"#ffffff00");
      grad.addColorStop(1,u.flight.boost?"#ffcb71e6":"#edffffbc");
      ctx.strokeStyle=grad;
      ctx.lineWidth=u.flight.boost?2.4:1.7;
      ctx.beginPath();
      ctx.moveTo(a.x,a.y);
      for(const sample of path) {
        const pos=view.project(...sample.p,sample.h/view.exag);
        ctx.lineTo(pos.x,pos.y);
      }
      ctx.lineTo(p.x,p.y);
      ctx.stroke();
    }
  }

  function segment(a: Point, b: Point, stroke: string, width: number) {
    const p = view.project(...a, 2), q = view.project(...b, 2);
    if (!p.visible && !q.visible) return;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
    ctx.stroke();
  }
  function draw(sim: Encounter, chosen: Unit[], box?: Box, arrow?: Box, mission?:UI["mission"]) {
    const dpr = Math.min(2, devicePixelRatio), w = root.clientWidth, h = root.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    fog?.refresh3D();
    wakes(sim);
    ctx.setLineDash([5, 5]);
    for (const u of chosen) {
      const mark = tracks && items.get(u.id)?.mark;
      let a = mark?.pts[0] ?? u.pos;
      const pursuit = u.flight?.target && sim.units.find(v=>v.id===u.flight!.target && v.hp && v.seen);
      if (pursuit) {
        const dest = tracks && items.get(pursuit.id)?.mark;
        const from=view.project(...a,(mark?.liveAltitude ?? u.air!.height)/view.exag);
        a=dest?.pts[0] ?? pursuit.pos;
        const to=view.project(...a,(dest?.liveAltitude ?? pursuit.air?.height ?? 2)/view.exag);
        ctx.strokeStyle="#ffe0a2ce";
        ctx.lineWidth=1.4;
        ctx.beginPath();
        ctx.moveTo(from.x,from.y);
        ctx.lineTo(to.x,to.y);
        ctx.stroke();
      }
      for (const order of [u.order, ...u.queue ?? []]) {
        if (!order || pursuit && order===u.order) continue;
        if (order.strike) {
          const {start,end,length}=order.strike;
          segment(a,start,"#ffe0a2",1.4);
          ctx.setLineDash([]);
          if(length) segment(start,end,"#ffab63",2.5);
          const p=view.project(...end,2);
          ctx.beginPath();
          ctx.arc(p.x,p.y,5,0,Math.PI*2);
          ctx.strokeStyle="#ffcb82";
          ctx.lineWidth=1.6;
          ctx.stroke();
          ctx.setLineDash([5,5]);
          a=end;
          continue;
        }
        if (order.force) {
          segment(a, order.force.point, "#ffad68", 1.8);
          const end=order.force.mission?.end;
          if(end) segment(order.force.point,end,"#ffad68",2);
          continue;
        }
        for (const b of order.path.slice(order === u.order ? u.next : 1)) {
          segment(a, b, "#ffe0a2", 1.8);
          a = b;
        }
      }
    }
    ctx.setLineDash([]);
    if(mission?.start) {
      const first=view.project(...mission.start,2);
      ctx.strokeStyle="#ffdc93";
      ctx.lineWidth=2;
      ctx.beginPath();
      ctx.arc(first.x,first.y,6,0,Math.PI*2);
      ctx.stroke();
    }
    if(arrow && mission?.pattern==="point") {
      const {x,y,x2,y2}=arrow;
      ctx.strokeStyle="#ffcf72dc";
      ctx.fillStyle="#ffcf7222";
      ctx.beginPath();
      ctx.arc(x,y,Math.hypot(x2-x,y2-y),0,Math.PI*2);
      ctx.fill();
      ctx.stroke();
    } else if (arrow) {
      ctx.strokeStyle = "#ffdc93";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const { x, y, x2, y2 } = arrow;
      const heading = Math.atan2(y2 - y, x2 - x);
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
      for (const offset of [-.5, .5]) {
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - 11 * Math.cos(heading + offset), y2 - 11 * Math.sin(heading + offset));
      }
      ctx.stroke();
    }
    for (const u of sim.units) {
      const aim = u.designation;
      if (!aim || !u.hp || !canCommand(perspective,u)) continue;
      if ("id" in aim && !items.has(aim.id)) continue;
      const dest="point" in aim ? aim.point : sim.units.find(v=>v.id===aim.id)?.pos;
      if (dest) segment(u.pos,dest,"#a4ed80cb",1.3);
    }
    visuals.project(sim);
    // A brief ground footprint for each detonation, including blind drops.
    // Time comes from the simulation, so pausing and seeking preserve it.
    for(let i=sim.events.length-1;i>=0;i--) {
      const e=sim.events[i], age=sim.time-e.time;
      if(age>.8) break;
      if(visuals.nuclear(e) || !e.blast || (perspective!=="all" && !items.has(e.who))) continue;
      const t=age/.8, [x,y]=e.point, radius=e.blast*(1-(1-t)**3);
      ctx.beginPath();
      for(let j=0;j<=32;j++) {
        const a=j*Math.PI/16;
        const p=view.project(x+radius*Math.cos(a),y+radius*Math.sin(a),2);
        if(!j) ctx.moveTo(p.x,p.y); else ctx.lineTo(p.x,p.y);
      }
      ctx.fillStyle=`rgba(255,173,78,${.48*(1-t)**2})`;
      ctx.strokeStyle=`rgba(255,221,153,${.9*(1-t)})`;
      ctx.lineWidth=1.5;
      ctx.fill();
      ctx.stroke();
    }
    // Trace only the travelled part of a live projectile, including a miss.
    for (const shot of sim.shots) {
      if (perspective!=="all" && !items.has(shot.from)) continue;
      const age = Math.min(shot.duration, sim.time - shot.start);
      const project = (t: number) => {
        const p = position(shot, t);
        const z = shot.altitude + t * (shot.climb - .5 * shot.gravity * t);
        return view.project(...p, (z - preview.hf.meshHeight(...p))/view.exag);
      };
      const airborne=shot.missile ?? shot.drop;
      const trail = airborne?.trail?.length ? airborne.trail : undefined;
      const airPoint = ([x,y,z]:[number,number,number]) => view.project(x,y,(z-preview.hf.meshHeight(x,y))/view.exag);
      const tip = trail ? airPoint(airborne!.pos) : project(age);
      const tail = trail ? airPoint(trail[0]) : project(Math.max(0, age - .12));
      if (!tip.visible) continue;
      const light = ctx.createLinearGradient(tail.x, tail.y, tip.x, tip.y);
      light.addColorStop(0, "#ffae4100");
      if (trail) light.addColorStop(.7, "#ffbd68db");
      light.addColorStop(1, "#fff3ba");
      ctx.strokeStyle = light;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y);
      if (trail) for (let i=1;i<trail.length;i++) {
        const q=airPoint(trail[i]);
        ctx.lineTo(q.x,q.y);
      }
      ctx.lineTo(tip.x, tip.y);
      ctx.stroke();
      ctx.fillStyle = "#fff8d5";
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    board.beginFrame();
    const airLabels: (AirLabel & {el: HTMLElement})[] = [];
    for (const u of sim.units) {
      const item = items.get(u.id);
      if (!item || houses.current(u)) continue;
      const { el, mark } = item;
      const p = view.project(...mark.pts[0], preview.topOf(mark) / view.exag);
      if (!p.visible) continue;
      const x = p.x, y = p.y - 5;
      const selected = chosen.includes(u);
      if (u.flight) {
        airLabels.push({el, x, y, selected, muted:el.classList.contains("crowded-name"),
          width:Math.max(44,Math.min(126,u.card.name.length*6.4+10))});
      }
      item.piece.update({selected, firing: sim.time - u.lastFire < .24});
      board.place(item,x,y);
    }
    for (const [id, group] of roofs) {
      const first=group[0], b=houses.current(first)!;
      const p=view.project(b.x,b.y,preview.topOf(items.get(first.id)!.mark)/view.exag);
      if (!p.visible) continue;
      if (group.length === 1) {
        const item=items.get(first.id)!;
        item.piece.update({selected:chosen.includes(first), firing: sim.time-first.lastFire < .24});
        board.place(item,p.x,p.y-5,{solo:true});
        continue;
      }
      const contested=sim.infantry.contested(first);
      board.placeRoof(String(id),id,p.x,p.y-5,group.map(u=>{
        const item=items.get(u.id)!;
        return { ...item, selected:chosen.includes(u), firing:sim.time-u.lastFire < .24,
          men:u.squad?.people.length ?? 0, maxMen:u.card.roster?.length, color:COLORS[item.mark.color].hex,
          alert:u.hp < u.card.hp || u.pressure >= u.card.maxStress/2,
          contested, leaving:houses.exitProgress(u)!==undefined };
      }));
    }
    board.endFrame();
    for (const {el} of items.values()) if (!board.has(el)) el.style.display="none";
    const selection = box ? inBox(box) : new Set<string>();
    for (const u of sim.units) if (!canControl(control,u)) selection.delete(u.id);
    board.highlight(selection);
    const muted = crowdedNames(airLabels);
    for (const plate of airLabels) plate.el.classList.toggle("crowded-name", muted.has(plate));
    if (box) {
      ctx.fillStyle = "#ffcf7219";
      ctx.strokeStyle = "#ffdc93";
      ctx.lineWidth = 1;
      ctx.fillRect(box.x, box.y, box.x2 - box.x, box.y2 - box.y);
      ctx.strokeRect(box.x, box.y, box.x2 - box.x, box.y2 - box.y);
    }
  }

  function inBox(b: Box) {
    return board.inRect(Math.min(b.x,b.x2), Math.min(b.y,b.y2), Math.max(b.x,b.x2), Math.max(b.y,b.y2));
  }
  function onPlate(u: Unit, x: number, y: number) {
    const el = items.get(u.id)?.el;
    if (!el || !board.has(el) || el.classList.contains("roof-stacked")) return false;
    const r = el.classList.contains("crowded-name")
      ? el.querySelector(".ms")!.getBoundingClientRect() : el?.getBoundingClientRect();
    return r && x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 5;
  }
  function hits(units: Unit[], b: Box, click: boolean) {
    if (!click) { const ids=inBox(b); return units.filter(u=>ids.has(u.id)); }
    const found = units.filter(u => {
      const item = items.get(u.id);
      if (!item || !board.has(item.el) || item.el.classList.contains("roof-stacked")) return false;
      const base = view.project(...item.mark.pts[0], (item.mark.liveAltitude ?? item.mark.roof ?? 0) / view.exag);
      return onPlate(u, b.x, b.y) || Math.hypot(b.x - base.x, b.y - base.y) <= 16;
    });
    if (found.length > 1) {
      // Prefer the closest silhouette when plates overlap, e.g. after unloading.
      const distance = (u: Unit) => {
        const r = items.get(u.id)!.el.querySelector(".ms")!.getBoundingClientRect();
        return Math.hypot(r.left + r.width/2 - b.x, r.top + r.height/2 - b.y);
      };
      return found.map(u=>({u,d:distance(u)})).sort((a,b)=>a.d-b.d).map(({u})=>u);
    }
    return found;
  }
  function visibleType(units: Unit[], hit: Unit) {
    return units.filter(u => u.team === hit.team && u.card.id === hit.card.id && items.has(u.id) && board.has(items.get(u.id)!.el) && u.hp);
  }
  function hover(u?: Unit) {
    board.hover(u && items.get(u.id)?.el.dataset.roofKey);
  }
  function invalidateIcons() { iconsChanged = true; }
  return { sync, draw, hits, onPlate, visibleType, hover, invalidateIcons, get rosterVersion() { return rosterVersion; }, close() {
    if (smoothing.get(view) === advance) smoothing.set(view, undefined);
    for (const f of fires.values()) { f.group.removeFromParent(); f.dispose(); }
    fog?.dispose();
    visuals.dispose();
    board.clear();
    for (const item of items.values()) item.piece.dispose();
    fires.clear();
    root.remove();
  } };
}
