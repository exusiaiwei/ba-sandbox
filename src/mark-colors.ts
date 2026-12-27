import type { MarkColor } from "./scene-contract.ts";
import { getFieldPalette } from "./appearance.ts";

export const COLORS: Record<MarkColor, { hex: string; name: string }> = {
  own: { get hex() { return getFieldPalette().marks.own; }, name: "我方" },
  enemy: { get hex() { return getFieldPalette().marks.enemy; }, name: "敌方" },
  warn: { get hex() { return getFieldPalette().marks.warn; }, name: "警示" },
  route: { get hex() { return getFieldPalette().marks.route; }, name: "路线" },
  neutral: { get hex() { return getFieldPalette().marks.neutral; }, name: "中性" },
};

/** 启动和本机试色共用，避免顶栏、占点和笔色各自保留旧色。 */
export function syncFieldColors() {
  const field = getFieldPalette();
  const css = document.documentElement.style;
  css.setProperty("--planning-blue", field.labels.player);
  css.setProperty("--planning-red", field.labels.enemies[0]);
  if (field.classic) css.removeProperty("--neutral-cap");
  else css.setProperty("--neutral-cap", field.brass);
  for (const button of document.querySelectorAll<HTMLButtonElement>("#colorBtns [data-c]")) {
    button.querySelector("i")!.style.background = COLORS[button.dataset.c as MarkColor].hex;
  }
}
