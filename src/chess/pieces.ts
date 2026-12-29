import * as THREE from "three";
import { Chess, type Piece, type Square } from "chess.js";
import { samplePieceMotion } from "../board/piece-motion.ts";
import type { splitChessSet } from "./model.ts";

type SetModel = ReturnType<typeof splitChessSet>;
type Token = Piece & { body: THREE.Group; lift: number };
type Motion = { start?: number; duration: number; frame(ms: number): void };

const smooth = (t: number) => t * t * (3 - 2 * t);
const pick = (from: number, ms: number) => samplePieceMotion({ phase: "pick", from }, ms);
const land = (from: number, ms: number) => samplePieceMotion({ phase: "land", from }, ms);

// 格宽为 1，按半径列出 [位置、颜色、透明度]。用顶点色做细小的铜边和阴影，不依赖屏幕像素或贴图。
function inlay(stops: number[][], split = false) {
  const pos: number[] = [], colors: number[] = [], indices: number[] = [];
  const n = split ? 4 : 1, steps = 48 / n;
  for (let part = 0; part < n; part++) {
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const angle = 2 * Math.PI * (part + (split ? .13 + .74 * t : t)) / n;
      for (let j = 0; j < stops.length; j++) {
        const [radius, color, alpha] = stops[j];
        const { r, g, b } = new THREE.Color(color);
        pos.push(Math.cos(angle) * radius, 0, -Math.sin(angle) * radius);
        colors.push(r, g, b, alpha);
        if (j && i) {
          const k = pos.length / 3 - 1, p = k - stops.length;
          indices.push(p - 1, p, k, p - 1, k, k - 1);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 4));
  geo.setIndex(indices);
  return geo;
}

const brass = 0xffda8b, umber = 0x4b2b13;
const ring = (color: number, width: number, opacity: number, split = false) => inlay([
  [.431 - width, umber, 0], [.442 - width, umber, .86 * opacity],
  [.45 - width, color, opacity], [.45, color, opacity], [.455, umber, .86 * opacity], [.468, umber, 0],
], split);

/** 呈现层只读取棋局。位置与手势均在棋盘局部空间，模型资源由拆分后的棋具统一管理。 */
export class ChessPieces {
  private set: SetModel;
  private render: () => void;
  private board = new Map<Square, Token>();
  private motions = new Map<Token, Motion>();
  private fen = "";
  private selected: Square | null = null;
  private dragging = false;
  private hovered: Square | null = null;
  private targets = new Set<Square>();
  private last?: { from: Square; to: Square };
  private check?: Square;
  private reduced = false;

  private men = new THREE.Group();
  private hints = new THREE.Group();
  private material = new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, toneMapped: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  });
  private glyphs = {
    held: ring(brass, .024, 1),
    hover: ring(0xffe6b8, .014, .7),
    last: ring(0xdaba74, .015, .52, true),
    check: ring(0xf96545, .042, 1),
    capture: ring(0xff9563, .035, 1, true),
    dot: inlay([[0, 0xffe6ab, 1], [.075, brass, 1], [.092, 0xba7b35, 1], [.1, umber, .9], [.121, umber, 0]]),
  };
  private shadows = new THREE.InstancedMesh(inlay([
    [0, 0x1e0e06, .48], [.24, 0x251407, .36], [.36, 0x251407, .12], [.43, 0x251407, 0],
  ]), this.material, 64);

  constructor(set: SetModel, render: () => void) {
    this.set = set;
    this.render = render;
    this.men.name = "chess-pieces";
    this.hints.name = "chess-inlays";
    this.shadows.count = 0;
    this.shadows.renderOrder = 1;
    set.root.add(this.men, this.shadows, this.hints);
  }

  private redrawHints() {
    this.hints.clear();
    const hints = new Map<Square, keyof typeof this.glyphs>();
    if (this.last) {
      hints.set(this.last.from, "last");
      hints.set(this.last.to, "last");
    }
    if (this.hovered) hints.set(this.hovered, "hover");
    if (this.selected) {
      const pawn = this.board.get(this.selected)?.type === "p";
      for (const to of this.targets) {
        // 兵斜走到空格也是吃子（吃过路兵）。
        const capture = this.board.has(to) || (pawn && this.selected[0] !== to[0]);
        hints.set(to, capture ? "capture" : "dot");
      }
      hints.set(this.selected, "held");
    }
    if (this.check) hints.set(this.check, "check");
    for (const [square, kind] of hints) {
      const mesh = new THREE.Mesh(this.glyphs[kind], this.material);
      mesh.name = kind + ":" + square;
      mesh.position.copy(this.set.square(square));
      mesh.position.y += this.set.size * .005;
      mesh.scale.setScalar(this.set.size * (square === this.hovered && kind === "dot" ? 1.35 : 1));
      mesh.renderOrder = 2;
      this.hints.add(mesh);
    }
    this.render();
  }

  private redrawShadows() {
    const m = new THREE.Matrix4(), { size, y } = this.set;
    let i = 0;
    for (const token of this.board.values()) {
      const { x, z } = token.body.position;
      const r = size * (1 - .12 * Math.min(2, Math.max(0, token.lift)));
      this.shadows.setMatrixAt(i++, m.makeScale(r, 1, r).setPosition(x, y + size * .002, z));
    }
    this.shadows.count = i;
    this.shadows.instanceMatrix.needsUpdate = true;
    this.shadows.computeBoundingSphere();
  }

  private place(t: Token, point: THREE.Vector3, lift: number, scale = 1) {
    const { size, y } = this.set;
    t.lift = lift;
    // 轻压时只收底座的高度，不让棋子穿过木板。
    t.body.position.set(point.x, y + Math.max(0, lift) * size * .36, point.z);
    t.body.scale.set(scale, scale * (1 + Math.min(0, lift) * .22), scale);
  }

  private play(t: Token, duration: number, frame: Motion["frame"]) {
    if (this.reduced) frame(duration);
    else this.motions.set(t, { duration, frame });
  }

  private finish(except?: Token) {
    for (const [t, motion] of this.motions) {
      if (t === except) continue;
      motion.frame(motion.duration);
      this.motions.delete(t);
    }
  }

  private travel(t: Token, dest: THREE.Vector3, promote?: Piece["type"], castleRook = false) {
    const start = t.body.position.clone(), lift = t.lift;
    const distance = Math.hypot(start.x - dest.x, start.z - dest.z) / this.set.size;
    const rise = distance < .05 || lift > .8 ? 0 : 110;
    const slide = (distance < .05 ? 0 : 85 + Math.min(125, 24 * distance)) + (promote ? 105 : 0);
    const top = slide ? 1 : lift;
    const arch = castleRook ? 2 : t.type === "n" ? 1.9 : .65;
    const point = new THREE.Vector3();
    this.play(t, rise + slide + 222, ms => {
      const progress = slide ? smooth(THREE.MathUtils.clamp((ms - rise) / slide, 0, 1)) : 1;
      if (ms >= rise + slide) {
        this.place(t, dest, land(top, ms - rise - slide));
      } else if (ms < rise) {
        const height = lift <= 0 ? pick(lift, ms * 150 / rise) : THREE.MathUtils.lerp(lift, top, smooth(ms / rise));
        this.place(t, start, height);
      } else {
        const arc = Math.sin(progress * Math.PI);
        point.lerpVectors(start, dest, progress);
        // 易位时车略向棋盘外侧绕行，避免两个底座相穿。
        if (castleRook) point.z += arc * this.set.size * (t.color === "w" ? .75 : -.75);
        const height = THREE.MathUtils.lerp(rise ? top : lift, top, progress) + arc * arch;
        const scale = promote ? smooth(Math.min(1, Math.abs(progress - .5) * 2.8)) : 1;
        this.place(t, point, height, scale);
      }
      if (promote && t.type !== promote && progress >= .5) {
        t.type = promote;
        t.body.clear().add(this.set.piece(t.color, promote));
      }
    });
  }

  sync(game: Chess, animate: boolean) {
    const fen = game.fen();
    if (animate && this.fen === fen) return;
    // 远端也可能只给 FEN。优先从上局匹配一步，避免每步都让 chess.js 重放整盘历史。
    const next = animate && this.fen ? new Chess(this.fen).moves({ verbose: true }).find(m => m.after === fen) : undefined;
    const last = next ?? game.history({ verbose: true }).at(-1);
    const move = animate && !this.reduced && last?.before === this.fen ? last : undefined;
    const from = new Map<Square, Square>();
    if (move) {
      from.set(move.to, move.from);
      const rank = move.from[1];
      if (move.isKingsideCastle()) from.set(("f" + rank) as Square, ("h" + rank) as Square);
      if (move.isQueensideCastle()) from.set(("d" + rank) as Square, ("a" + rank) as Square);
    }

    const old = this.board;
    this.board = new Map();
    // 连续快走先收完上一步（尤其是升变），保留这一步手里棋子的真实高度。
    this.finish(move && this.selected ? old.get(this.selected) : undefined);
    this.check = game.isCheck() ? game.findPiece({ color: game.turn(), type: "k" })[0] : undefined;
    this.last = last;
    this.fen = fen;
    for (const piece of game.board().flat()) {
      if (!piece) continue;
      const { color, type, square } = piece;
      const origin = from.get(square) ?? square;
      const previous = old.get(origin);
      const dest = this.set.square(square);
      let token: Token;
      if (previous && previous.color === color && (origin !== square || previous.type === type)) {
        old.delete(origin);
        token = previous;
        if (origin !== square) this.travel(token, dest, move?.promotion, origin !== move?.from);
        else if (!move) this.place(token, dest, 0);
        else if (square === this.selected) this.travel(token, dest);
      } else {
        const body = new THREE.Group();
        body.add(this.set.piece(color, type));
        this.men.add(body);
        token = { color, type, body, lift: 0 };
        this.place(token, dest, 0);
      }
      token.body.name = square;
      this.board.set(square, token);
    }
    // 按新旧局面之差收走被吃的棋子，吃过路兵时它不在落点上。
    for (const t of old.values()) {
      this.motions.delete(t);
      if (!move) t.body.removeFromParent();
      else {
        t.body.name = "captured";
        const start = t.body.position.clone(), lift = t.lift;
        this.play(t, 145, ms => {
          const f = smooth(ms / 145);
          if (f >= 1) t.body.removeFromParent();
          else this.place(t, start, lift + .3 * f, 1 - f);
        });
      }
    }
    this.dragging = false;
    this.selected = this.hovered = null;
    this.targets.clear();
    this.redrawShadows();
    this.redrawHints();
  }

  select(from: Square | null, targets: readonly Square[]) {
    const held = from && this.board.get(from);
    if (this.selected && from !== this.selected) {
      const old = this.board.get(this.selected);
      if (old) this.travel(old, this.set.square(this.selected));
    }
    if (held && from && (from !== this.selected || this.dragging)) {
      const lift = held.lift;
      const start = held.body.position.clone(), dest = this.set.square(from);
      const point = new THREE.Vector3();
      this.dragging = false;
      this.play(held, 150, ms => {
        if (this.dragging) point.copy(held.body.position);
        else if (ms === 150) point.copy(dest);
        else point.lerpVectors(start, dest, smooth(ms / 150));
        this.place(held, point, lift >= 1 ? 1 : pick(lift, ms));
      });
    }
    if (this.reduced) this.redrawShadows();
    this.dragging = false;
    this.selected = held ? from : null;
    this.targets = new Set(targets);
    this.redrawHints();
  }

  drag(point: THREE.Vector3) {
    const t = this.selected && this.board.get(this.selected);
    if (!t) return;
    this.dragging = true;
    this.place(t, point, t.lift);
    this.redrawShadows();
    this.render();
  }

  hover(square: Square | null) {
    if (this.hovered === square) return;
    this.hovered = square;
    this.redrawHints();
  }

  hit(ray: THREE.Raycaster): Square | null {
    this.men.updateWorldMatrix(true, true);
    const pieces: THREE.Object3D[] = [];
    for (const [square, token] of this.board) {
      if (!this.dragging || square !== this.selected) pieces.push(token.body);
    }
    let obj = ray.intersectObjects(pieces, true)[0]?.object;
    if (!obj) return null;
    while (obj.parent && obj.parent !== this.men) obj = obj.parent;
    return obj.name as Square;
  }

  advance(now: number) {
    if (!this.motions.size) return;
    for (const [t, m] of this.motions) {
      m.start ??= now;
      const ms = Math.min(m.duration, Math.max(0, now - m.start));
      m.frame(ms);
      if (ms === m.duration) this.motions.delete(t);
    }
    this.redrawShadows();
    if (this.motions.size) this.render();
  }

  reduce(on: boolean) {
    this.reduced = on;
    if (on && this.motions.size) {
      this.finish();
      this.redrawShadows();
      this.render();
    }
  }

  dispose() {
    this.men.removeFromParent();
    this.hints.removeFromParent();
    this.shadows.removeFromParent();
    this.shadows.dispose();
    this.shadows.geometry.dispose();
    for (const geo of Object.values(this.glyphs)) geo.dispose();
    this.material.dispose();
    this.men.clear();
    this.hints.clear();
    this.board.clear();
    this.motions.clear();
  }
}
