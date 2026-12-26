import type { HeightField, RubbleFootprint, SmokePuff, ViewshedResult, VisionRules } from "./heightfield";
import type { MapData } from "./maps";

export type GroundObserver = {
  x: number;
  y: number;
  eye: number;
  optics: number;
  inBuilding: boolean;
  footprints?: readonly RubbleFootprint[];
};

export const FOG_RAYS = 96;
export type FogGrid = Pick<MapData, "info" | "height" | "building" | "landcover"> & { rules: VisionRules };
export type FogScan = {
  observers: GroundObserver[];
  smoke: SmokePuff[];
  rubble?: { sig: string; footprints: RubbleFootprint[] };
};

export function groundScan(hf: HeightField, u: GroundObserver, extraSmokes?: readonly SmokePuff[]): ViewshedResult {
  return hf.viewshed([u.x, u.y], u.eye, u.optics, {
    extraSmokes,
    rays: FOG_RAYS,
    targetH: 2,
    inBuilding: u.inBuilding,
    ignoreFootprints: u.footprints,
    outerMul: 1,
    innerMul: 3,
    ringStep: 18,
    sampleStep: 6,
  });
}
