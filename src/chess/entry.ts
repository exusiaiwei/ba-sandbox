import * as THREE from "three";
import type { Backdrop } from "../backdrop";
import type { Room } from "../room";
import type { Store } from "../store";
import type { View } from "../view";
import { element as $ } from "../shell-ui";
import type { createTable } from "./table";

// 桌上仍是原来的合批摆件，第一次坐下或收到走子后才载入规则、拆分棋子。
export function setupChess(view: View, backdrop: Backdrop, store: Store, room: Room,
  reduced: MediaQueryList, available: () => boolean) {
  const button = $<HTMLButtonElement>("chessBtn");
  const dialog = $<HTMLDialogElement>("chessTable");
  const canvas = view.canvas;
  let model: THREE.Object3D | null = null;
  let table: ReturnType<typeof createTable> | undefined;
  let channel = store.table?.chess;
  const ready = () => model && backdrop.props.visible && available();

  async function load(open: boolean) {
    const current = model;
    if (!current) return;
    if (!table) {
      const { createTable } = await import("./table");
      if (current !== model) return;
      table ??= createTable(view, backdrop, store, room, reduced);
    }
    if (!table.root()) table.mount(current);
    if (open && ready()) table.open();
  }

  backdrop.onChessSet = next => {
    table?.unmount();
    model = next;
    lastHeight = NaN;
    button.hidden = !next;
    canvas.classList.remove("chess-near");
    if (next && (table || channel?.state?.moves.length)) void load(false);
    view.requestRender();
  };
  button.onclick = () => { if (ready()) void load(true); };
  $("hintBtn").addEventListener("click", () => { button.hidden = !ready(); });
  const changed = () => {
    if (table) table.refresh();
    else if (channel?.state?.moves.length) void load(false);
  };
  store.onRoomChange(() => {
    if (channel) channel.onChange = undefined;
    channel = store.table?.chess;
    if (channel) channel.onChange = changed;
    table?.close();
    changed();
  });
  store.onActivity(() => { if (store.table?.activity?.replay) table?.close(); });
  store.onStatus(() => table?.refresh());
  view.onFrameStart(() => { if (dialog.open && !ready()) table?.close(); });

  // 只响应平移工具下的短点击。照常把在棋盘上开始的拖动交给沙盘镜头。
  const ray = new THREE.Raycaster(), cursor = new THREE.Vector2();
  const bounds = new THREE.Box3();
  let lastHeight = NaN;
  const over = (e: PointerEvent) => {
    if (!ready() || canvas.dataset.tool !== "pan" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    cursor.set(2 * e.clientX / canvas.clientWidth - 1, 1 - 2 * e.clientY / canvas.clientHeight);
    ray.setFromCamera(cursor, view.camera);
    const root = table?.root() ?? model!;
    if (lastHeight !== backdrop.props.position.y) {
      root.updateWorldMatrix(true, false);
      bounds.setFromObject(root);
      lastHeight = backdrop.props.position.y;
    }
    if (!ray.ray.intersectsBox(bounds)) return false;
    return ray.intersectObject(root).length > 0;
  };
  let start: PointerEvent | undefined;
  canvas.addEventListener("pointerdown", e => {
    start = e.isPrimary && e.button === 0 && over(e) ? e : undefined;
  }, true);
  canvas.addEventListener("pointermove", e => {
    if (start && Math.hypot(start.clientX - e.clientX, start.clientY - e.clientY) > 5) start = undefined;
    canvas.classList.toggle("chess-near", !e.buttons && over(e));
  }, true);
  canvas.addEventListener("pointerup", e => {
    if (start?.pointerId === e.pointerId && over(e)) void load(true);
    start = undefined;
  }, true);
  canvas.addEventListener("pointercancel", () => { start = undefined; });
  return {
    center(square?: string) {
      if (table?.root()) return table.center(square);
      if (!model) return null;
      const p = model.getWorldPosition(new THREE.Vector3()).project(view.camera);
      return [(p.x + 1) * canvas.clientWidth / 2, (1 - p.y) * canvas.clientHeight / 2];
    },
    fen: () => table?.fen(),
  };
}
