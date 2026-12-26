import { test } from "node:test";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { bindPlanningProfile } from "../src/planning-profile.ts";
import { bindLocalUnits } from "../src/environment.ts";
import { DEFAULT_VISION_RULES } from "../src/vision-rules.ts";
import { createPlanningSession } from "../src/planning-session.ts";

const base = { rulesId: "ba-vision/1", rulesRevision: "site", rules: DEFAULT_VISION_RULES };
const units = JSON.parse(readFileSync(new URL("../public/units.json", import.meta.url))).units;
const infantry = { ...units.find(u => u.id === 57), nation: "third", specs: [] };
const data = { modName: "Example", modVersion: "1", gameVersion: "1.2", specs: [],
  units: [infantry, { ...infantry, id: 700, hidden: true, stealth: 0 }] };
const encode = data => new TextEncoder().encode(JSON.stringify(data)).buffer;
const bytes = encode(data);
const profile = { name: data.modName, version: data.modVersion, gameVersion: data.gameVersion,
  rulesId: base.rulesId, sha256: createHash("sha256").update(new Uint8Array(bytes)).digest("hex"),
  nations: ["third"], rules: { forestCover: 3 } };

test("扩展的阵营与静态参数按清单隔离，改参数会改变身份，只开放规划", async () => {
  const a = await bindPlanningProfile(base, profile, bytes);
  const b = await bindPlanningProfile(base, { ...profile, rules: { forestCover: 4 } }, bytes);
  assert.notEqual(a.environment.id, b.environment.id);
  assert.equal(a.environment.rules.forestCover, 3);
  assert.equal(base.rules.forestCover, 2);
  assert.deepEqual(a.capabilities, { planning: true, replay: false, combat: false });
  assert.equal(a.excluded, 1);
  assert.equal(a.environment.catalog.unitDef(700), undefined);
  const shape = { w: 600, h: 8, px: 1 }, n = shape.w * shape.h;
  const map = { info: { slug: "test", size: [600, 8], height: shape, landcover: shape },
    height: new Float32Array(n), building: new Float32Array(n), landcover: new Uint8Array(n) };
  map.landcover[6 * 600 + 110] = 2;
  const query = { type: "visibility", from: "a", to: "b" };
  const make = ({ environment }) => createPlanningSession({ id: "test", map, environment, mapRevision: "test1",
    marks: ["a","b"].map((id,i) => ({ type: "unit", id, unitId: 57, at: i, pts: [[10 + 100*i,6]], color: "own", map: "test" })) });
  const one = make(a), before = one.query(query);
  assert.equal(one.query({ type: "unit", id: "a" }).nation, "third");
  assert.ok(before.range > make(b).query(query).range);
  assert.deepEqual(before, one.query(query));
});

test("普通本机表入口拒绝独立机制，实验拒绝相邻版本、替换内容、未知规则与阵营", async () => {
  await assert.rejects(bindLocalUnits(base, bytes), /独立扩展/);
  const bind = overrides => bindPlanningProfile(base, { ...profile, ...overrides }, bytes);
  await assert.rejects(bind({ version: "2" }), /版本/);
  await assert.rejects(bind({ rulesId: "unknown" }), /规则/);
  await assert.rejects(bind({ rules: { unknown: 1 } }), /参数/);
  await assert.rejects(bind({ nations: ["us","ru"] }), /单位表/);
  await assert.rejects(bindPlanningProfile(base, profile, encode({ ...data, url: "untrusted" })), /内容/);
});

test("实验清单缺字段时不可默认为原版，异步校验只读取调用瞬间的版本、阵营和规则", async () => {
  for (const invalid of [{ rules: null }, { rules: [] }, { rules: undefined }, { nations: "third,us" }, { nations: [] }]) {
    await assert.rejects(bindPlanningProfile(base, { ...profile, ...invalid }, bytes), /清单/);
  }
  const expected = await bindPlanningProfile(base, profile, bytes);
  const copy = structuredClone(profile), original = structuredClone(base);
  const pending = bindPlanningProfile(original, copy, bytes);
  copy.version = "0.9";
  copy.nations.length = 0;
  copy.rules.forestCover = 10;
  original.rulesRevision = "stale";
  const result = await pending;
  assert.equal(result.environment.id, expected.environment.id);
  assert.equal(result.rulesRevision, base.rulesRevision);
  assert.equal(result.environment.rules.forestCover, 3);
});

test("静态参数清单不能声明新雷达算法或额外事件协议", async () => {
  for (const added of [{ radarAlgorithm: "custom" }, { eventStream: "extra/1" }]) {
    await assert.rejects(bindPlanningProfile(base, { ...profile, ...added }, bytes), /独立适配/);
  }
  assert.equal((await bindPlanningProfile(base, profile, bytes)).environment.rules.forestCover, 3);
});
