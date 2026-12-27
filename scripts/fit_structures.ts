import type { BuildingData } from "../src/buildings.ts";
import type { HeightField } from "../src/heightfield.ts";

// 烘焙遮挡图也包含场景专属的厂房、塔等。只补充连续、规则的高大轮廓。
export function fitStructures(data: BuildingData, hf: HeightField) {
  const { building, info: { height: { w, h, px } } } = hf.data;
  const { src, types } = data;
  const mask = new Uint8Array(building.length);
  for (let i = 0; i < mask.length; i++) if (building[i] >= 4) mask[i] = 1;

  // 排除已有体块和边缘采样误差。按朝向处理狭长建筑，避免抹掉隔壁地物。
  for (let i = 0; i < src.length; i += 8) {
    const c = Math.cos(src[i + 3]), s = Math.sin(src[i + 3]);
    const sx = src[i + 4], sz = src[i + 6];
    for (const [cx, , cz, hx, , hz] of types[src[i + 7]].boxes) {
      const x = (src[i] + c * sx * cx + s * sz * cz) / px - .5;
      const z = (src[i + 1] - s * sx * cx + c * sz * cz) / px - .5;
      const a = Math.abs(hx * sx) / px + 2, b = Math.abs(hz * sz) / px + 2;
      const dx = Math.abs(c) * a + Math.abs(s) * b, dz = Math.abs(s) * a + Math.abs(c) * b;
      for (let v = Math.max(0, Math.ceil(z - dz)); v <= Math.min(h - 1, z + dz); v++) {
        for (let u = Math.max(0, Math.ceil(x - dx)); u <= Math.min(w - 1, x + dx); u++) {
          if (Math.abs(c * (u - x) - s * (v - z)) <= a && Math.abs(s * (u - x) + c * (v - z)) <= b)
            mask[v * w + u] = 0;
        }
      }
    }
  }

  const extra: number[] = [];
  const cells: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    cells.length = 0;
    cells.push(i);
    mask[i] = 0;
    for (let j = 0; j < cells.length; j++) {
      const p = cells[j];
      visit(p - w, p); visit(p + w, p);
      if (p % w) visit(p - 1, p);
      if (p % w !== w - 1) visit(p + 1, p);
    }
    // 忽略噪点、零碎围栏和过大的不规则连片区域。
    if (cells.length < 36 || cells.length > 12000) continue;
    const fit = fitBlock(cells, w);
    if (!fit) continue;
    const { x, z, width, depth, yaw, round } = fit;
    const levels = cells.map(p => building[p]).sort((a, b) => a - b);
    const top = levels[Math.floor(levels.length * .8)];
    const wx = x * px, wz = z * px;
    extra.push(wx, wz, hf.ground(wx, wz) - 1, yaw, width * px, top + 1.5, depth * px, Number(round));
  }
  return extra.map(value => +value.toFixed(4));

  function visit(next: number, prev: number) {
    if (mask[next] && Math.abs(building[next] - building[prev]) <= 8) {
      mask[next] = 0;
      cells.push(next);
    }
  }
}

// 最小面积包围盒。只有贴合度足够高才补画，避免填平院子或沿道路架起整堵墙。
function fitBlock(cells: number[], w: number) {
  let area = Infinity, yaw = 0, width = 0, depth = 0, x = 0, z = 0;
  for (let degree = 0; degree < 90; degree++) {
    const angle = degree * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (const p of cells) {
      const a = p % w, b = Math.floor(p / w);
      const u = c * a - s * b, v = s * a + c * b;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u);
      v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const size = (u1 - u0 + 1) * (v1 - v0 + 1);
    if (size >= area) continue;
    area = size;
    yaw = angle;
    width = u1 - u0 + 1;
    depth = v1 - v0 + 1;
    x = (c * (u0 + u1) + s * (v0 + v1)) / 2 + .5;
    z = (c * (v0 + v1) - s * (u0 + u1)) / 2 + .5;
  }
  const fill = cells.length / area;
  if (Math.min(width, depth) < 3 || fill < .73) return;
  const round = fill < .85 && Math.abs(width - depth) < .1 * width &&
    cells.every(p => Math.hypot(p % w + .5 - x, Math.floor(p / w) + .5 - z) <= .55 * Math.max(width, depth));
  if (!round && fill < .84) return;
  return { x, z, width, depth, yaw, round };
}
