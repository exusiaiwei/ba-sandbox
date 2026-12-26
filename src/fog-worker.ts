import { HeightField } from "./heightfield.ts";
import { groundScan, type FogGrid, type FogScan } from "./fog-scan.ts";

let terrain: HeightField;
self.onmessage = ({ data }: MessageEvent<FogGrid | FogScan>) => {
  if ("height" in data) {
    const { rules, ...map } = data;
    terrain = new HeightField({ ...map, roadPatches: new Uint32Array(0), tactical: null }, rules);
    return;
  }
  if (data.rubble) terrain.setRubble(data.rubble.footprints, data.rubble.sig);
  terrain.setSmokes(data.smoke);
  const fields = data.observers.map(u => groundScan(terrain, u));
  self.postMessage(fields, { transfer: fields.map(f => f.vis.buffer) });
};
