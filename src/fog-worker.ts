import { HeightField } from "./heightfield";
import { groundScan, type FogGrid, type FogScan } from "./fog-scan";

let terrain: HeightField;
self.onmessage = ({ data }: MessageEvent<FogGrid | FogScan>) => {
  if ("height" in data) {
    terrain = new HeightField({ ...data, roadPatches: new Uint32Array(0), tactical: null });
    return;
  }
  if (data.rubble) terrain.setRubble(data.rubble.footprints, data.rubble.sig);
  terrain.setSmokes(data.smoke);
  const fields = data.observers.map(u => groundScan(terrain, u, undefined, data.mechanics));
  self.postMessage(fields, { transfer: fields.map(f => f.vis.buffer) });
};
