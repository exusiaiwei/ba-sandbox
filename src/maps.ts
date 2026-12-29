// 地图清单与资源加载。格式说明见 scripts/build_maps.py。
import { assetUrl, hasAssetManifest, loadSiteBytes } from "./assets.ts";
import { packRevision } from "./map-pack-id.ts";
import type { VerifiedMapPack } from "./map-pack.ts";
import type { BuildingType } from "./buildings.ts";

export interface TreeType {
  name: string;
  height: number;
  radius: number;
  kind: "broadleaf" | "birch" | "conifer" | "bush";
  fall: boolean;
}

export interface MapEntry {
  slug: string;
  name: string;
  nameZh: string;
  size: [number, number];
  scene?: string;
  caps: number;
}

export interface Cap {
  label: string;
  c: [number, number];
  poly: [number, number][];
}

export interface Spawn {
  team: number;
  unit: string;
  p: [number, number];
}

export interface MapInfo {
  slug: string;
  name: string;
  nameZh: string;
  size: [number, number];
  height: { w: number; h: number; px: number; base: number; min: number; max: number; display: [number, number] };
  landcover: { w: number; h: number; px: number };
  tactical: boolean;
  caps: Cap[];
  spawns: Spawn[];
  buildings: { count: number; types: BuildingType[] } | null;
  trees: { count: number; types: TreeType[] } | null;
}

/** 路径由站点装配者提供，不从录像或方案文件解析。 */
export interface MapSource {
  readonly mapRevision: string;
  readonly mapRoot?: string;
  readonly pack?: VerifiedMapPack;
}

export interface MapData {
  info: MapInfo;
  readonly pack?: VerifiedMapPack;
  /** 视线高度（米），行优先，行 0 = 北 */
  height: Float32Array;
  /** 建筑高出地面的高度（米） */
  building: Float32Array;
  /** 地物分类：0 开阔 1 水 2 林 3 路 4 建筑 */
  landcover: Uint8Array;
  roadPatches: Uint32Array;
  /** 站点导航包先校验，再交给 Worker 解压。本机目录保留原有按需读取路径。 */
  navigation?: Blob;
  navigationUrl?: string;
  tactical: ImageBitmap | null;
}

export const COVER_NAMES = ["开阔地", "水面", "林地", "道路", "建筑", "湿地/浅水", "硬化地面"];

function mapUrl(path: string, source?: MapSource): string {
  if (source?.mapRoot === undefined) return assetUrl(`maps/${path}`);
  const root = new URL(source.mapRoot, document.baseURI);
  if (root.origin !== new URL(document.baseURI).origin || root.username || root.password) {
    throw new Error("地图目录必须位于本站");
  }
  if (!root.pathname.endsWith("/")) root.pathname += "/";
  const url = new URL(path, root);
  url.search = root.search;
  url.searchParams.set("mapRev", source.mapRevision);
  return url.href;
}

function mapPath(slug: string, file: string) {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) throw new Error("无效的地图标识");
  return `${slug}/${file}`;
}

export function mapAsset(slug: string, file: string, source?: MapSource): string {
  if (source?.pack || packRevision(slug)) throw new Error("地图包资源没有站点地址");
  return mapUrl(mapPath(slug, file), source);
}

function siteMaps(source?: MapSource) {
  // 无构建清单的无头读取器仍可使用自备数据。浏览器中缺失指纹必须拒绝。
  return source?.mapRoot === undefined && (hasAssetManifest || import.meta.env?.SSR === false);
}

function packFile(path: string, source?: MapSource) {
  const [slug, file] = path.split("/");
  if (!source?.pack || source.mapRoot !== undefined || slug !== source.pack.slug || source.mapRevision !== packRevision(slug))
    throw new Error("地图包与场景不匹配");
  const bytes = source.pack.files.get(file);
  if (!bytes || path !== slug + "/" + file) throw new Error("地图包缺少资源");
  // 数组可能是同一文件的不同视图，交给 Worker 的缓冲区不能包含其他资源。
  return bytes.slice().buffer;
}

async function mapFile(path: string, signal?: AbortSignal, source?: MapSource) {
  signal?.throwIfAborted();
  const packed = source?.pack || packRevision(path.split("/")[0]);
  if (packed || siteMaps(source)) {
    const data = packed ? packFile(path, source) : await loadSiteBytes(`maps/${path}`, signal);
    // 直接返回已校验的缓冲区，避免给大型实例表再构造一份 Response。
    return {
      arrayBuffer: async () => data,
      blob: async () => new Blob([data], { type: path.endsWith(".png") ? "image/png" : "application/octet-stream" }),
      json: async () => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)),
    };
  }
  const response = await fetch(mapUrl(path, source), { signal });
  if (!response.ok) throw new Error(`${path} 加载失败（HTTP ${response.status}）`);
  return response;
}

export async function loadMapBuffer(slug: string, file: string, signal?: AbortSignal, source?: MapSource) {
  return (await mapFile(mapPath(slug, file), signal, source)).arrayBuffer();
}

export async function loadIndex(signal?: AbortSignal, source?: MapSource): Promise<MapEntry[]> {
  return (await mapFile("index.json", signal, source)).json();
}

function pixels(img: ImageBitmap): Uint8ClampedArray {
  const c = new OffscreenCanvas(img.width, img.height);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, img.width, img.height).data;
}

/** 成功后 tactical 位图归地图持有者，切出且不再复用地图时由持有者 close。 */
export async function loadMap(slug: string, cancel?: AbortSignal, source?: MapSource): Promise<MapData> {
  cancel?.throwIfAborted();
  const response = await mapFile(mapPath(slug, "map.json"), cancel, source);
  const info: MapInfo = await response.json();
  cancel?.throwIfAborted();
  if (info.slug !== slug) throw new Error("底图与请求的地图名称不符");

  const pending = new AbortController();
  const signal = cancel ? AbortSignal.any([cancel, pending.signal]) : pending.signal;
  const opened = new Set<ImageBitmap>();
  const read = async (file: string) => {
    const blob = await (await mapFile(mapPath(slug, file), signal, source)).blob();
    // 高程编码在像素里，必须关掉颜色管理和预乘
    const img = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    // createImageBitmap 不能中止，其他请求失败后它仍可能晚到。
    if (signal.aborted) {
      img.close();
      signal.throwIfAborted();
    }
    opened.add(img);
    return img;
  };
  try {
    const [hImg, lcImg, tac, roadPatches, navigation] = await Promise.all([
      read("height.png"),
      read("landcover.png"),
      info.tactical ? read("tactical.png") : null,
      loadMapBuffer(slug, "roads.bin", signal, source).then(bytes => new Uint32Array(bytes)).catch(err => {
        signal.throwIfAborted();
        if (source?.pack || siteMaps(source)) throw err;
        console.warn(err);
        return new Uint32Array();
      }),
      source?.pack || siteMaps(source) ? mapFile(mapPath(slug, "navigation.bin"), signal, source).then(r => r.blob()) : undefined,
    ]);
    signal.throwIfAborted();
    const grids = decodeMapGrids(info, pixels(hImg), pixels(lcImg));
    if (tac) opened.delete(tac);
    return { info, ...grids, roadPatches, navigation, tactical: tac,
      ...(source?.pack ? { pack: source.pack } : { navigationUrl: mapAsset(slug, "navigation.bin", source) }) };
  } finally {
    pending.abort();
    for (const img of opened) img.close();
  }
}

/** 网页和无头读取器共用 RGBA 栅格解码，避免高度或地物分类差一格。 */
export function decodeMapGrids(info: MapInfo, hp: Uint8ClampedArray | Uint8Array, lp: Uint8ClampedArray | Uint8Array) {
  if (hp.length !== info.height.w * info.height.h * 4 || lp.length !== info.landcover.w * info.landcover.h * 4) {
    throw new Error("地图栅格尺寸与清单不一致");
  }
  const n = info.height.w * info.height.h;
  const height = new Float32Array(n);
  const building = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    height[i] = info.height.base + (hp[i * 4] * 256 + hp[i * 4 + 1]) / 100;
    building[i] = hp[i * 4 + 2] / 4;
  }
  const landcover = new Uint8Array(info.landcover.w * info.landcover.h);
  for (let i = 0; i < landcover.length; i++) landcover[i] = lp[i * 4];
  return { height, building, landcover };
}
