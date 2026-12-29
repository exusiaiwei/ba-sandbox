import * as THREE from "three";
import { Chess, type Square, type Move } from "chess.js";
import type { Backdrop } from "../backdrop";
import { focusBoard } from "./focus";
import type { Room } from "../room";
import type { RoomChess } from "../room-chess";
import type { Store } from "../store";
import type { View } from "../view";
import { closePopovers, element as $ } from "../shell-ui";
import { splitChessSet } from "./model";
import { ChessPieces } from "./pieces";
import "./table.css";

const color = (side: string) => side === "w" ? "白" : "黑";

function result(game: Chess) {
  if (game.isCheckmate()) return "将死 · " + (game.turn() === "w" ? "黑" : "白") + "方胜";
  if (game.isStalemate()) return "和棋 · 逼和";
  if (game.isInsufficientMaterial()) return "和棋 · 子力不足";
  if (game.isThreefoldRepetition()) return "和棋 · 三次重复";
  if (game.isDrawByFiftyMoves()) return "和棋 · 五十回合";
  return "";
}

export function createTable(view: View, backdrop: Backdrop, store: Store, room: Room, reduced: MediaQueryList) {
  const button = (id: string) => $<HTMLButtonElement>("chess" + id);
  const dialog = $<HTMLDialogElement>("chessTable"), surface = $("chessSurface");
  const promotion = $("chessPromotion"), white = button("White"), black = button("Black");
  const restart = button("Restart"), leave = button("Leave"), undo = button("Undo");
  const local = new Chess();
  let game = local;
  let channel: RoomChess | undefined;
  let log: string[] = [];
  let verdict = "", status = "", pending = false, flipped = false, confirm = false;
  let selected: Square | null = null, legal: Move[] = [], choices: Move[] = [];
  let down: { id: number; x: number; y: number; dragging: boolean; deselect: boolean } | undefined;
  let set: ReturnType<typeof splitChessSet> | undefined;
  let pieces: ChessPieces | undefined;
  const finishes: THREE.MeshStandardMaterial[] = [];

  let focus: ReturnType<typeof focusBoard> | undefined;
  const frame = () => focus?.frame(flipped);

  function canMove() {
    return !verdict && !pending && (!store.room || (!store.readOnly && channel?.state?.you === game.turn()));
  }

  function draw() {
    if (!dialog.open) return;
    const state = channel?.state, you = state?.you;
    const shared = !!store.room, unavailable = shared && !state;
    for (const [btn, side, name] of [[white, "w", state?.white], [black, "b", state?.black]] as const) {
      btn.textContent = !shared ? color(side) + "方" : name ? (side === you ? "我 · " : "") + name
        : (you || unavailable || store.readOnly ? color(side) + "方空席" : "执" + color(side));
      btn.title = color(side) + "方" + (name ? " · " + name : "");
      btn.disabled = !shared || !!name || !!you || unavailable || store.readOnly || pending;
      btn.classList.toggle("turn", !verdict && !unavailable && game.turn() === side);
    }
    const turn = you === game.turn() ? "轮到你" : color(game.turn()) + "方走棋";
    $("chessTurn").textContent = unavailable ? "棋局未连接" : verdict || (game.isCheck() ? "将军 · " : "") + turn;
    const note = !shared ? "本机练习" : store.readOnly ? "只读" : you ? "执" + color(you) : "围观";
    const last = log.at(-1);
    const step = last ? Math.ceil(log.length / 2) + (log.length % 2 ? ". " : "… ") + last.slice(0, 2)
      + " → " + last.slice(2) : "";
    $("chessCaption").textContent = status || (state?.restart
      ? (state.restart === you ? "等待对方同意" : color(state.restart) + "方提议重开")
      : [note, step].filter(Boolean).join(" · "));
    leave.hidden = !you;
    leave.disabled = pending;
    undo.hidden = shared;
    undo.disabled = !log.length;
    restart.hidden = shared && !you;
    restart.disabled = pending || !log.length || !!(you && you === state?.restart);
    restart.textContent = confirm ? "确认重开" : state?.restart && state.restart !== you ? "同意重开" : "重新开局";
    promotion.hidden = !choices.length;
  }

  function release() {
    if (down && surface.hasPointerCapture(down.id)) surface.releasePointerCapture(down.id);
    down = undefined;
    surface.style.cursor = "";
  }

  function clear() {
    release();
    choices = [];
    selected = null;
    legal = [];
    confirm = false;
    pieces?.hover(null);
    pieces?.select(null, []);
    draw();
  }

  function sync(animate: boolean) {
    verdict = result(game);
    pieces?.sync(game, animate);
    status = "";
    clear();
  }

  function refresh() {
    const next = store.table?.chess;
    const switchTable = next !== channel;
    const state = next?.state;
    channel = next;
    if (!store.room) {
      if (game !== local) {
        game = local;
        log = game.history({ verbose: true }).map(m => m.lan);
        flipped = false;
        sync(false);
      }
    } else {
      const moves = state?.moves ?? [];
      const extend = !switchTable && game !== local && moves.length >= log.length && log.every((m, i) => m === moves[i]);
      const start = extend ? log.length : 0;
      if (!extend) game = new Chess();
      for (const m of moves.slice(start)) game.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
      log = moves;
      if (switchTable || !state) flipped = false;
      if (!extend || start !== moves.length) sync(extend && moves.length === start + 1);
      else if (!canMove()) clear();
    }
    draw();
  }

  async function send(op: Parameters<RoomChess["act"]>[0], value?: string) {
    const current = channel;
    if (!current || pending) return;
    pending = true;
    status = "";
    draw();
    try {
      await current.act(op, value);
      if (channel === current && (op === "white" || op === "black")) {
        flipped = op === "black";
        frame();
      }
    } catch (e) {
      if (channel === current) {
        status = (e as Error).message;
        clear();
      }
    } finally {
      pending = false;
      draw();
    }
  }

  function play(m: Move) {
    release();
    choices = [];
    if (!canMove()) return clear();
    if (store.room) void send("move", m.lan);
    else {
      game.move(m);
      log.push(m.lan);
      sync(true);
    }
  }

  function land(to: Square | null) {
    const moves = legal.filter(m => m.to === to);
    if (!moves.length) return clear();
    if (moves.length === 1) return play(moves[0]);
    choices = moves;
    pieces?.select(selected, legal.map(m => m.to));
    draw();
  }

  const caster = new THREE.Raycaster(), ray = new THREE.Ray(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  const point = new THREE.Vector3(), inv = new THREE.Matrix4(), cursor = new THREE.Vector2();
  function locate(e: PointerEvent): Square | null {
    if (!set) return null;
    const rect = view.canvas.getBoundingClientRect();
    cursor.set(2 * (e.clientX - rect.left) / rect.width - 1, 1 - 2 * (e.clientY - rect.top) / rect.height);
    caster.setFromCamera(cursor, focus!.camera);
    plane.constant = -set.y;
    ray.copy(caster.ray).applyMatrix4(inv.copy(set.root.matrixWorld).invert());
    if (!ray.intersectPlane(plane, point)) return null;
    const file = Math.floor(point.x / set.size + 4), rank = Math.floor(4 - point.z / set.size);
    return file < 0 || file > 7 || rank < 0 || rank > 7 ? null : "abcdefgh"[file] + (rank + 1) as Square;
  }

  surface.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || !canMove() || down || choices.length) return;
    confirm = false;
    status = "";
    const square = locate(e);
    const hit = pieces?.hit(caster);
    // 斜视下棋身可能探到邻格。点空格落子时以格为准，点棋身吃子时允许直接点中目标。
    const to = legal.find(m => m.to === square) ?? legal.find(m => m.to === hit);
    if (to) return land(to.to);
    const from = hit && hit !== selected ? hit : square ?? hit;
    if (!from || game.get(from)?.color !== game.turn()) return clear();
    surface.setPointerCapture(e.pointerId);
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, dragging: false, deselect: selected === from };
    selected = from;
    legal = game.moves({ square: from, verbose: true });
    pieces?.select(from, legal.map(m => m.to));
    pieces?.hover(null);
    surface.style.cursor = "grabbing";
    draw();
  };
  surface.onpointermove = e => {
    if (!canMove() || choices.length || !e.isPrimary) return;
    const square = locate(e);
    if (down) {
      if (down.id !== e.pointerId) return;
      down.dragging ||= Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 4;
      if (down.dragging && square) pieces?.drag(point);
    } else {
      surface.style.cursor = square && game.get(square)?.color === game.turn() ? "grab"
        : legal.some(m => m.to === square) ? "pointer" : "";
    }
    pieces?.hover(square);
  };
  surface.onpointerup = e => {
    if (!down || down.id !== e.pointerId) return;
    const { dragging, deselect } = down;
    release();
    if (dragging) land(locate(e));
    else if (deselect) clear();
  };
  surface.onlostpointercapture = surface.onpointercancel = e => { if (down?.id === e.pointerId) clear(); };
  surface.onpointerleave = () => pieces?.hover(null);
  dialog.oncontextmenu = e => { e.preventDefault(); clear(); };
  promotion.onclick = e => {
    const choice = (e.target as HTMLElement).closest("button")?.dataset.choice;
    const move = choices.find(m => m.promotion === choice);
    if (move) play(move);
    else if (choice === "") clear();
  };
  white.onclick = () => void send("white", room.name);
  black.onclick = () => void send("black", room.name);
  leave.onclick = () => { clear(); void send("leave"); };
  restart.onclick = () => {
    const state = channel?.state;
    if (!confirm && !state?.restart && (!state?.white || !state.black || verdict)) {
      clear();
      confirm = true;
      draw();
      return;
    }
    clear();
    if (store.room) void send("restart");
    else {
      local.reset();
      log = [];
      sync(false);
    }
  };
  undo.onclick = () => {
    if (store.room || !local.undo()) return;
    log.pop();
    sync(false);
  };
  button("Flip").onclick = () => {
    clear();
    flipped = !flipped;
    frame();
  };
  button("Back").onclick = close;
  dialog.oncancel = e => { e.preventDefault(); if (selected || confirm) clear(); else close(); };
  window.addEventListener("keydown", e => {
    if (!dialog.open) return;
    e.stopImmediatePropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      if (selected || confirm) clear();
      else close();
    }
  }, true);
  window.addEventListener("blur", () => { if (down) clear(); });
  reduced.addEventListener("change", () => pieces?.reduce(reduced.matches));
  view.onResize(frame);
  view.onBeforeRender(() => pieces?.advance(performance.now()));

  function close() {
    if (!dialog.open) return;
    clear();
    dialog.close();
    document.body.classList.remove("chess-open");
    focus?.dispose();
    focus = undefined;
  }

  return {
    mount(model: THREE.Object3D) {
      const raw = model.clone();
      raw.scale.setScalar(1);
      // 特写里压住石材反光，浅色格上的象牙白也能看清轮廓。共享模板保留原材质。
      raw.traverse(o => {
        if (!(o instanceof THREE.Mesh) || !(o.material instanceof THREE.MeshStandardMaterial)) return;
        const mat = o.material.clone();
        if (o.name === "board") {
          mat.color.setRGB(.72, .68, .6);
          mat.envMapIntensity = .32;
        } else if (o.name === "piece_rook_white_01") {
          mat.color.setRGB(.94, .81, .61);
          mat.envMapIntensity = .34;
        }
        finishes.push(mat);
        o.material = mat;
      });
      set = splitChessSet(raw);
      set.root.scale.copy(model.scale);
      model.parent!.add(set.root);
      model.removeFromParent();
      pieces = new ChessPieces(set, () => view.requestRender());
      pieces.reduce(reduced.matches);
      refresh();
      pieces.sync(game, false);
      view.requestRender();
    },
    unmount() {
      close();
      pieces?.dispose();
      set?.dispose();
      for (const mat of finishes.splice(0)) mat.dispose();
      set = pieces = undefined;
    },
    open() {
      if (dialog.open) return;
      closePopovers();
      room.stopFollow();
      status = "";
      document.body.classList.add("chess-open");
      dialog.showModal();
      focus = focusBoard(view, backdrop, set!);
      frame();
      draw();
    },
    close, refresh,
    root: () => set?.root,
    fen: () => game.fen(),
    center(square?: string) {
      const p = set!.root.localToWorld(square ? set!.square(square) : new THREE.Vector3(0, set!.y, 0))
        .project(focus?.camera ?? view.camera);
      const rect = view.canvas.getBoundingClientRect();
      return [rect.left + (p.x + 1) * rect.width / 2, rect.top + (1 - p.y) * rect.height / 2];
    },
  };
}
