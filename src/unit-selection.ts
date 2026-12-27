// 选区只属于当前浏览器。批量操作经 EditorSession 提交，手势本身不进文档。
import type { EditorSession } from "./editor-session.ts";
import type { Overlay } from "./overlay.ts";
import type { Mark } from "./scene-contract.ts";
import type { Tools } from "./tools.ts";
import type { UnitCatalog } from "./units.ts";
import type { View } from "./view.ts";

type Point = [number, number];

export function sameLoadout(a: Mark, b: Mark, catalog: UnitCatalog) {
  if (a.type !== "unit" || b.type !== "unit" || a.unitId !== b.unitId || a.color !== b.color) return false;
  const unit = catalog.unitDef(a.unitId);
  return !!unit && (unit.mods ?? []).every(s => (a.mods?.[s.id] ?? s.def) === (b.mods?.[s.id] ?? s.def));
}

/** 先约束全组的平移量，再分别吸附。避免边缘单位被挤到同一坐标。 */
export function shiftedUnits(marks: Mark[], offset: Point, size: Point, copy: boolean,
  snap: (id: number, p: Point) => { p: Point; roof?: number }) {
  const delta = offset.map((d, axis) => {
    let lo = -Infinity, hi = Infinity;
    for (const m of marks) {
      lo = Math.max(lo, -m.pts[0][axis]);
      hi = Math.min(hi, size[axis] - m.pts[0][axis]);
    }
    if (copy && d > hi && -lo > hi) d = -d;
    return Math.max(lo, Math.min(hi, d));
  });
  return marks.map(m => {
    const [x, y] = m.pts[0];
    const q = snap(m.unitId!, [Math.max(0, Math.min(size[0], x + delta[0])), Math.max(0, Math.min(size[1], y + delta[1]))]);
    const pts: Point[] = [[Math.round(q.p[0] * 10) / 10, Math.round(q.p[1] * 10) / 10]];
    return { id: m.id, patch: { pts, roof: q.roof } };
  });
}

interface SelectionHost {
  view: View;
  overlay: Overlay;
  tools: Tools;
  editor: EditorSession;
  catalog: UnitCatalog;
  idle(): boolean;
  select(ids: string[], dragging?: boolean): void;
  move(marks: Mark[], delta: Point, dragId: string): void;
}

export function bindUnitSelection(host: SelectionHost) {
  const { view, overlay, tools, editor, catalog } = host;
  const canvas = view.canvas;
  const labels = document.getElementById("labels")!;
  const box = document.getElementById("unitBox")!;
  let down: Point | undefined;
  let last: { id: string; time: number } | undefined;
  let start: { x: number; y: number; pointer: number; add: boolean } | undefined;
  let drag: { id: string; key: string; pointer: number; x: number; y: number; collapse: boolean;
    moved: boolean; origins: Mark[] } | undefined;

  function pick(x: number, y: number) {
    const r = canvas.getBoundingClientRect();
    return view.pick(x - r.left, y - r.top);
  }

  // 以不随高亮移动的 HUD 中心做命中测试，折叠的楼内小队共用领队位置。
  function visible(left = 0, top = 0, right = innerWidth, bottom = innerHeight) {
    const units = labels.querySelectorAll<HTMLElement>(".unit[data-id]");
    const hit = new Set<string>();
    const roofs = new Set<string>();
    for (const el of units) {
      if (!el.style.transform || el.classList.contains("roof-stacked")) continue;
      const r = el.querySelector(".mini-hud")!.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x < left || x > right || y < top || y > bottom) continue;
      hit.add(el.dataset.id!);
      if (el.dataset.roofKey && el.classList.contains("roof-lead")) roofs.add(el.dataset.roofKey);
    }
    if (roofs.size) for (const el of units) {
      if (el.classList.contains("roof-stacked") && roofs.has(el.dataset.roofKey!)) hit.add(el.dataset.id!);
    }
    return hit;
  }

  function highlight(hit: Set<string>) {
    for (const el of labels.querySelectorAll<HTMLElement>(".unit[data-id]")) {
      el.classList.toggle("in-box", hit.has(el.dataset.id!));
    }
  }

  function cancel() {
    const active = !!(start || drag);
    if (start) {
      if (canvas.hasPointerCapture(start.pointer)) canvas.releasePointerCapture(start.pointer);
      box.hidden = true;
      highlight(new Set());
    }
    const moved = drag?.moved;
    start = drag = down = last = undefined;
    if (moved && !editor.inReplay) host.select(overlay.selectedIds);
    return active;
  }

  labels.addEventListener("pointerdown", e => {
    const el = (e.target as Element).closest<HTMLElement>(".unit[data-id]");
    if (!el || !e.isPrimary || e.button !== 0 || editor.inReplay) return;
    const id = el.dataset.id!;
    if (tools.tool === "eraser") return void editor.remove([id]);
    const mark = editor.get(id);
    if (!mark || !host.idle()) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = overlay.selectedIds;
    if (e.shiftKey) {
      last = undefined;
      return host.select(ids.includes(id) ? ids.filter(k => k !== id) : [...ids, id]);
    }
    // 同步或选中可能重建 DOM，按稳定的标记 ID 判定双击。
    if (last?.id === id && e.timeStamp - last.time < 360) {
      last = undefined;
      return host.select([...visible()].filter(k => {
        const other = editor.get(k);
        return other && sameLoadout(mark, other, catalog);
      }));
    }
    last = { id, time: e.timeStamp };
    const collapse = ids.length > 1 && ids.includes(id);
    if (!collapse) host.select([id]);
    drag = { id, pointer: e.pointerId, x: e.clientX, y: e.clientY, key: crypto.randomUUID(), collapse,
      moved: false, origins: overlay.selectedIds.map(k => editor.get(k)!) };
  });

  // 在相机控件之前只截获空闲状态的 Shift 左键，绘图和回放仍走原来的输入规则。
  canvas.addEventListener("pointerdown", e => {
    last = down = undefined;
    if (!e.isPrimary || e.button !== 0 || editor.inReplay || !host.idle()) return;
    if (!e.shiftKey) {
      down = [e.clientX, e.clientY];
      return;
    }
    e.stopImmediatePropagation();
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    start = { x: e.clientX, y: e.clientY, pointer: e.pointerId, add: e.ctrlKey || e.metaKey };
  }, true);

  function bounds(e: PointerEvent, origin: { x: number; y: number }) {
    const left = Math.min(e.clientX, origin.x), top = Math.min(e.clientY, origin.y);
    const right = Math.max(e.clientX, origin.x), bottom = Math.max(e.clientY, origin.y);
    return { left, top, right, bottom };
  }

  addEventListener("pointermove", e => {
    if (start?.pointer === e.pointerId) {
      const { left, top, right, bottom } = bounds(e, start);
      const hit = visible(left, top, right, bottom);
      box.hidden = false;
      Object.assign(box.style, { left: left + "px", top: top + "px", width: right - left + "px", height: bottom - top + "px" });
      highlight(hit);
      return;
    }
    const d = drag;
    if (!d || d.pointer !== e.pointerId || (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4)) return;
    if (!editor.writable || editor.inReplay || d.origins.some(m => editor.get(m.id)?.type !== "unit")) return void cancel();
    const p = pick(e.clientX, e.clientY);
    if (!p || !view.hf?.inside(...p)) return;
    if (!d.moved) {
      last = undefined;
      d.moved = true;
      host.select(overlay.selectedIds, true);
    }
    const anchor = d.origins.find(m => m.id === d.id)!.pts[0];
    host.move(d.origins, [p[0] - anchor[0], p[1] - anchor[1]], d.key);
  });

  addEventListener("pointerup", e => {
    if (!e.isPrimary || e.button !== 0) return;
    if (start?.pointer === e.pointerId) {
      const { left, top, right, bottom } = bounds(e, start);
      const append = start.add;
      cancel();
      if (Math.hypot(right - left, bottom - top) >= 4) {
        const hit = visible(left, top, right, bottom);
        if (append) for (const id of overlay.selectedIds) hit.add(id);
        host.select([...hit]);
      }
    } else if (drag?.pointer === e.pointerId) {
      const d = drag;
      drag = undefined;
      if (d.moved) host.select(overlay.selectedIds);
      else if (d.collapse && editor.get(d.id)?.type === "unit") host.select([d.id]);
    } else if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) {
      host.select([]);
    }
    down = undefined;
  });
  addEventListener("pointercancel", cancel);
  addEventListener("blur", cancel);
  return cancel;
}
