// BAMAP v1. A fixed sequence of length-prefixed assets, no archive paths.
// The Ed25519 signature covers the version, every length and all payloads.
const MIB = 1024 * 1024;
export const MAX_MAP_PACK_BYTES = 32 * MIB;
const PUBLIC_KEY = "nlUNgFPfzz6cyAHUICXWDodfCjEinXjVJvS/arCDebM=";
const MAGIC = [66, 65, 77, 65, 80, 0, 1, 0];
const SLOTS = [
  ["map.json", 256 * 1024], ["height.png", 20 * MIB], ["landcover.png", 5 * MIB],
  ["tactical.png", 14 * MIB], ["navigation.bin", 16 * MIB], ["roads.bin", 4 * MIB],
  ["buildings.bin", 4 * MIB], ["trees.bin", 4 * MIB], ["decor.json", 12 * MIB],
];
const HEADER = MAGIC.length + 4 * SLOTS.length, SIGNATURE = 64;
const decode = new TextDecoder("utf-8", { fatal: true });
const int = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const label = (v, n = 80) => typeof v === "string" && v.length <= n && !!v.trim() && !/[<>\u0000-\u001f]/.test(v);
function check(ok, error = "地图包数据不完整") {
  if (!ok) throw Error(error);
}
function parse(bytes) {
  try { return JSON.parse(decode.decode(bytes)); }
  catch { throw Error("地图包的 JSON 数据无效"); }
}

function fields(obj, names) {
  check(obj && typeof obj === "object" && !Array.isArray(obj) && Object.keys(obj).every(k => names.includes(k)));
}

function png(bytes, w, h, color) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  check(bytes.length >= 45 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 &&
    view.getUint32(16) === w && view.getUint32(20) === h && bytes[24] === 8 &&
    bytes[25] === color && view.getUint32(bytes.length - 8) === 0x49454e44, "地图图片格式或尺寸无效");
}

function metadata(files) {
  const info = parse(files.get("map.json"));
  fields(info, ["slug", "name", "nameZh", "size", "height", "landcover", "tactical", "caps",
    "spawns", "buildings", "trees", "credits"]);
  check(typeof info.slug === "string" && /^pack-[a-f0-9]{24}$/.test(info.slug), "地图标识无效");
  const {slug, name, nameZh, size, caps, spawns, height, landcover, buildings, trees} = info;
  check(label(name) && label(nameZh) && vec(size, 2) && size.every(n => int(n, 24000) && n > 0));
  check(Array.isArray(caps) && caps.length <= 64 && Array.isArray(spawns) && spawns.length <= 128);
  for (const c of caps) check(label(c?.label) && vec(c.c, 2) && Array.isArray(c.poly) &&
    c.poly.length >= 3 && c.poly.length <= 256 && c.poly.every(p => vec(p, 2)));
  for (const s of spawns) check(int(s?.team, 2) && label(s.unit) && vec(s.p, 2));
  check(info.credits === undefined || (Array.isArray(info.credits) && info.credits.length <= 24 &&
    info.credits.every(c => label(c, 512))));
  fields(height, ["w", "h", "px", "base", "min", "max", "display", "reliefScale"]);
  fields(landcover, ["w", "h", "px"]);
  fields(buildings, ["count", "types"]);
  fields(trees, ["count", "types"]);
  check(height && landcover && vec(height.display, 2) && [height.base, height.min, height.max].every(Number.isFinite));
  const {w,h,px} = height;
  check(int(w, 2048) && int(h, 2048) && int(px, 64) && w * px === size[0] && h * px === size[1] &&
    w === landcover.w && h === landcover.h && px === landcover.px && info.tactical === true);
  png(files.get("height.png"), w, h, 6);
  png(files.get("landcover.png"), w, h, 0);
  png(files.get("tactical.png"), w, h, 2);
  check(int(buildings?.count, 65536) && buildings.count * 32 === files.get("buildings.bin").length &&
    Array.isArray(buildings.types) && buildings.types.length <= 256);
  for (const type of buildings.types) check(label(type?.name) && label(type.cls) && Array.isArray(type.boxes) &&
    type.boxes.length > 0 && type.boxes.length <= 64 && type.boxes.every(b => vec(b, 6)));
  check(int(trees?.count, 300000) && trees.count * 8 === files.get("trees.bin").length &&
    Array.isArray(trees.types) && trees.types.length <= 256);
  for (const type of trees.types) check(label(type?.name) && ["conifer", "birch", "broadleaf", "bush"].includes(type.kind) &&
    Number.isFinite(type.height) && Number.isFinite(type.radius));
  const records = new Float32Array(files.get("buildings.bin").buffer);
  check(records.every(Number.isFinite));
  for (let i = 7; i < records.length; i += 8) check(int(records[i], buildings.types.length - 1));
  const forest = files.get("trees.bin");
  for (let i = 6; i < forest.length; i += 8) check(forest[i] < trees.types.length);
  const roads = files.get("roads.bin");
  check(roads.length % 4 === 0 && new Uint32Array(roads.buffer).every(n => n < w * h));
  return { entry: { slug, name, nameZh, size, caps: caps.length },
    credits: info.credits ?? [], buildingCount: buildings.count };
}

// Bound gzip expansion before allocating graph buffers. Both BNG2 graphs
// must belong to this exact map and fit in the declared payload.
async function navigation(bytes, entry) {
  const error = "导航数据与地图不匹配";
  check(bytes.length >= 18, error);
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(bytes.length - 4, true);
  check(size >= 68 && size <= 64 * MIB, error);
  const output = new Uint8Array(size);
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  let at = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      check(value.length <= size - at, error);
      output.set(value, at);
      at += value.length;
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw Error(error);
  }
  const view = new DataView(output.buffer);
  const u32 = pos => view.getUint32(pos, true);
  check(at === size && u32(0) === 0x32474e42 && u32(4) === entry.size[0] && u32(8) === entry.size[1] &&
    decode.decode(output.subarray(12,44)) === entry.slug.padEnd(32, "\0"), error);
  at = 44;
  for (let i = 0; i < 2; i++) {
    check(at + 12 <= size, error);
    const nodes = u32(at), edges = u32(at + 4), step = u32(at + 8);
    check(nodes > 0 && nodes <= 500000 && edges <= 3500000 && step > 0 && step <= 512, error);
    const start = at + 12, links = start + 16 * nodes;
    at = links + 12 * edges;
    check(at <= size, error);
    let next = 0;
    for (let n = 0; n < nodes; n++) {
      const row = start + 4 * n;
      check(Number.isFinite(view.getFloat32(row, true) + view.getFloat32(row + 4 * nodes, true) +
        view.getFloat32(row + 8 * nodes, true)), error);
      const stop = next + u32(row + 12 * nodes);
      check(stop <= edges, error);
      for (; next < stop; next++) {
        const pos = links + 4 * next;
        const to = n + view.getInt32(pos, true), length = view.getFloat32(pos + 8 * edges, true);
        check(to >= 0 && to < nodes && length >= 0 && Number.isFinite(length), error);
      }
    }
    check(next === edges, error);
  }
  check(at === size, error);
}

// Static geometry only. All material references are indices into embedded PNG data.
function decoration(bytes, buildingCount) {
  const decor = parse(bytes);
  fields(decor, ["version", "elevation", "views", "textures", "batches"]);
  const { version, elevation, views, textures, batches } = decor;
  check(version === 1 && Number.isFinite(elevation) && elevation > 0 && elevation <= 20 &&
    Array.isArray(views) && views.length <= 20 && Array.isArray(textures) && textures.length <= 24 &&
    Array.isArray(batches) && batches.length <= 256, "地图装饰清单无效");
  for (const v of views) check(Array.isArray(v) && v.length === 3 && label(v[0]) &&
    vec(v[1], 2) && vec(v[2], 3) && v[2].some(n => n !== 0));
  let pixels = 0;
  for (const image of textures) {
    check(typeof image === "string" && image.startsWith("iVBORw0KGgo") &&
      image.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(image));
    const data = Uint8Array.from(atob(image), ch => ch.charCodeAt(0));
    const dv = new DataView(data.buffer);
    check(data.length >= 45);
    const w = dv.getUint32(16), h = dv.getUint32(20);
    pixels += w * h;
    check(w > 0 && h > 0 && w <= 2048 && h <= 2048 && pixels <= 12000000);
    check(data[25] === 2 || data[25] === 6);
    png(data, w, h, data[25]);
  }
  let vertices = 0, indices = 0, objects = 0, triangles = 0;
  for (const batch of batches) {
    fields(batch, ["layer", "positions", "normals", "uv", "index", "material", "instances"]);
    const { layer, positions, normals, uv, index, material, instances } = batch;
    check(int(layer, 2) && Array.isArray(positions) && Array.isArray(index) && Array.isArray(instances));
    const n = positions.length / 3, corners = index.length || n;
    vertices += n;
    indices += index.length;
    objects += instances.length;
    triangles += instances.length * corners / 3;
    check(vertices <= 200000 && indices <= 600000 && objects <= 70000 && triangles <= 4000000,
      "地图装饰数据过多");
    check(n >= 3 && Number.isInteger(n) && corners % 3 === 0 && positions.every(Number.isFinite) &&
      vec(normals, positions.length) && (vec(uv, 0) || vec(uv, n * 2)) && index.every(i => int(i, n - 1)));
    check(vec(material, 11) && int(material[3] + 1, textures.length) &&
      [0,1,2,4,5,8].every(i => material[i] >= 0 && material[i] <= 1) &&
      [6,7,9,10].every(i => int(material[i], 1)));
    for (const instance of instances) check(vec(instance, 17) && int(instance[16] + 1, buildingCount) &&
      instance.every(n => Math.abs(n) <= 100000));
  }
  return decor;
}

export async function verifyMapPack(bytes) {
  check(bytes instanceof Uint8Array && bytes.length > HEADER + SIGNATURE &&
    bytes.length <= MAX_MAP_PACK_BYTES, "地图包大小无效");
  // Snapshot before the first await. Callers may pass a slice of a reusable buffer.
  const data = new Uint8Array(bytes);
  check(MAGIC.every((v, i) => data[i] === v), "无法识别的地图包版本");
  const subtle = globalThis.crypto?.subtle;
  check(subtle, "请使用 HTTPS 或本机地址打开地图包");
  const raw = Uint8Array.from(atob(PUBLIC_KEY), ch => ch.charCodeAt(0));
  const key = await subtle.importKey("raw", raw, "Ed25519", false, ["verify"]);
  const end = data.length - SIGNATURE;
  check(await subtle.verify("Ed25519", key, data.subarray(end), data.subarray(0, end)), "地图包签名无效");
  const header = new DataView(data.buffer);
  let at = HEADER;
  const files = new Map();
  for (const [i, [name, max]] of SLOTS.entries()) {
    const n = header.getUint32(MAGIC.length + i * 4, true);
    check(n <= max && at + n <= end, "地图包资源长度无效");
    if (n || name !== "decor.json") files.set(name, data.slice(at, at + n));
    at += n;
  }
  check(at === end);
  const {entry, credits, buildingCount} = metadata(files);
  await navigation(files.get("navigation.bin"), entry);
  const decor = files.has("decor.json") ? decoration(files.get("decor.json"), buildingCount) : undefined;
  const digest = new Uint8Array(await subtle.digest("SHA-256", data));
  const id = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  return { id, slug: entry.slug, entry, files, credits, decor };
}
