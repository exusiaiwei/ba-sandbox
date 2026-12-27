import test from "node:test";
import assert from "node:assert/strict";
import { Group } from "three";
import { MapInk, softenStroke } from "../src/board/strokes.ts";

const ground = () => 0;

test("手绘折角局部收圆，端点、回折和输入的原始坐标保留", () => {
  const path = [[0, 0], [100, 0], [100, 50]];
  const copy = structuredClone(path);
  const pts = softenStroke(path);
  assert.deepEqual(path, copy);
  assert.deepEqual(pts[0], path[0]);
  assert.deepEqual(pts.at(-1), path.at(-1));
  assert.ok(pts.length > 3);
  assert.ok(pts.slice(1, -1).every(([x, y]) => x >= 91 && x <= 100 && y >= 0 && y <= 9));
  for (const x of [0, 5, 10]) {
    const line = [[0, 0], [5, 0], [x, 0]];
    assert.deepEqual(softenStroke(line), line);
  }
});

test("箭尖对齐真实终点，缩放后恢复之前被收短的线段，途中转弯不变形", () => {
  const ink = new MapInk(), group = new Group();
  const path = [0, 0, 0, 0, 0, 30, 70, 0, 30, 90, 0, 30, 100, 0, 30];
  const head = ink.draw(group, "route", path, "#55ddaa", false, 1, ground);
  const [rim, tip, body, fill] = group.children;
  assert.equal(rim.geometry, body.geometry);
  assert.ok(rim.material.linewidth > body.material.linewidth);
  assert.ok(!body.material.depthTest && !body.material.depthWrite);
  const end = body.geometry.attributes.instanceEnd;
  assert.equal(end.getX(0), 0);
  assert.equal(end.getZ(0), 30);
  for (const zoom of [1, 4, .25, 30, 1]) {
    head.layout(zoom, ground);
    const pos = tip.geometry.attributes.position;
    assert.deepEqual([pos.getX(0), pos.getZ(0)], [100, 30]);
    assert.ok(fill.geometry.attributes.position.getX(0) < 100);
    const n = body.geometry.instanceCount;
    assert.ok(end.getX(n - 1) < 100);
    for (let i = 0; i < n - 1; i++) assert.equal(end.getX(i), path[(i + 1) * 3]);
  }
  assert.equal(body.geometry.instanceCount, 4);
  assert.equal(path.at(-3), 100);
  ink.dispose();
});

test("虚线、描边共用几何体，短划随视距更新，场景结束只回收一次色笔", () => {
  const ink = new MapInk(), g = new Group();
  ink.resize(1200, 600);
  for (let i = 0; i < 2; i++) ink.draw(g, "ring", [0, 0, 0, 12, 0, 2], "#eee", false, 2, ground);
  const [rim, ring, rim2, ring2] = g.children;
  assert.equal(rim.material, rim2.material);
  assert.equal(ring.material, ring2.material);
  assert.ok(ring.geometry.attributes.instanceDistanceEnd);
  assert.ok(ring.material.dashed);
  assert.deepEqual(ring.material.resolution.toArray(), [1200, 600]);
  ink.resize(720, 480);
  ink.zoom(4);
  assert.deepEqual(ring.material.resolution.toArray(), [720, 480]);
  assert.equal(ring.material.dashScale, .25);
  assert.equal(rim.material.dashScale, .25);
  let count = 0;
  for (const mat of [rim.material, ring.material]) {
    assert.ok(ink.owns(mat));
    mat.addEventListener("dispose", () => count++);
  }
  ink.dispose();
  ink.dispose();
  assert.equal(count, 2);
});
