// 单位图标：自己部署的版本用游戏标牌（public/game/labels，本机游戏提取、不进 git），
// 公开版本没有这些文件，自动改用北约军标（milsymbol 生成）。
import { symbolSVG } from "./milsym";
import { COLORS, type MarkColor } from "./store";
import type { UnitDef } from "./units";

export type IconMode = "game" | "nato";

let labels: Set<string> | null = null;
export let iconMode: IconMode = "nato";
// 必须是绝对地址：它会写进 CSS 变量 --img，再由 style.css 的 mask: var(--img) 使用，
// CSS 变量里的相对 url() 按"使用它的样式表"解析。构建后样式表在 /assets/，相对的 ./game/labels/
// 会变成 /assets/game/labels/（404）；开发模式样式是注入进页面的，所以本地看不出来。
const base = new URL(`${import.meta.env.BASE_URL}game/labels/`, document.baseURI).href;

/** 标牌名统一规则，和 scripts/extract_labels.py 的 label_key 一致 */
export function labelKey(name: string | undefined): string {
  const n = (name ?? "").replace(/\\/g, "/").split("/").pop()!.toLowerCase();
  return n.endsWith("-label") ? n : `${n}-label`;
}

/** 检测有没有游戏标牌；有就默认用标牌 */
export async function initIcons(): Promise<boolean> {
  try {
    const r = await fetch(`${base}index.json`);
    if (r.ok) labels = new Set(await r.json());
  } catch {
    labels = null;
  }
  if (labels?.size) iconMode = "game";
  return !!labels?.size;
}

export function setIconMode(m: IconMode) {
  iconMode = m === "game" && labels?.size ? "game" : "nato";
}

/** 单位图标 HTML：游戏标牌（白色剪影按阵营/玩家色染色）或军标 SVG；没有对应标牌的单位退回军标 */
export function unitIcon(u: UnitDef, color: MarkColor, size = 22, customHex?: string): string {
  if (iconMode === "game" && labels) {
    const k = labelKey(u.label);
    if (labels.has(k)) {
      const w = Math.round(size * 2.4), h = Math.round(size * 1.25);
      const hex = customHex ?? COLORS[color]?.hex ?? "#fff";
      return `<span class="gl" style="--img:url('${base}${k}.png');--gc:${hex};width:${w}px;height:${h}px"></span>`;
    }
  }
  return symbolSVG(u, color, size, customHex);
}
