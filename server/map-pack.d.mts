import type { MapEntry } from "../src/maps.ts";

export const MAX_MAP_PACK_BYTES: number;
export interface MapDecorBatch {
  layer: 0 | 1 | 2;
  positions: number[];
  normals: number[];
  uv: number[];
  index: number[];
  material: number[];
  instances: number[][];
}
export interface MapDecor {
  version: 1;
  elevation: number;
  views: [string, [number, number], [number, number, number]][];
  textures: string[];
  batches: MapDecorBatch[];
}
export interface VerifiedMapPack {
  readonly id: string;
  readonly slug: string;
  readonly entry: MapEntry;
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly credits: string[];
  readonly decor?: MapDecor;
}

export function verifyMapPack(bytes: Uint8Array): Promise<VerifiedMapPack>;
