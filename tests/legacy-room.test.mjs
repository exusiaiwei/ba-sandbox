import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import { exportLegacyRoom } from "../scripts/export-legacy-room.mjs";
import { parsePlan } from "../src/plan-document.ts";

test("旧房间提取仅包含标绘，来源未知，不覆盖已有文件或回写备份", t => {
  const dir = mkdtempSync(join(tmpdir(), "legacy-room-"));
  const doc = new Y.Doc();
  t.after(() => { doc.destroy(); rmSync(dir, { recursive: true, force: true }); });
  const input = join(dir, "a".repeat(32) + ".ydoc"), output = join(dir, "plan.json");
  const unit = { type: "unit", id: "blue", map: "black-coast", at: 1, color: "own",
    pts: [[4020, 3400]], unitId: 57, mods: { 814: 3346 } };
  doc.getMap("replay").set("fileName", "private-clip");
  writeFileSync(input, Y.encodeStateAsUpdate(doc));
  assert.throws(() => exportLegacyRoom(input, output), /没有可导出/);
  doc.getMap("marks").set(unit.id, unit);
  writeFileSync(input, Y.encodeStateAsUpdate(doc));
  const before = readFileSync(input);
  assert.throws(() => exportLegacyRoom(join(dir, "v2-abc.ydoc"), output), /旧房间备份/);
  assert.equal(exportLegacyRoom(input, output), 1);
  const text = readFileSync(output, "utf8");
  assert.doesNotMatch(text, /private-clip/);
  const plan = parsePlan(text);
  assert.equal(plan.envId, null);
  assert.deepEqual(plan.marks, [unit]);
  assert.throws(() => exportLegacyRoom(input, output), { code: "EEXIST" });
  assert.equal(readFileSync(output, "utf8"), text);
  assert.deepEqual(readFileSync(input), before);
});
