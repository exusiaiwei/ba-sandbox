import { BoardLayer } from "../src/board/layer";
import { createPiece, type Piece } from "../src/board/renderer";
import { tacticalCursorCss } from "../src/game-icons";
import { unitIcon } from "../src/icons";
import { COLORS } from "../src/mark-colors";
import type { MiniMark } from "../src/minis";
import { closePopovers, hasPopover } from "../src/shell-ui";
import type { UnitCatalog } from "../src/units";
import type { View } from "../src/view";
import type { Preview } from "./layer";
import type { Frame, Order, Point, Side, SupplyRequest, UnitFrame } from "./room-contract";
import { doubleClick, type Click } from "./commands.ts";
import { roomEffects } from "./room-view-effects";
import { roomHud, type RoomMode } from "./room-view-hud";
import { roomReserve } from "./room-view-reserve";
import type { Card } from "./engine/engagement";
import { fieldOrder, RoomGroups, RoomTracks, selectFriendly } from "./room-view-state.ts";
import "./room-view.css";

interface Host {
  view: View;
  catalog: UnitCatalog;
  preview: Preview;
  side: Side;
  cards: Map<number, Card>;
  submit(order: SupplyRequest): Promise<void>;
  send(order: Order): void;
  notify(message: string): void;
}
type Label = {
  id: string; el: HTMLElement; piece: Piece; mark: MiniMark; fired: number; config: string;
};
type Gesture = {
  pointer: number; start: Point; end: Point; select: boolean; advance: boolean; target?: string;
};

const dragged = (g: Gesture) => Math.hypot(g.start[0] - g.end[0], g.start[1] - g.end[1]) >= 5;

/** 每端只持有自己收到的快照，地图只提供地形、相机和兵模，不读取原部署。 */
export function createRoomView({ view, catalog, preview, side, send, notify, cards, submit }: Host) {
  const controller = new AbortController();
  const { signal } = controller;
  const capture = { signal, capture: true };
  const root = document.createElement("div");
  root.className = "hosted-layer";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  root.append(canvas);
  view.canvas.parentElement!.append(root);
  const board = new BoardLayer<string>(root, () => view.requestRender());
  const effects = roomEffects(view, root);
  const tracks = new RoomTracks();
  const visible = new Map<string, UnitFrame>();
  const items = new Map<string, Label>();
  const roofs = new Map<number, Label[]>();
  const grouped = new Set<string>();
  let selected = new Set<string>();
  let gesture: Gesture | undefined;
  let hover: Point | undefined;
  let mode: RoomMode, animation = 0;

  const groups = new RoomGroups(side, visible);
  let previous: Click | undefined;
  const reserve = roomReserve({ preview, catalog, cards, side, signal, submit, notify, canvas: view.canvas,
    reset() { cancel(); selection(selected); },
    mark(point) { effects.mark(point, true); animate(); },
  });
  const hud = roomHud(catalog, side, {
    aim, stop, unload, canRefit: reserve.canRefit, refit: reserve.refit,
    choose(id, remove) {
      if (!selected.has(id)) return;
      groups.reset();
      selection(remove ? new Set([...selected].filter(x => x !== id)) : new Set([id]));
    },
  });
  view.canvas.style.setProperty("--hosted-aim", tacticalCursorCss("attack"));
  view.canvas.style.setProperty("--hosted-reserve", tacticalCursorCss("resupply"));
  view.canvas.style.setProperty("--hosted-unload", tacticalCursorCss("unload"));

  function selection(ids: Set<string>, next?: RoomMode) {
    selected = ids;
    if (!ids.size) groups.reset();
    mode = ids.size ? next : undefined;
    view.canvas.classList.toggle("hosted-attack", mode === "attack");
    view.canvas.classList.toggle("hosted-unload", mode === "unload");
    hud.render(ids, visible, mode);
    view.requestRender();
  }

  function roster(refresh = false) {
    let changed = false;
    for (const [id, item] of items) {
      const current = visible.get(id);
      if (!refresh && current && current.team === item.el.dataset.team && current.unitId === item.mark.unitId
        && JSON.stringify(current.mods ?? {}) === item.config) continue;
      item.piece.dispose();
      item.el.remove();
      items.delete(id);
      changed = true;
    }
    for (const u of visible.values()) {
      if (items.has(u.id)) continue;
      const def = catalog.resolve(u.unitId, u.mods);
      if (!def) continue;
      const color = u.team === "A" ? "own" : "enemy";
      const mark: MiniMark = { id: u.id, unitId: def.id, mods: u.mods, pts: [[...u.pos]], map: preview.map,
        yaw: -u.heading, color, type: "unit", at: 0 };
      const el = document.createElement("div");
      el.className = "rlbl " + color;
      el.dataset.unit = u.id;
      el.dataset.team = u.team;
      el.style.display = "none";
      el.style.setProperty("--c", COLORS[color].hex);
      const piece = createPiece(el, { mode: "replay", icon: unitIcon(def, color, 18), name: def.name });
      items.set(u.id, { id: u.id, mark, el, piece, config: JSON.stringify(u.mods ?? {}), fired: -Infinity });
      root.append(el);
      changed = true;
    }
    if (changed) {
      preview.show([...items.values()].map(item => item.mark));
      const keep = selectFriendly(side, visible, selected, [], "extend");
      for (const id of keep) if (!items.has(id)) keep.delete(id);
      selection(keep, mode);
    }
    roofs.clear();
    grouped.clear();
    for (const item of items.values()) {
      const { id, piece, mark } = item;
      const unit = visible.get(id)!;
      mark.roof = unit.roof;
      if (unit.roof) {
        const roof = preview.garrisonAt(unit.pos);
        if (roof) {
          if (!roofs.has(roof.idx)) roofs.set(roof.idx, []);
          roofs.get(roof.idx)!.push(item);
        }
      }
      piece.update({
        hpPct: Math.min(100, unit.hp / unit.maxHp * 100),
        stressPct: unit.team === side ? unit.stressPct ?? 0 : 0,
        crit: unit.team === side ? unit.crit ?? 0 : 0,
      });
    }
    for (const group of roofs.values()) if (group.length > 1) for (const item of group) grouped.add(item.id);
    if (mode === "unload" && !loaded().length) selection(selected);
    hud.render(selected, visible, mode, refresh);
  }

  // 兵模与名条读取同一份插值位置。静止帧和暂停时不保留额外的常驻渲染循环。
  function animate() {
    const now = performance.now();
    for (const { id, mark } of items.values()) {
      const pose = tracks.sample(id, now)!;
      mark.pts[0] = pose.pos;
      mark.yaw = -pose.heading;
      mark.liveAltitude = pose.altitude;
    }
    const active = effects.advance(now) || tracks.moving(now);
    if (active && !animation) animation = requestAnimationFrame(() => { animation = 0; animate(); });
    view.requestRender();
  }

  function sync(frame: Frame) {
    if (signal.aborted) return;
    const now = performance.now();
    reserve.sync(frame);
    const fresh = tracks.sync(frame, now);
    visible.clear();
    for (const u of frame.units) if (u.hp > 0) visible.set(u.id, u);
    roster();
    if (fresh) {
      effects.events(frame.events, now);
      for (const e of frame.events) {
        if (e.kind !== "fire") continue;
        const [x, y] = e.from ?? e.point;
        for (const u of visible.values()) {
          if (e.team !== u.team || Math.hypot(u.pos[0] - x, u.pos[1] - y) > 4) continue;
          const item = items.get(u.id);
          if (item) item.fired = now;
        }
      }
    }
    animate();
  }

  function inBox({ start: [x, y], end: [u, v] }: Gesture) {
    return selectFriendly(side, visible, selected,
      board.inRect(Math.min(x, u), Math.min(y, v), Math.max(x, u), Math.max(y, v)), "replace");
  }

  function draw() {
    if (signal.aborted) return;
    const w = view.viewportWidth, h = view.viewportHeight, ratio = Math.min(2, devicePixelRatio);
    if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
    if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const now = performance.now();
    effects.draw(ctx, now, side, selected, visible, id => items.get(id)?.mark);
    board.beginFrame();
    for (const item of items.values()) {
      const { id, mark, el, piece, fired } = item;
      if (grouped.has(id)) continue;
      const p = view.project(...mark.pts[0], preview.topOf(mark) / view.exag);
      if (!p.visible || p.x < -90 || p.x > w + 90 || p.y < 0 || p.y > h + 70) {
        el.style.display = "none";
        continue;
      }
      piece.update({ selected: selected.has(id), firing: now - fired < 240 });
      board.place(item, p.x, p.y - 5, { solo: !!mark.roof });
    }
    // 共享射击位置的驻楼小队只展开标牌，不动判定点，不从原部署补充人数。
    for (const [id, group] of roofs) {
      if (group.length < 2) continue;
      const first = group[0].mark;
      const p = view.project(...first.pts[0], preview.topOf(first) / view.exag);
      if (!p.visible) {
        for (const item of group) item.el.style.display = "none";
        continue;
      }
      const contested = group.some(item => item.mark.color !== first.color);
      board.placeRoof(String(id), id, p.x, p.y - 5, group.map(item => ({
        ...item, color: COLORS[item.mark.color].hex, men: 0, selected: selected.has(item.id),
        firing: now - item.fired < 240, contested,
      })));
    }
    board.endFrame();
    refreshCursor();
    const box = gesture?.select && dragged(gesture) ? gesture : null;
    board.highlight(box ? inBox(box) : new Set());
    if (box) {
      const { start: [x, y], end: [u, v] } = box;
      ctx.fillStyle = "#ffcf7219";
      ctx.strokeStyle = "#ffdc93";
      ctx.lineWidth = 1;
      ctx.fillRect(x, y, u - x, v - y);
      ctx.strokeRect(x, y, u - x, v - y);
    }
  }

  // 先按实际剪影与名称拾取，兼顾直接点兵模。名条重叠时取最近的可操作目标。
  function pick([x, y]: Point, friendly: boolean) {
    let best = Infinity, hit: string | undefined;
    for (const { id, el, mark } of items.values()) {
      if ((visible.get(id)?.team === side) !== friendly || !board.has(el) || el.classList.contains("roof-stacked")) continue;
      const p = view.project(...mark.pts[0], (mark.liveAltitude || mark.roof || 0) / view.exag);
      const rect = el.getBoundingClientRect();
      let d = Math.hypot(x - p.x, y - p.y);
      if (x >= rect.left - 3 && x <= rect.right + 3 && y >= rect.top - 3 && y <= rect.bottom + 3) {
        const icon = el.querySelector(".ms")!.getBoundingClientRect();
        d = Math.min(d, Math.hypot(x - icon.left - icon.width / 2, y - icon.top - icon.height / 2));
      } else if (d > 15) continue;
      if (d < best) { best = d; hit = id; }
    }
    return hit;
  }

  function refreshCursor() {
    const [x, y] = hover ?? [0, 0];
    const nearby = hover && selected.size && board.inRect(x - 22, y - 14, x + 22, y + 14);
    view.canvas.classList.toggle("hosted-focus", !!nearby && [...nearby].some(id => visible.get(id)?.team !== side));
  }

  function cancel() {
    if (gesture && view.canvas.hasPointerCapture(gesture.pointer)) view.canvas.releasePointerCapture(gesture.pointer);
    gesture = undefined;
    view.requestRender();
  }
  function stop() {
    cancel();
    selection(selected);
    if (selected.size) send({ kind: "stop", ids: [...selected] });
  }
  function aim() { cancel(); selection(selected, mode === "attack" ? undefined : "attack"); }
  function loaded() {
    return [...selected].filter(id => {
      const u = visible.get(id);
      return u?.team === side && (u.cargo || u.freight);
    });
  }
  function unload() {
    const ids = loaded();
    if (!ids.length) return;
    cancel();
    if (mode !== "unload") return selection(selected, "unload");
    selection(selected);
    send({ kind: "unload", ids });
  }

  function block(e: Event) { e.preventDefault(); e.stopImmediatePropagation(); }
  view.canvas.addEventListener("contextmenu", block, capture);
  view.canvas.addEventListener("pointerdown", e => {
    if (!e.isPrimary || e.pointerType === "touch" || e.altKey || (e.button !== 0 && e.button !== 2)) return;
    closePopovers();
    // 阻止默认指针行为后，点击地图也要把焦点交还给地图。
    if (document.activeElement instanceof HTMLElement && document.activeElement !== view.canvas)
      document.activeElement.blur();
    block(e);
    if (reserve.open && e.button === 2) return reserve.cancel();
    if (mode && e.button === 2) return selection(selected);
    const select = e.button === 0 && !mode && !reserve.open;
    const point: Point = [e.clientX, e.clientY];
    gesture = { pointer: e.pointerId, start: point, end: point, select,
      advance: mode === "attack" || e.ctrlKey || e.metaKey, target: pick(point, select) };
    view.canvas.setPointerCapture(e.pointerId);
  }, capture);
  view.canvas.addEventListener("pointermove", e => {
    if (!gesture) {
      hover = e.buttons ? undefined : [e.clientX, e.clientY];
      refreshCursor();
      return;
    }
    if (gesture.pointer !== e.pointerId) return;
    block(e);
    gesture.end = [e.clientX, e.clientY];
    view.requestRender();
  }, capture);
  view.canvas.addEventListener("pointerup", e => {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    block(e);
    const g = gesture;
    gesture = undefined;
    if (document.elementFromPoint(e.clientX, e.clientY) !== view.canvas) {
      view.requestRender();
      return;
    }
    g.end = [e.clientX, e.clientY];
    if (reserve.open || mode === "unload") {
      const building = mode === "unload" ? preview.pickBuilding(...g.start) : null;
      const p: Point | null = building?.canEnterNow ? [building.x, building.y] : view.pick(...g.start);
      if (!p || !preview.hf.inside(...p)) return notify("请在地图内选择落点");
      if (reserve.open) return reserve.place(p, e.shiftKey);
      const ids = loaded();
      selection(selected);
      if (ids.length) {
        send({ kind: "unload", ids, point: p });
        effects.mark(p, true);
        animate();
      }
    } else if (g.select) {
      groups.reset();
      const box = dragged(g);
      const click = !box && g.target ? { button: 0, target: g.target, time: e.timeStamp } : undefined;
      const twin = click && doubleClick(previous, click) && visible.get(click.target);
      previous = twin ? undefined : click;
      const hit = box ? inBox(g) : twin
        ? [...items.values()].filter(i => board.has(i.el) && i.mark.unitId === twin.unitId).map(i => i.id)
        : g.target ? [g.target] : [];
      selection(selectFriendly(side, visible, selected, hit, !e.shiftKey ? "replace" : box || twin ? "extend" : "toggle"));
    } else if (selected.size) {
      previous = undefined;
      selection(selected, e.shiftKey ? mode : undefined);
      const p = view.pick(...g.start);
      const point = p && preview.hf.inside(...p) ? p : null;
      const order = fieldOrder(side, visible, selected, g.target, point, g.advance, e.shiftKey);
      if (!order) return notify(g.target ? "目标已丢失" : "请在地图内选择落点");
      send(order);
      effects.mark(order.point ?? visible.get(order.target!)!.pos, order.kind === "move", order.target);
      animate();
    }
  }, capture);
  for (const type of ["pointercancel", "lostpointercapture"]) view.canvas.addEventListener(type, cancel, capture);
  window.addEventListener("blur", cancel, capture);
  view.canvas.addEventListener("pointerleave", () => { hover = undefined; refreshCursor(); }, capture);
  window.addEventListener("keydown", e => {
    const target = e.target instanceof Element ? e.target : null;
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.metaKey || e.altKey ||
        document.querySelector("dialog[open]")) return;
    if (reserve.open && e.code === "Escape" && !hasPopover() && !target?.closest("#chatPanel")) {
      block(e);
      if (!e.repeat) reserve.cancel(true);
      return;
    }
    if (target?.closest("input,textarea,select,[contenteditable]")) return;
    if (e.code === "KeyN" && !e.ctrlKey && !hasPopover() && !target?.closest("#chatPanel,#memberPanel,.popover")) {
      block(e);
      if (!e.repeat) reserve.toggle();
      return;
    }
    if (reserve.open) {
      if (!e.ctrlKey && ["KeyQ", "KeyE", "KeyU"].includes(e.code)) block(e);
      return;
    }
    if (hasPopover() || target?.closest("button,a[href],#chatPanel,#memberPanel,.popover")) {
      // 放行 Esc、Tab 等界面操作，防止 Q/E 穿透到规划工具而关闭成员浮层。
      if (!e.ctrlKey && (e.code === "KeyQ" || e.code === "KeyE")) block(e);
      return;
    }
    if (/^Digit[1-9]$/.test(e.code)) {
      if (e.shiftKey) return;
      const slot = Number(e.code.slice(-1));
      if (e.ctrlKey) {
        if (!selected.size) return;
        block(e);
        if (e.repeat) return;
        groups.save(slot, selected);
        notify("编组 " + slot + " · " + selected.size + " 个单位");
      } else {
        const ids = groups.recall(slot);
        if (!ids?.size) return;
        block(e);
        if (e.repeat) return;
        groups.reset();
        cancel();
        selection(ids);
      }
      return;
    }
    if (e.ctrlKey) return;
    if (e.code === "Tab") {
      const ids = groups.tab(selected, e.shiftKey);
      if (!ids) return;
      block(e);
      if (!e.repeat) { cancel(); selection(ids); }
      return;
    }
    if (!["KeyQ", "KeyE", "KeyU", "Escape"].includes(e.code)) return;
    block(e);
    if (e.repeat) return;
    if (e.code === "KeyQ") aim();
    else if (e.code === "KeyE") stop();
    else if (e.code === "KeyU") unload();
    else {
      cancel();
      if (!mode) groups.reset();
      selection(mode ? selected : new Set());
    }
  }, capture);
  preview.onRefresh(what => {
    if (signal.aborted) return;
    if (what === "icons") roster(true);
    animate();
  });

  return { sync, draw, close() {
    if (signal.aborted) return;
    controller.abort();
    cancel();
    cancelAnimationFrame(animation);
    view.canvas.classList.remove("hosted-attack", "hosted-focus", "hosted-place", "hosted-unload");
    view.canvas.style.removeProperty("--hosted-aim");
    view.canvas.style.removeProperty("--hosted-reserve");
    view.canvas.style.removeProperty("--hosted-unload");
    board.clear();
    for (const item of items.values()) item.piece.dispose();
    effects.close();
    preview.show([]);
    root.remove();
    hud.close();
  } };
}
