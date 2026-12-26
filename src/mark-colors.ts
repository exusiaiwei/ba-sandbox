import type { MarkColor } from "./scene-contract.ts";

export const COLORS: Record<MarkColor, { hex: string; name: string }> = {
  own: { hex: "#3b8bf6", name: "我方" },
  enemy: { hex: "#ef4444", name: "敌方" },
  warn: { hex: "#f5c518", name: "警示" },
  route: { hex: "#22c55e", name: "路线" },
  neutral: { hex: "#f1f1f1", name: "中性" },
};
