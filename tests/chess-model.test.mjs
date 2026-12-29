import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { splitChessSet } from "../src/chess/model.ts";

// 与模板使用同一个 GLB 和解码器，用 sharp 替代浏览器的位图解码。
async function loadModel(t) {
  globalThis.self = globalThis;
  globalThis.createImageBitmap = async file => {
    const { data, info } = await sharp(Buffer.from(await file.arrayBuffer()))
      .removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { ...info, data, close() {} };
  };
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.self; });
  const bytes = await readFile(new URL("../public/models/chess_set.glb", import.meta.url));
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return (await loader.parseAsync(Uint8Array.from(bytes).buffer, "")).scene;
}

test("桌面棋盘 64 格与实物贴图对齐，a1 暗、h1 亮，原模板可继续使用", async t => {
  const model = await loadModel(t);
  const set = splitChessSet(model);
  t.after(() => set.dispose());
  assert.equal(set.root.getObjectsByProperty("isMesh", true).length, 1);
  assert.equal(model.getObjectsByProperty("isMesh", true).length, 3);
  const board = set.root.getObjectByName("board");
  assert.equal(board.geometry, model.getObjectByName("board").geometry);
  assert.equal(board.material, model.getObjectByName("board").material);
  const map = board.material.map;
  const { width, height, data, channels } = map.image;
  const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, -1, 0));
  for (let file = 0; file < 8; file++) for (let rank = 1; rank <= 8; rank++) {
    const name = "abcdefgh"[file] + rank;
    const p = set.square(name);
    assert.deepEqual(p.toArray(), [(file - 3.5) * set.size, set.y, (4.5 - rank) * set.size]);
    ray.ray.origin.set(p.x, 1, p.z);
    const hit = ray.intersectObject(board)[0];
    assert.ok(Math.abs(hit.point.y - set.y) < 1e-6);
    const { x, y } = map.transformUv(hit.uv);
    const red = data[(Math.floor(y * height) * width + Math.floor(x * width)) * channels];
    assert.equal(red > 128, (file + rank) % 2 === 0, name);
  }
  assert.throws(() => set.square("a9"), RangeError);
});

test("原件 32 子保留全部面、材质和马头朝向，升变复用几何且不释放模板资源", async t => {
  const model = await loadModel(t);
  let sharedDisposals = 0;
  for (const mesh of model.getObjectsByProperty("isMesh", true)) {
    for (const resource of [mesh.material, mesh.geometry]) {
      resource.addEventListener("dispose", () => sharedDisposals++);
    }
  }
  const set = splitChessSet(model);
  const geometries = new Set();
  const heights = { p: 0.0534, r: 0.0603, n: 0.0749, b: 0.0853, q: 0.0900, k: 0.0946 };
  let disposals = 0;
  for (const color of ["w", "b"]) {
    const original = model.getObjectByName(color === "w" ? "piece_rook_white_01" : "piece_rook_black_01");
    let indices = 0;
    for (const [i, type] of [..."rnbqkbnrpppppppp"].entries()) {
      const piece = set.piece(color, type);
      const mesh = piece.getObjectByProperty("isMesh", true);
      assert.equal(mesh.material, original.material);
      const { geometry } = mesh;
      geometries.add(geometry);
      indices += geometry.index.count;
      geometry.addEventListener("dispose", () => disposals++);
      const box = new THREE.Box3().setFromObject(piece, true);
      assert.equal(box.min.y, 0);
      assert.ok(Math.abs(box.max.y - heights[type]) < 0.0002, color + type);
      for (const axis of ["x", "z"]) {
        assert.ok(box.min[axis] > -set.size / 2 && box.max[axis] < set.size / 2);
      }
      if (type === "n") assert.equal(-box.min.z > box.max.z, color === "w");
      const rank = color === "w" ? (i < 8 ? 1 : 2) : (i < 8 ? 8 : 7);
      set.root.add(piece);
      piece.position.copy(set.square("abcdefgh"[i % 8] + rank));
      if (type === "q") {
        const promoted = set.piece(color, type);
        assert.equal(promoted.getObjectByProperty("isMesh", true).geometry, geometry);
        assert.equal(promoted.parent, null);
        assert.equal(promoted.position.length(), 0);
        assert.equal(piece.position.x, -set.size / 2);
      }
    }
    assert.equal(indices, original.geometry.index.count);
  }
  assert.equal(geometries.size, 32);
  set.dispose();
  set.dispose();
  assert.equal(disposals, 32);
  assert.equal(sharedDisposals, 0);
});
