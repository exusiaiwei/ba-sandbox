import { ENAMEL_FINISHES, type EnamelFinish } from "./board/enamel.ts";
import { FIELD_PALETTES, fieldPalettes, type FieldPalette } from "./board/field-palette.ts";

/** 只描述本机呈现。单位、录像和地图环境都不持有此对象。 */
export type Appearance = Readonly<{
  board: Readonly<{ renderer: "classic" | "side"; finish: EnamelFinish; fieldPalette: FieldPalette; maxWidth: number; gap: number; accent: string }>;
  shell: Readonly<{ surface: "classic" | "ivory"; accent: string; radius: number }>;
  effects: Readonly<{ destruction: "classic" | "burst"; scale: number; fragments: number }>;
  vegetation: Readonly<{ crown: "classic" | "round"; tint: string; roughness: number }>;
}>;

export const miniature: Appearance = Object.freeze({
  board: Object.freeze({ renderer: "classic", finish: "glaze-medium", fieldPalette: "bright", maxWidth: 96, gap: 6, accent: "#f0c786" }),
  shell: Object.freeze({ surface: "classic", accent: "#f0c786", radius: 10 }),
  effects: Object.freeze({ destruction: "burst", scale: 1, fragments: 9 }),
  vegetation: Object.freeze({ crown: "classic", tint: "#ffffff", roughness: .97 }),
});

let current = miniature;
export const getAppearance = () => current;
export const getFieldPalette = () => fieldPalettes[current.board.fieldPalette];

function record(value: unknown, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new Error("外观包包含无效字段");
  return value as Record<string, unknown>;
}

const color = (v: unknown) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const range = (v: unknown, a: number, b: number) => typeof v === "number" && v >= a && v <= b;
const name = (v: unknown) => typeof v === "string" && /^[a-z0-9_-]{1,48}$/i.test(v);

/** 每个域独立从默认版开始，拒绝歧义组合。只读白名单数据，不解析 CSS、脚本或 URL。 */
export function resolveAppearance(packs: readonly unknown[]): Appearance {
  const values = { ...miniature };
  const seen = new Set<string>();
  for (const pack of packs) {
    const manifest = record(pack, ["schema", "id", "revision", "extends", ...Object.keys(values)]);
    if (manifest.schema !== 1 || !name(manifest.id) || !name(manifest.revision) ||
        (manifest.extends !== undefined && manifest.extends !== "miniature")) throw new Error("无法识别外观包版本");
    let empty = true;
    for (const domain of Object.keys(values) as (keyof Appearance)[]) {
      if (!Object.hasOwn(manifest, domain)) continue;
      if (seen.has(domain)) throw new Error("同一部位只能指定一次");
      seen.add(domain);
      empty = false;
      const fields = record(manifest[domain], Object.keys(miniature[domain]));
      if (Object.keys(fields).length === 0) throw new Error("外观部位缺少设置");
      switch (domain) {
        case "board": {
          const b = { ...miniature.board, ...fields };
          if ((b.renderer !== "classic" && b.renderer !== "side") || !Number.isInteger(b.maxWidth) ||
              !ENAMEL_FINISHES.includes(b.finish) || !FIELD_PALETTES.includes(b.fieldPalette) ||
              !range(b.maxWidth, 80, 200) || !range(b.gap, 2, 24) || !color(b.accent)) throw new Error("棋子参数无效");
          values.board = Object.freeze(b);
          break;
        }
        case "shell": {
          const s = { ...miniature.shell, ...fields };
          if ((s.surface !== "classic" && s.surface !== "ivory") || !range(s.radius, 0, 20) ||
              !color(s.accent)) throw new Error("面板参数无效");
          values.shell = Object.freeze(s);
          break;
        }
        case "effects": {
          const fx = { ...miniature.effects, ...fields };
          if ((fx.destruction !== "classic" && fx.destruction !== "burst") || !range(fx.scale, .5, 1.5) ||
              !Number.isInteger(fx.fragments) || !range(fx.fragments, 0, 12)) throw new Error("特效参数无效");
          values.effects = Object.freeze(fx);
          break;
        }
        case "vegetation": {
          const t = { ...miniature.vegetation, ...fields };
          if ((t.crown !== "classic" && t.crown !== "round") || !range(t.roughness, 0, 1) ||
              !color(t.tint)) throw new Error("林木参数无效");
          values.vegetation = Object.freeze(t);
        }
      }
    }
    if (empty) throw new Error("外观包为空");
  }
  return Object.freeze(values);
}

export type AppearanceChange = (next: Appearance, previous: Appearance) => void;

/** 单页面一个控制器。异步阶段不保留任何地图、选区或录像的引用。 */
export function appearanceController(apply: AppearanceChange) {
  let request: AbortController | undefined;
  let waiting: (() => void) | undefined;
  const pointers = new Set<number>();
  const flush = () => {
    if (pointers.size) return;
    const commit = waiting;
    waiting = undefined;
    commit?.();
  };
  return {
    hold(id: number) { pointers.add(id); },
    release(id?: number) {
      if (id === undefined) pointers.clear();
      else pointers.delete(id);
      // 让原始手势先按旧布局完成选取和移动。
      if (waiting) setTimeout(flush, 0);
    },
    async switchTo(load: (signal: AbortSignal) => Promise<readonly unknown[]>): Promise<boolean> {
      request?.abort();
      const controller = request = new AbortController();
      const { signal } = controller;
      try {
        const packs = await load(signal);
        if (signal.aborted) return false;
        const next = resolveAppearance(packs);
        if (pointers.size) {
          await new Promise<void>(finish => {
            waiting = finish;
            signal.addEventListener("abort", () => { waiting = undefined; finish(); }, { once: true });
          });
        }
        if (signal.aborted) return false;
        const previous = current;
        current = next;
        try {
          apply(next, previous);
        } catch (error) {
          current = previous;
          apply(previous, next);
          throw error;
        }
        return true;
      } catch (error) {
        if (signal.aborted) return false;
        throw error;
      } finally {
        if (request === controller) request = undefined;
      }
    },
  };
}
