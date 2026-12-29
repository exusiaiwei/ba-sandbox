import { MOUSE } from "three";
import { closePopovers } from "../src/shell-ui";
import { canCommand, type Perspective } from "./perspective.ts";
import type { View } from "../src/view";
import type { Point } from "../src/route";
import { COLORS } from "../src/mark-colors.ts";
import { tacticalCursorCss, type CursorKind } from "../src/game-icons";
import { eye } from "./helicopters.ts";
import { FOREST } from "../src/heightfield";
import type { Sandbox } from "./live";
import type { FireMission } from "./commands";
import { command, distance, type Unit } from "./engine/engagement.ts";
import { formation, selectUnits } from "./engine/drill-orders.ts";
import { assault, canEngage, doubleClick, dragFacing, fireGate, type Click, type Mode } from "./commands.ts";

import type { createLayer, Box, Preview } from "./layer";

export type UI = {
  perspective: Perspective;
  mission: { ammo: FireMission["ammo"]; duration: FireMission["duration"]; pattern:"point"|"line"|"creeping"; start?:Point };
  reinforcement?: { place: (point:Point, repeat:boolean)=>Promise<void>; cancel:()=>void };
  pinned?: boolean;
  units: Unit[];
  strikeCount?:number;
  strikeAmmo?:number;
  mode?: Mode | "bomb" | "precision" | "strafe" | "mission" | "laser" | "load" | "unload" | "reinforce";
  box?: Box;
  arrow?: Box;
};
type Context = {
  selection: UI; view: View; board: Preview; models: ReturnType<typeof createLayer>;
  world: Sandbox;
  update: () => void; notify: (message: string) => void; signal: AbortSignal;
};

export function bindOrders(ctx: Context) {
  const { selection, view, board, models, world, update, notify, signal } = ctx;
  const { houses, plans } = world.session;
  const encounter = () => world.session.sim;
  const field = () => world.session.field;
  const canvas = view.canvas;
  const capture = { capture: true, signal };
  const groups = new Map<string, string[]>();
  let tabGroup: Unit[] = [], tabIndex = -1;
  let previous: Click | undefined;
  let trackingTime = -1;
  function track() {
    const sim = encounter();
    if (sim.time === trackingTime || sim.finished) return;
    trackingTime = sim.time;
    for (const u of field()) {
      if (!u.hp || u.flight || !u.order?.focus || u.routing) continue;
      const v = sim.units.find(v => v.hp && v.id === u.order!.focus);
      if (!v?.seen) continue;
      const b = houses.current(v);
      if (b && assault(u, v, b, board.hf)) {
        void plans.redirect(u, houses.target(b), true);
      } else if (!u.lock && !canEngage(u, v, houses.terrain) &&
          (u.order.stationary || distance(u.order.path.at(-1)!, v.pos) > 10)) {
        void plans.redirect(u, v.pos, false);
      }
    }
  }
  let gesture: { rect: Box; time: number; pointer: number; button: number; select: boolean } | undefined;
  let controls = view.controls;
  let oldMiddle = controls.mouseButtons.MIDDLE;
  let pinned = false, held = false, lastSight = "";
  let cursor: Point | undefined;
  function sight(action?: "toggle" | "hold" | "release") {
    if (action === "toggle") selection.pinned = pinned = !pinned;
    if (action === "hold") held = true;
    if (action === "release") held = false;
    const u = selection.units[0];
    const point = held && cursor ? view.pick(...cursor) : pinned ? u?.pos : null;
    const def = u && world.environment.catalog.resolve(u.card.id, u.card.mods);
    if (!point || !def) {
      if (lastSight) board.clearSight();
      lastSight = "";
      return;
    }
    const b = held ? board.garrisonAt(point) : houses.current(u);
    const pos: Point = b ? [b.x, b.y] : point;
    const sig = [u.id,JSON.stringify(u.card.mods), Math.round(pos[0]), Math.round(pos[1]), b?.idx, houses.smoke.length, world.session.logistics.depots.size, Math.round(eye(u)), held].join("/");
    if (sig === lastSight) return;
    lastSight = sig;
    board.showSight(def, pos, b?.eye ?? eye(u), !!b,
      COLORS[u?.team === "B" ? "enemy" : "own"].hex, { rings: false, viewshed: true,
        preset: "dual", fast: held || !!u?.order, ignoreFootprints: b?.footprints, extraSmokes: houses.smoke });
  }
  const oldCursor = canvas.style.cursor;
  function cursorKind(): CursorKind {
    const {mode,units} = selection;
    if(mode==="strafe" || mode==="bomb" || mode==="precision") return "fire";
    if (mode === "mission") return selection.mission.ammo==="smoke" ? "smoke":"fire";
    if (mode === "reinforce") return "resupply";
    if (mode) return mode;
    if (!cursor || !units.length || gesture?.select) return "default";
    const [x,y]=cursor;
    const target=models.hits(field(),{x,y,x2:x,y2:y},true)[0];
    if (target) {
      if (target.team!==units[0].team) return houses.current(target)&&units.some(v=>v.squad)?"houseEnemy":"attack";
      if (units.some(v=>v!==target && ((v.squad && target.card.seats)||(v.card.seats && target.squad)))) return "load";
      return "default";
    }
    const p=view.pick(x,y);
    if (!p) return "impossible";
    if (units.some(v=>v.squad)) {
      const house=board.garrisonAt(p);
      if (house) return house.canEnterNow ? "house":"impossible";
    }
    return board.hf.cover(...p)===FOREST ? "forest":"default";
  }
  let kind: CursorKind | undefined;
  function refreshCursor() {
    const next=cursorKind();
    if (kind!==next) canvas.style.cursor=tacticalCursorCss(kind=next);
  }
  let lastSelection = "";
  function camera() {
    if (controls !== view.controls) {
      controls = view.controls;
      oldMiddle = controls.mouseButtons.MIDDLE;
    }
    controls.mouseButtons.MIDDLE = view.mode === "3d" ? MOUSE.ROTATE : MOUSE.PAN;
    const next=[selection.mode,selection.mission.ammo,selection.perspective,models.rosterVersion,...selection.units.map(u=>u.id)].join("/");
    if(next!==lastSelection) { lastSelection=next; refreshCursor(); }
    if (held || pinned || lastSight) sight();
  }
  camera();
  signal.addEventListener("abort", () => {
    controls.mouseButtons.MIDDLE = oldMiddle;
    canvas.style.cursor=oldCursor;
  });
  function disarm() {
    selection.mode = undefined;
    selection.mission.start = undefined;
    selection.strikeCount=1;
    selection.strikeAmmo=undefined;
    selection.reinforcement = undefined;
    world.unload.cancel();
  }
  const reset = () => {
    disarm();
    gesture = selection.arrow = selection.box = previous = undefined;
    tabGroup = [];
    tabIndex = -1;
  };
  function groupKey(key: string, save: boolean) {
    if (key === "Tab") {
      if (!tabGroup.length) tabGroup = selection.units;
      tabGroup = tabGroup.filter(u => field().includes(u));
      if (tabGroup.length < 2) return;
      tabIndex = tabIndex >= tabGroup.length - 1 ? -1 : tabIndex + 1;
      selection.units = tabIndex < 0 ? tabGroup : [tabGroup[tabIndex]];
    } else {
      reset();
      if (save) {
        groups.set(key, selection.units.map(u => u.id));
        notify(`编组 ${key.slice(-1)} · ${selection.units.length} 个单位`);
      } else {
        const ids = groups.get(key);
        if (ids) selection.units = field().filter(u => ids.includes(u.id));
      }
    }
    disarm();
    update();
  }

  async function issue(rect: Box, target: Unit | undefined, append: boolean, fast: boolean, heldMs: number) {
    const { x, y, x2, y2 } = rect, { units, mode } = selection;

    const sim = encounter();
    const picked = board.pickBuilding(x, y);
    const building = target ? houses.current(target) : picked;
    const point: Point | null = building ? [building.x, building.y] : target?.pos ?? view.pick(x, y);
    if (!point) return;
    const end = view.pick(x2, y2);
    const dragged = end && Math.hypot(x2-x,y2-y)>=6;
    if (mode==="reinforce") {
      await selection.reinforcement!.place(point,append);
      return;
    }
    if (mode==="unload") {
      const result = await world.unload.confirm(building?.canEnterNow ? building : point, append);
      disarm();
      if(!result) notify("无法在此处卸载");
      return;
    }
    if(mode==="strafe" || mode==="bomb" || mode==="precision") {
      const results=units.map(u=>world.airStrike(u,point,{mode,ammo:selection.strikeAmmo,
        count:selection.strikeCount,end:dragged && mode!=="precision" ? end : undefined},append));
      if(!append) disarm();
      if(!results.some(Boolean)) notify("请检查挂载、弹药和地图落点");
      return;
    }
    if (mode==="mission") {
      const m=selection.mission;
      if(m.pattern!=="point" && !m.start && !dragged) {
        m.start=[...point];
        return;
      }
      const start=m.start??point;
      const task:FireMission=m.pattern==="point"
        ? {ammo:m.ammo,duration:m.duration,radius:dragged ? distance(point,end):undefined}
        : {ammo:m.ammo,duration:m.duration,mode:m.pattern,end:m.start ? point : end!};
      m.start=undefined;
      const jobs=units.filter(u=>u.card.guns.some(g=>g.artillery?.ammo===m.ammo))
        .map(u=>world.fireMission(u,start,task,append));
      if(!append) disarm();
      if (!(await Promise.all(jobs)).some(Boolean)) notify("炮击任务无法执行，请检查射程、弹种与弹药");
      return;
    }
    if (!append) disarm();
    if (mode==="laser") {
      const ok=units.map(u=>world.designate(u,target??point)).some(Boolean);
      if(!ok) notify("无法照射，请检查目标、距离与视线");
      return;
    }
    if (mode==="load" || (!mode && target && target.team===units[0]?.team && units.some(u=>u!==target &&
        (u.squad && target.card.seats || target.squad && u.card.seats)))) {
      if (target && target.team===units[0]?.team) {
        const riders = target.squad ? [target] : units.filter(u=>u.squad);
        const carrier = target.squad ? units.find(u=>u.card.seats) : target;
        if(carrier && riders.length) {
          for (const rider of riders) await world.session.transport.board(rider,carrier,append);
          return;
        }
      }
      const depot=[...world.session.logistics.depots.values()].find(d=>d.team===units[0]?.team && distance(d.pos,point)<d.radius);
      if (depot) {
        const loaded=units.reduce((n,u)=>n+world.session.logistics.load(u,depot.id),0);
        if(loaded>0) { notify("已装载 "+Math.floor(loaded)+" kg 补给"); return; }
      }
      notify("选择友军步兵或载具，装货需在补给区停稳");
      return;
    }
    const facing = !target && !building ? dragFacing(point, end, heldMs) : undefined;
    const slots = formation(units.map(u => plans.origin(u, append)), point,
      units.length > 1 && facing !== undefined && end ? end : undefined);
    const jobs: ReturnType<typeof plans.issue>[] = [];
    let message = "";
    units.forEach((u, i) => {
      if (mode === "fire") {
        if (u.flight) return;
        const site = { point: [...point] as Point, height: board.hf.ground(...point) + (building?.eye || 1),
          building: building ?? undefined };
        const gate = !append && fireGate(houses.terrain, u, site);
        if (gate) { message = gate; return; }
        jobs.push(plans.issue(u, point, "move", append, { force: site }));
        return;
      }
      const enemy = target && target.team !== u.team && (!mode || mode === "attack") ? target : undefined;
      const charge = enemy && assault(u, enemy, building ?? undefined, board.hf);
      if (enemy && !charge) {
        const stationary = !u.flight && !append && canEngage(u, enemy, houses.terrain);
        u.returnFire = false;
        jobs.push(plans.issue(u, point, "attack", append, { focus: enemy.id, stationary }));
        return;
      }
      if (building && u.squad) {
        if (!building.canEnterNow) { message = "这座建筑不能驻守"; return; }
        if (houses.current(u)?.idx === building.idx && !append) {
          plans.cancel(u);
          command(u);
          return;
        }
        jobs.push(plans.issue(u, houses.target(building), fast || mode === "fast" ? "fast" : "move", append));
        return;
      }
      if (building && units.some(v => v.squad)) return;
      if (mode === "reverse" && (u.squad || u.air)) return;
      const kind = mode ?? (fast ? "fast" : "move");
      const heading = facing === undefined ? undefined : units.length === 1 ? facing : facing - Math.PI / 2;
      jobs.push(plans.issue(u, slots[i], kind, append, { facing: heading }));
    });
    if (message && !jobs.length) notify(message);
    update();
    const results = await Promise.all(jobs);
    if (signal.aborted || sim !== encounter()) return;
    if (results.includes(null)) notify("有单位无法到达，请换一个落点");
    else if (results.some(r => r?.fallback)) notify("部分路径使用地表寻路");
    update();
  }

  function block(e: Event) { e.preventDefault(); e.stopImmediatePropagation(); }
  canvas.addEventListener("contextmenu", block, capture);
  canvas.addEventListener("pointerdown", e => {
    closePopovers();
    if (e.pointerType === "touch" || (e.button !== 0 && e.button !== 2)) return;
    block(e);
    if (e.button === 2 && selection.mode) {
      if (selection.reinforcement) selection.reinforcement.cancel();
      else disarm();
      previous = undefined;
      update();
      return;
    }
    const rect = { x: e.clientX, y: e.clientY, x2: e.clientX, y2: e.clientY };
    const select = e.button === 0 && !selection.mode;
    gesture = { rect, select, time: e.timeStamp, pointer: e.pointerId, button: e.button };
    canvas.setPointerCapture(e.pointerId);
    if (select) selection.box = rect;
  }, capture);
  canvas.addEventListener("pointermove", e => {
    cursor = [e.clientX, e.clientY];
    if (!gesture) models.hover(field().find(u => houses.current(u) && models.onPlate(u, e.clientX, e.clientY)));
    if (held) sight();
    if (!gesture) refreshCursor();
    if (!gesture || gesture.pointer !== e.pointerId) return;
    block(e);
    const { rect, time, select } = gesture;
    rect.x2 = e.clientX;
    rect.y2 = e.clientY;
    if (!select && selection.mode!=="precision" && (selection.mode==="mission" || selection.mode==="bomb" || selection.mode==="strafe" || e.timeStamp - time > 150) && selection.units.length) selection.arrow = rect;
    view.requestRender();
  }, capture);
  canvas.addEventListener("pointerleave", () => models.hover(), capture);
  canvas.addEventListener("pointercancel", () => { gesture = selection.arrow = selection.box = undefined; view.requestRender(); }, capture);
  canvas.addEventListener("pointerup", e => {
    if (!gesture || e.pointerId !== gesture.pointer || e.button !== gesture.button) return;
    block(e);
    const { rect, time, select } = gesture;
    gesture = selection.box = selection.arrow = undefined;
    rect.x2 = e.clientX;
    rect.y2 = e.clientY;
    const click = Math.hypot(rect.x2 - rect.x, rect.y2 - rect.y) < 5;
    const sim = encounter();
    const hits = models.hits(field(), rect, select ? click : true).filter(u => !select || canCommand(selection.perspective,u));
    const hit = hits.find(u => models.onPlate(u, rect.x, rect.y)) ?? hits[0];
    const current = { button: e.button, target: hit?.id ?? "ground", time: e.timeStamp };
    const twice = click && doubleClick(previous, current);
    previous = click && !twice ? current : undefined;
    if (select) {
      tabGroup = [];
      tabIndex = -1;
      const same = twice && hit && models.visibleType(field(), hit);
      selection.units = selectUnits(selection.units, same || (click && hit ? [hit] : hits), e.shiftKey, click && !same);
    } else if ((selection.units.length || selection.reinforcement) && !sim.finished) {
      void issue(rect, hit, e.shiftKey, twice && e.button === 2, e.timeStamp - time)
        .catch(error=>{ if (!signal.aborted) notify(error.message); })
        .finally(()=>{ if (!signal.aborted) update(); });
    }
    update();
  }, capture);
  function choose(units:Unit[]) {
    reset();
    selection.units=units;
    update();
  }
  return { camera, reset, disarm, choose, groupKey, sight, track };
}
