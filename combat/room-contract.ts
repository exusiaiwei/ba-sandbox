// 只在席位与模拟之间传递简单数据。视野、归属和有效命令由托管端裁决。
export type Side = "A" | "B";
export type Point = [number, number];
// 只给己方回显当前指令。移动展示所选落点，指定攻击仅在目标仍可见时带短编号。
export type OrderFrame = {
  kind: "move" | "attackMove" | "attack"; point?: Point; target?: string; queued?: number;
};
export type UnitFrame = {
  id: string; team: Side; unitId: number; mods?: Record<number, number>;
  pos: Point; heading: number; hp: number; maxHp: number; altitude?: number; roof?: number;
  order?: OrderFrame; stressPct?: number; crit?: number;
};
export type ActionFrame = { kind: "fire" | "hit" | "kill"; point: Point; from?: Point; team: Side };
export type Frame = { tick: number; time: number; paused: boolean; units: UnitFrame[]; events: ActionFrame[] };
export type Order = {
  kind: "stop" | "move" | "attackMove" | "attack"; ids: string[];
  point?: Point; target?: string; append?: boolean;
};
