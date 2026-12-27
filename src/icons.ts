// public/game 下的珐琅母版与经典标牌都可选。无挂载时使用内置北约军标。
import { getAppearance, getFieldPalette } from "./appearance.ts";
import { ORIGINAL_MARKS } from "./board/field-palette.ts";
import { mapTabletopColor } from "./board/enamel.ts";
import { EnamelIcons, readEnamelIndex, type IconPalette } from "./board/enamel-icons.ts";
import { renderAsset } from "./render-assets";
import { outlineMask, softenMask } from "./label-mask";
import { darkLabel } from "./replay-colors";
import { symbolSVG } from "./milsym";
import { COLORS } from "./mark-colors.ts";
import type { MarkColor } from "./scene-contract.ts";
import type { UnitDef } from "./units";

export type IconMode = "game" | "enamel" | "nato";
export type { IconPalette };

let enamel: EnamelIcons | undefined;
export let iconPalette: IconPalette = "tabletop";

export function setIconPalette(palette: IconPalette) {
  iconPalette = palette === "original" ? palette : "tabletop";
}

export function supportsIcons(mode: IconMode) {
  return mode === "nato" || (mode === "game" && !!labels?.size) || (mode === "enamel" && !!enamel);
}

let labels: Set<string> | null = null;
export let iconMode: IconMode = "nato";
let labelRoot: string | undefined;
let loadSequence = 0;

/** 依附于剪影的图形沿用同一玩家色板。 */
export function iconTint(hex: string): string {
  if (iconMode !== "enamel") return hex;
  return iconPalette === "tabletop" ? mapTabletopColor(hex) : getFieldPalette().original(hex);
}

/** 标牌名统一规则，和 scripts/extract_labels.py 的 label_key 一致 */
export function labelKey(name: string | undefined): string {
  const n = (name ?? "").replace(/\\/g, "/").split("/").pop()!.toLowerCase();
  return n.endsWith("-label") ? n : `${n}-label`;
}

async function readLabels(root?: string) {
  try {
    const r = await fetch(renderAsset("game/labels", "index.json", root));
    if (r.ok) {
      const keys = await r.json();
      if (Array.isArray(keys) && keys.length) return new Set<string>(keys);
    }
  } catch {
    // 未挂载旧标牌。
  }
  return null;
}

/** 自定义旧目录独立使用，不能混入本站的同名图标。 */
export async function initIcons(root?: string): Promise<boolean> {
  const request = ++loadSequence;
  const [next, index] = await Promise.all([readLabels(root), root === undefined ? readEnamelIndex() : undefined]);
  if (request !== loadSequence) return false;
  if (root !== labelRoot || !next) disposeMasks();
  enamel?.dispose();
  enamel = index ? new EnamelIcons(index) : undefined;
  labelRoot = root;
  labels = next;
  iconMode = enamel ? "enamel" : labels ? "game" : "nato";
  return iconMode !== "nato";
}

export function setIconMode(mode: IconMode) {
  if (supportsIcons(mode)) iconMode = mode;
}

// 每种标牌只处理一次，线稿和底衬分别从原图生成，所有尺寸和玩家色共用。
const masks = new Map<string, string>();
let style: HTMLStyleElement | undefined;
let maskSequence = 0;
const pending = new Set<HTMLImageElement>();
function disposeMasks() {
  for (const image of pending) {
    image.onload = image.onerror = null;
    image.removeAttribute?.("src");
  }
  pending.clear();
  masks.clear();
  style?.remove();
  style = undefined;
}
if (import.meta.hot) import.meta.hot.dispose(disposeMasks);

function maskClass(key: string) {
  const url = renderAsset("game/labels", `${key}.png`, labelRoot);
  const cached = masks.get(url);
  if (cached) return cached;
  const cls = `mask-${maskSequence++}`;
  masks.set(url, cls);
  const img = new Image();
  pending.add(img);
  img.onerror = () => {
    if (pending.delete(img)) masks.delete(url);
  };
  img.onload = () => {
    if (!pending.delete(img)) return;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0);
    const { width, height } = canvas;
    const backing = ctx.getImageData(0, 0, width, height);
    const lines = new ImageData(backing.data.slice(), width, height);
    outlineMask(lines.data, width, height);
    ctx.putImageData(lines, 0, 0);
    const stroke = canvas.toDataURL();
    softenMask(backing.data, width, height);
    ctx.putImageData(backing, 0, 0);
    style ??= document.head.appendChild(document.createElement("style"));
    style.sheet?.insertRule(`.gl.${cls} { --img: url("${stroke}"); --mask: url("${canvas.toDataURL()}"); }`);
  };
  img.src = url;
  return cls;
}

/** 明确选择军标时不加载剪影。缺少单个母版时先查原标牌，再使用军标。 */
export function unitIcon(u: UnitDef, color: MarkColor, size = 22, customHex?: string,
  finish = getAppearance().board.finish): string {
  if (iconMode === "nato") return symbolSVG(u, color, size, customHex ?? (getFieldPalette().classic ? undefined : COLORS[color]?.hex));
  const k = labelKey(u.label);
  const w = Math.round(size * 2.4), h = Math.round(size * 1.25);
  const hex = customHex ?? COLORS[color]?.hex ?? "#fff";
  if (iconMode === "enamel" && enamel?.keys.has(k)) {
    const tint = iconPalette === "original" ? (customHex ? getFieldPalette().original(customHex) : ORIGINAL_MARKS[color]) : hex;
    return enamel.icon(k, tint, w, h, iconPalette, finish, () => symbolSVG(u, color, size, tint, true));
  }
  if (labels?.has(k)) {
    return `<span class="gl ${maskClass(k)}${darkLabel(hex) ? " dark" : ""}" style="--gc:${hex};width:${w}px;height:${h}px"></span>`;
  }
  return symbolSVG(u, color, size, hex, true);
}
