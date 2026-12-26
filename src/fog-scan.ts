import type { HeightField, RubbleFootprint, SmokePuff, ViewshedResult } from "./heightfield";
import type { MapData } from "./maps";
import type { ReplayMechanicsProfile } from "./replay-mechanics";

export type GroundObserver = {
  x: number;
  y: number;
  eye: number;
  optics: number;
  inBuilding: boolean;
  footprints?: readonly RubbleFootprint[];
};

export const FOG_RAYS = 96;
export type FogGrid = Pick<MapData, "info" | "height" | "building" | "landcover">;
export type FogScan = {
  observers: GroundObserver[];
  smoke: SmokePuff[];
  rubble?: { sig: string; footprints: RubbleFootprint[] };
  mechanics?: ReplayMechanicsProfile;
};

export function groundScan(
  hf: HeightField,
  u: GroundObserver,
  extraSmokes?: readonly SmokePuff[],
  mechanics?: ReplayMechanicsProfile,
): ViewshedResult {
  return hf.viewshed([u.x, u.y], u.eye, u.optics, {
    extraSmokes,
    rays: FOG_RAYS,
    targetH: 2,
    inBuilding: u.inBuilding,
    ignoreFootprints: u.footprints,
    outerMul: 1,
    innerMul: mechanics ? 2 : 3,
    ringStep: 18,
    sampleStep: 6,
    mechanics,
    maxDistanceCap: mechanics?.groundOpticsCaps[u.optics],
  });
}
