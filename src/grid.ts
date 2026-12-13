// 与地形、沙盘边框共用地图坐标系，原点在西北角。
export const GRID_STEP = 500;
type Size = readonly [number, number];
export type GridCell = { code: string; col: number; row: number; center: [number, number] };

function cell(col: number, row: number, [w, h]: Size): GridCell {
  const x = col * GRID_STEP, y = row * GRID_STEP;
  return {
    code: String.fromCharCode(65 + col) + (row + 1), col, row,
    center: [(x + Math.min(x + GRID_STEP, w)) / 2, (y + Math.min(y + GRID_STEP, h)) / 2],
  };
}

export function gridAt([x, y]: Size, size: Size) {
  const [w, h] = size;
  if (!(x >= 0 && y >= 0 && x <= w && y <= h)) return null;
  // 地图最东、最南的边线归入最后一格。
  return cell(Math.min(Math.floor(x / GRID_STEP), Math.ceil(w / GRID_STEP) - 1),
    Math.min(Math.floor(y / GRID_STEP), Math.ceil(h / GRID_STEP) - 1), size);
}

export function parseGrid(text: string, size: Size) {
  const match = /^([a-z])\s*0?([1-9]\d?)$/i.exec(text.normalize("NFKC").trim());
  if (!match) return null;
  const col = match[1].toUpperCase().charCodeAt(0) - 65, row = Number(match[2]) - 1;
  return col * GRID_STEP < size[0] && row * GRID_STEP < size[1] ? cell(col, row, size) : null;
}

// 用普通聊天消息传递，旧客户端也能直接读。显式带图名，房间中不同地图不混用。
export function gridMessage(cell: GridCell, mapName: string) {
  return `📍 ${cell.code} · ${mapName}`;
}

export function readGridMessage(text: string) {
  const m = /^📍 ([A-Z][1-9]\d?) · (.+)$/u.exec(text);
  return m ? { code: m[1], mapName: m[2] } : null;
}
