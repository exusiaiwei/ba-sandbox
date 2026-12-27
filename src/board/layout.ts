import type { PieceGeometry } from "./renderer.ts";

export interface RoofSlot {
  index: number;
  x: number;
  y: number;
  /** 0 是可点选的棋子。叠放背面只画两张，其余仍随主队框选。 */
  stack: number;
}

/** 各队用相对于投影点的四向占位，同一排的锚点对齐，不要求剪影在标牌中心。
 * 返回值相对楼顶底托，y 轴向下。height 包括底托和最后一排，供同楼下一组避让。 */
export function layoutRoof(
  pieces: readonly PieceGeometry[], lead: number, folded: boolean, gap: number,
) {
  const count = pieces.length;
  const slots: RoofSlot[] = [];
  if (!count) return { slots, span: 0, height: 0 };
  const order = pieces.map((_, i) => i).filter(i => i !== lead);
  if (folded) {
    const { roofClearance, stackOffset, layout } = pieces[lead];
    order.unshift(lead);
    let height = 0;
    for (const [stack, index] of order.entries()) {
      const x = stack * stackOffset.x, y = stack * stackOffset.y - roofClearance;
      slots.push({ index, x, y, stack });
      if (stack <= 2) height = Math.max(height, pieces[index].layout.top - y);
    }
    return { slots, span: Math.max(82, layout.left + layout.right - 12), height };
  }

  // 每排最多三班，四班排成两行。首班在底排中间，选中与战损不重新排序。
  const cols = (n: number) => Math.ceil(n / Math.ceil(n / 3));
  order.splice(count >= 3 ? Math.floor(cols(count) / 2) : lead, 0, lead);
  let span = 0, height = 0;
  for (let i = 0; i < count;) {
    const row = order.slice(i, i + cols(count - i));
    const boxes = row.map(index => pieces[index].layout);
    const width = boxes.reduce((sum, b) => sum + b.left + b.right, gap * (row.length - 1));
    if (i === 0) span = Math.max(54, width - 12);
    const rise = i === 0
      ? Math.max(...row.map(index => pieces[index].roofClearance))
      : height + gap + Math.max(...boxes.map(b => b.bottom));
    let x = -width / 2;
    for (const index of row) {
      const b = pieces[index].layout;
      slots.push({ index, x: x + b.left, y: -rise, stack: 0 });
      x += b.left + b.right + gap;
    }
    height = rise + Math.max(...boxes.map(b => b.top));
    i += row.length;
  }
  return { slots, span, height };
}

/** 同一排相邻的同名班共用一处注记。值是首枚剪影到末枚的水平距离，单独显示时为 0。 */
export function roofNames(slots: readonly RoofSlot[], names: readonly string[]) {
  const spans = new Map<number, number>();
  let first: RoofSlot | undefined;
  for (const slot of slots) {
    if (slot.stack) continue;
    if (!first || slot.y !== first.y || names[slot.index] !== names[first.index]) first = slot;
    spans.set(first.index, slot.x - first.x);
  }
  return spans;
}
