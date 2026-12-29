import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { Chess } from "chess.js";
import { ChessPieces } from "../src/chess/pieces.ts";

function setup(game = new Chess()) {
  const size = .6, y = 1.5;
  const root = new THREE.Group();
  root.position.set(13, 2, -15);
  root.rotation.y = .3;
  root.scale.setScalar(7);
  const geometry = new THREE.BoxGeometry(.4 * size, size, .4 * size).translate(0, size / 2, 0);
  const material = new THREE.MeshBasicMaterial();
  let frames = 0, released = 0;
  material.addEventListener("dispose", () => released++);
  geometry.addEventListener("dispose", () => released++);
  const square = s => new THREE.Vector3((s.charCodeAt(0) - 100.5) * size, y, (4.5 - +s[1]) * size);
  const pieces = new ChessPieces({ root, size, y, square, piece(color, type) {
    const model = new THREE.Group();
    model.name = color + type;
    model.add(new THREE.Mesh(geometry, material));
    return model;
  } }, () => frames++);
  pieces.sync(game, false);
  const board = root.getObjectByName("chess-pieces");
  const token = s => board.children.find(child => child.name === s);
  const hint = name => root.getObjectByName(name);
  const ray = s => new THREE.Raycaster(root.localToWorld(square(s)).add(new THREE.Vector3(0, 20, 0)), new THREE.Vector3(0, -1, 0));
  const settled = () => {
    const draws = frames;
    pieces.advance(10000);
    assert.equal(frames, draws, "停稳时不再发帧");
  };
  return { pieces, board, token, square, hint, ray, root, y, settled, released: () => released };
}

test("桌面棋子能按局部坐标拾取、轻压、提起、拖动、归位和释放，静止不发帧", () => {
  const game = new Chess();
  const { pieces, board, token, square, hint, ray, root, settled, released, y } = setup(game);
  assert.equal(board.children.length, 32);
  assert.equal(pieces.hit(ray("e2")), "e2");
  assert.equal(pieces.hit(ray("e4")), null);
  const pawn = token("e2");
  pieces.hover("e2");
  assert.ok(hint("hover:e2"));
  pieces.select("e2", ["e3", "e4"]);
  assert.ok(hint("held:e2") && hint("dot:e3") && hint("dot:e4"));
  pieces.advance(0);
  pieces.advance(36);
  assert.ok(pawn.scale.y < 1 && pawn.position.y === y);
  pieces.advance(150);
  assert.ok(pawn.position.y > y);
  settled();
  pieces.drag(square("d7"));
  assert.equal(pieces.hit(ray("d7")), "d7");
  pieces.sync(game, true);
  assert.ok(hint("held:e2"));
  pieces.select(null, []);
  pieces.advance(11000);
  pieces.advance(12000);
  assert.deepEqual(pawn.position, square("e2"));
  assert.equal(hint("dot:e3"), undefined);
  pieces.dispose();
  assert.equal(root.children.length, 0);
  assert.equal(released(), 0, "共享木纹和模型归棋盘所有");
});

test("单步远端 FEN 带弧线、落地回弹和最后一步，批量追赶直接对齐", () => {
  const game = new Chess();
  const { pieces, token, square, hint, y, settled } = setup(game);
  const pawn = token("e2");
  game.move("e4");
  pieces.sync(new Chess(game.fen()), true);
  assert.equal(token("e4"), pawn);
  assert.deepEqual(pawn.position, square("e2"));
  pieces.advance(0);
  pieces.advance(175);
  assert.ok(pawn.position.y > y && pawn.position.z < square("e2").z && pawn.position.z > square("e4").z);
  pieces.advance(343);
  assert.ok(pawn.scale.y < 1);
  pieces.advance(396);
  assert.ok(pawn.position.y > y);
  pieces.advance(700);
  assert.deepEqual(pawn.position, square("e4"));
  assert.ok(hint("last:e2") && hint("last:e4"));
  game.move("e5");
  game.move("Nf3");
  pieces.sync(game, true);
  assert.deepEqual(token("f3").position, square("f3"));
  assert.ok(hint("last:g1") && hint("last:f3"));
  settled();
});

test("王车易位的王与车各自从原位起步，双方长短易位均不丢子", () => {
  for (const [turn, rank] of [["w", "1"], ["b", "8"]]) {
    for (const [move, rookFrom, rookTo, kingTo] of [["O-O", "h", "f", "g"], ["O-O-O", "a", "d", "c"]]) {
      const game = new Chess("r3k2r/8/8/8/8/8/8/R3K2R " + turn + " KQkq - 0 1");
      const { pieces, board, token, square, settled } = setup(game);
      const king = token("e" + rank), rook = token(rookFrom + rank);
      game.move(move);
      pieces.sync(game, true);
      assert.equal(token(kingTo + rank), king);
      assert.equal(token(rookTo + rank), rook);
      assert.deepEqual(king.position, square("e" + rank));
      assert.deepEqual(rook.position, square(rookFrom + rank));
      pieces.advance(0);
      pieces.advance(180);
      assert.notEqual(rook.position.z, king.position.z);
      pieces.advance(700);
      assert.deepEqual(king.position, square(kingTo + rank));
      assert.deepEqual(rook.position, square(rookTo + rank));
      assert.equal(board.children.length, 6);
      settled();
    }
  }
});

test("吃过路兵标出斜向空格，收起被吃兵，拖动与落子连续", () => {
  const game = new Chess();
  for (const san of ["e4", "a6", "e5", "d5"]) game.move(san);
  const { pieces, board, token, square, hint, ray, settled } = setup(game);
  pieces.select("e5", ["d6", "e6"]);
  assert.ok(hint("capture:d6") && hint("dot:e6"));
  pieces.advance(0);
  pieces.advance(150);
  pieces.drag(square("d6"));
  const pawn = token("e5"), start = pawn.position.clone();
  const captured = token("d5");
  game.move("exd6");
  pieces.sync(game, true);
  assert.equal(token("d6"), pawn);
  assert.deepEqual(pawn.position, start);
  assert.equal(pieces.hit(ray("d5")), null);
  pieces.advance(200);
  pieces.advance(275);
  assert.ok(captured.scale.x > 0 && captured.scale.x < 1);
  pieces.advance(500);
  assert.equal(captured.parent, null);
  assert.equal(board.children.length, 31);
  assert.deepEqual(pawn.position, square("d6"));
  settled();
});

test("吃子升变后按规则高亮被将的王，减少动态效果立即定格", () => {
  const game = new Chess("4k2r/6P1/8/8/8/8/8/4K3 w - - 0 1");
  const { pieces, board, token, square, hint, settled } = setup(game);
  pieces.select("g7", ["h8", "h8", "h8", "h8"]);
  assert.ok(hint("capture:h8"));
  const pawn = token("g7");
  game.move("gxh8=Q+");
  pieces.sync(game, true);
  assert.ok(hint("check:e8"));
  pieces.advance(0);
  pieces.advance(60);
  assert.equal(pawn.children[0].name, "wp");
  pieces.reduce(true);
  assert.equal(token("h8"), pawn);
  assert.equal(pawn.children[0].name, "wq");
  assert.deepEqual(pawn.position, square("h8"));
  assert.equal(board.children.length, 3);
  game.move("Kd7");
  pieces.sync(game, true);
  assert.equal(hint("check:e8"), undefined);
  assert.deepEqual(token("d7").position, square("d7"));
  settled();
});
