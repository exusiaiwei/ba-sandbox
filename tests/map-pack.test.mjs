import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { MAX_MAP_PACK_BYTES, verifyMapPack } from "../server/map-pack.mjs";

const fixture = name => readFileSync(new URL("./fixtures/" + name + ".synthetic.bamap", import.meta.url));
const flat = fixture("flat");

test("验证单图包，按完整字节计算身份，地图和导航标识一致", async () => {
  const view = Buffer.concat([Buffer.alloc(7), flat, Buffer.alloc(17)]).subarray(7, 7 + flat.length);
  const pending = verifyMapPack(view);
  view.fill(0);
  const { entry, slug, id, files, credits, decor } = await pending;
  assert.equal(id, createHash("sha256").update(flat).digest("hex"));
  assert.match(slug, /^pack-[a-f0-9]{24}$/);
  assert.deepEqual(entry, { name: "Flat test", nameZh: "平地测试", slug, size: [300, 300], caps: 0 });
  assert.deepEqual(credits, []);
  assert.equal(decor, undefined);
  assert.deepEqual([...files.keys()], [
    "map.json", "height.png", "landcover.png", "tactical.png",
    "navigation.bin", "roads.bin", "buildings.bin", "trees.bin",
  ]);
  assert.equal(JSON.parse(new TextDecoder().decode(files.get("map.json"))).slug, slug);
  const nav = gunzipSync(files.get("navigation.bin"));
  assert.equal(nav.toString("ascii", 0, 4), "BNG2");
  assert.equal(nav.toString("ascii", 12, 44), slug.padEnd(32, "\0"));
});

test("附加静态几何会改变地图身份，装饰返回已解析的数值", async () => {
  const original = await verifyMapPack(flat);
  const next = await verifyMapPack(fixture("triangle"));
  assert.notEqual(next.slug, original.slug);
  assert.notEqual(next.id, original.id);
  assert.equal(next.decor.version, 1);
  assert.deepEqual(next.decor.views[0], ["中心", [150, 150], [0, 30, 50]]);
  assert.equal(next.decor.batches[0].instances[0].length, 17);
  assert.equal(next.decor.batches[0].instances[0][16], -1);
  assert.deepEqual(next.decor, JSON.parse(new TextDecoder().decode(next.files.get("decor.json"))));
});

test("拒绝未知版本、异常尺寸、拼接、截断和篡改后的数据", async () => {
  assert.equal(MAX_MAP_PACK_BYTES, 32 * 1024 * 1024);
  await assert.rejects(verifyMapPack(new Uint8Array(0)), /大小/);
  await assert.rejects(verifyMapPack(new Uint8Array(MAX_MAP_PACK_BYTES + 1)), /大小/);
  await assert.rejects(verifyMapPack(flat.subarray(0, -1)), /签名/);
  await assert.rejects(verifyMapPack(Buffer.concat([flat, flat])), /签名/);
  for (const offset of [0, 6, 8, 44, flat.length - 65, flat.length - 1]) {
    const bytes = Buffer.from(flat);
    bytes[offset] ^= 1;
    await assert.rejects(verifyMapPack(bytes), offset < 8 ? /版本/ : /签名/);
  }
});
