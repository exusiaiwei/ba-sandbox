// 只在席位与模拟之间传递简单数据。视野、归属和有效命令由托管端裁决。
export type Side = "A" | "B";
export type Point = [number, number];
// 只给己方回显当前指令。移动展示所选落点，指定攻击仅在目标仍可见时带短编号。
export type OrderFrame = {
  kind: "move" | "attackMove" | "attack"; point?: Point; target?: string; queued?: number;
};
export type UnitFrame = {
  id: string; team: Side; unitId: number; mods?: Mods;
  pos: Point; heading: number; hp: number; maxHp: number; altitude?: number; roof?: number;
  order?: OrderFrame; stressPct?: number; crit?: number; cargo?: number; freight?: number;
};
export type ActionFrame = { kind: "fire" | "hit" | "kill"; point: Point; from?: Point; team: Side };
// 订单只携带单位与改装选项编号，价格、容量、入口与路线由托管方确定。
export type Mods = Record<number, number>;
export type CardSpec = { unitId: number; mods?: Mods };
export type PurchaseSpec = CardSpec & { passengers?: CardSpec[]; freight?: number };
export type SupplyRequest =
  | { kind: "reinforce"; point: Point; purchases: PurchaseSpec[] }
  | { kind: "refit"; ids: [string]; mods: Mods };
export type Receipt = { request: string; ok: boolean; reason?: string };
export type Frame = {
  tick: number; time: number; paused: boolean; units: UnitFrame[]; events: ActionFrame[];
  started?: boolean; incoming?: number; receipts?: Receipt[];
};
export type Order = (SupplyRequest & { request: string }) | {
  kind: "unload"; ids: string[]; point?: Point;
} | {
  kind: "stop" | "move" | "attackMove" | "attack"; ids: string[];
  point?: Point; target?: string; append?: boolean;
};
