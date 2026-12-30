import { MOUSE } from "three";
import { closePopovers } from "../src/shell-ui";
import type { Perspective } from "./perspective.ts";
import { canControl, type Control, type Issue } from "./drill-orders.ts";
import type { View } from "../src/view";
import type { Point } from "../src/route";
import { COLORS } from "../src/mark-colors.ts";
import { tacticalCursorCss, type CursorKind } from "../src/game-icons";
import { eye } from "./helicopters.ts";
import { FOREST } from "../src/heightfield";
import type { Sandbox } from "./live";
import type { FireMission } from "./commands";
import { distance, type Unit } from "./engine/engagement.ts";
import { selectUnits } from "./engine/drill-orders.ts";
import { assault, canEngage, doubleClick, dragFacing, type Click, type Mode } from "./commands.ts";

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
  issue: Issue; control: () => Control; follower: boolean;
  update: () => void; notify: (message: string) => void; signal: AbortSignal;
};

export function bindOrders(ctx: Context) {
  const { selection, view, board, models, world, update, notify, signal } = ctx;
  const { houses, plans } = world.session;
  const encounter = () => world.session.sim;
  const field = () => world.session.field;
  const controllable = (u: Unit) => canControl(ctx.control(), u);
  const canvas = view.canvas;
  const capture = { capture: true, signal };
  const groups = new Map<string, string[]>();
  let tabGroup: Unit[] = [], tabIndex = -1;
  let previous: Click | undefined;
  let trackingTime = -1;
  const retryAt = new WeakMap<NonNullable<Unit["order"]>, number>();
  function track() {
    if (ctx.follower) return;
    const sim = encounter();
    if (sim.time === trackingTime || sim.finished) return;
    trackingTime = sim.time;
    for (const u of field()) {
      if (!u.hp || u.flight || !u.order?.focus || u.routing || (retryAt.get(u.order) ?? 0) > sim.time) continue;
      const v = sim.units.find(v => v.hp && v.id === u.order!.focus);
      if (!v?.seen) continue;
      const b = houses.current(v);
      const enter = b && assault(u, v, b, board.hf);
      if (!enter && (u.lock || canEngage(u, v, houses.terrain) ||
          (!u.order.stationary && distance(u.order.path.at(-1)!, v.pos) <= 10))) continue;
      // A replacement order should pursue immediately. Back off only if this
      // exact order survives, e.g. the route to a moving contact is blocked.
      retryAt.set(u.order, sim.time + .5);
      void plans.redirect(u, enter ? houses.target(b) : [...v.pos], !!enter).catch(report);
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
    if (ctx.control() === "watch") return "default";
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
    const next=[ctx.control(),selection.mode,selection.mission.ammo,selection.perspective,models.rosterVersion,...selection.units.map(u=>u.id)].join("/");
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
      tabGroup = field().filter(u => controllable(u) && tabGroup.some(v => v.id === u.id));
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
        if (ids) selection.units = field().filter(u => controllable(u) && ids.includes(u.id));
      }
    }
    disarm();
    update();
  }

  function report(error: unknown) {
    if (!signal.aborted) notify(error instanceof Error ? error.message : "无法执行指令");
  }
  async function issueAt(rect: Box, target: Unit | undefined, append: boolean, fast: boolean, heldMs: number) {
    const { x, y, x2, y2 } = rect, { units, mode } = selection;

    if (ctx.control() === "watch" || !units.every(controllable)) return;
    const ids = units.map(u => u.id);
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
      disarm();
      return ctx.issue({kind:"unload", ids, point, building: !!building?.canEnterNow, append});
    }
    if (mode==="strafe" || mode==="bomb" || mode==="precision") {
      const task = {mode, ammo:selection.strikeAmmo, count:selection.strikeCount,
        end:dragged && mode!=="precision" ? end : undefined} as const;
      if (!append) disarm();
      return ctx.issue({kind:"airStrike", ids, point, task, append});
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
      if (!append) disarm();
      return ctx.issue({kind:"fireMission", ids, point:start, task, append});
    }
    if (!append) disarm();
    if (mode==="laser") return ctx.issue({kind:"laser", ids, point, target:target?.id});
    if (mode==="load" || (!mode && target && target.team===units[0]?.team && units.some(u=>u!==target &&
        (u.squad && target.card.seats || target.squad && u.card.seats)))) {
      return ctx.issue({kind:"load", ids, point, target:target?.id, append});
    }
    if (target && target.team!==units[0]?.team && (!mode || mode==="attack")) {
      return ctx.issue({kind:"attack", ids, target:target.id, append});
    }
    const kind = mode==="attack" ? "attackMove" : mode ?? (fast ? "fast" : "move");
    const orient = !target && !building && dragFacing(point, end, heldMs) !== undefined;
    return ctx.issue({kind, ids, point, building:!!building, end:orient && end ? end : undefined, append});
  }

  function block(e: Event) { e.preventDefault(); e.stopImmediatePropagation(); }
  canvas.addEventListener("contextmenu", block, capture);
  canvas.addEventListener("pointerdown", e => {
    closePopovers();
    if (e.pointerType === "touch" || (e.button !== 0 && e.button !== 2) || ctx.control() === "watch") return;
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
    const hits = models.hits(field(), rect, select ? click : true).filter(u => !select || controllable(u));
    const hit = hits.find(u => models.onPlate(u, rect.x, rect.y)) ?? hits[0];
    const current = { button: e.button, target: hit?.id ?? "ground", time: e.timeStamp };
    const twice = click && doubleClick(previous, current);
    previous = click && !twice ? current : undefined;
    if (select) {
      tabGroup = [];
      tabIndex = -1;
      const same = twice && hit && models.visibleType(field(), hit).filter(controllable);
      selection.units = selectUnits(selection.units, same || (click && hit ? [hit] : hits), e.shiftKey, click && !same);
    } else if ((selection.units.length || selection.reinforcement) && !sim.finished) {
      void issueAt(rect, hit, e.shiftKey, twice && e.button === 2, e.timeStamp - time)
        .catch(report)
        .finally(()=>{ if (!signal.aborted) update(); });
    }
    update();
  }, capture);
  function choose(units:Unit[]) {
    reset();
    selection.units=units.filter(controllable);
    update();
  }
  return { camera, reset, disarm, choose, groupKey, sight, track };
}
