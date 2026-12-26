// 地图清单与资源加载。格式说明见 scripts/build_maps.py。
import { assetUrl } from "./assets.ts";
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
}

export interface MapData {
  info: MapInfo;
  /** 视线高度（米），行优先，行 0 = 北 */
  height: Float32Array;
  /** 建筑高出地面的高度（米） */
  building: Float32Array;
  /** 地物分类：0 开阔 1 水 2 林 3 路 4 建筑 */
  landcover: Uint8Array;
  roadPatches: Uint32Array;
  /** 寻路图与地表、建筑沿用同一套资源。 */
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

export function mapAsset(slug: string, file: string, source?: MapSource): string {
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) throw new Error("无效的地图标识");
  return mapUrl(`${slug}/${file}`, source);
}

export async function loadIndex(signal?: AbortSignal, source?: MapSource): Promise<MapEntry[]> {
  signal?.throwIfAborted();
  const r = await fetch(mapUrl("index.json", source), { signal });
  if (!r.ok) throw new Error(`地图清单加载失败：${r.status}`);
  return r.json();
}

async function bitmap(url: string, signal: AbortSignal): Promise<ImageBitmap> {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${url} 加载失败：${r.status}`);
  // 高程编码在像素里，必须关掉颜色管理和预乘
  return createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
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
  const url = (file: string) => mapAsset(slug, file, source);
  const response = await fetch(url("map.json"), { signal: cancel });
  if (!response.ok) throw new Error(`地图信息加载失败（HTTP ${response.status}）`);
  const info: MapInfo = await response.json();
  cancel?.throwIfAborted();
  if (info.slug !== slug) throw new Error("底图与请求的地图名称不符");

  const pending = new AbortController();
  const signal = cancel ? AbortSignal.any([cancel, pending.signal]) : pending.signal;
  const opened = new Set<ImageBitmap>();
  const read = async (file: string) => {
    const img = await bitmap(url(file), signal);
    // createImageBitmap 不能中止，其他请求失败后它仍可能晚到。
    if (signal.aborted) {
      img.close();
      signal.throwIfAborted();
    }
    opened.add(img);
    return img;
  };
  try {
    const [hImg, lcImg, tac, roadPatches] = await Promise.all([
      read("height.png"),
      read("landcover.png"),
      info.tactical ? read("tactical.png") : null,
      fetch(url("roads.bin"), { signal }).then(async r => {
        if (!r.ok) throw new Error("公路补充数据加载失败");
        return new Uint32Array(await r.arrayBuffer());
      }).catch(err => {
        signal.throwIfAborted();
        console.warn(err);
        return new Uint32Array();
      }),
    ]);
    signal.throwIfAborted();
    const grids = decodeMapGrids(info, pixels(hImg), pixels(lcImg));
    if (tac) opened.delete(tac);
    return { info, ...grids, roadPatches, navigationUrl: url("navigation.bin"), tactical: tac };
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
