import { assetUrl } from "../assets.ts";
import { normalizeHex, renderEnamelMaster, type EnamelFinish } from "./enamel.ts";

export type IconPalette = "tabletop" | "original";
export type { EnamelFinish } from "./enamel.ts";

export async function readEnamelIndex() {
  try {
    const response = await fetch(assetUrl("game/enamel/index.json"), { cache: "no-cache" });
    if (!response.ok) return;
    const data = await response.json();
    if (data?.format !== "enamel-3ch" || typeof data.revision !== "string" ||
        !/^[a-f0-9]{16}$/.test(data.revision) || !Array.isArray(data.labels)) return;
    const keys = new Set<string>(data.labels.filter((s: unknown) =>
      typeof s === "string" && /^[\p{L}\p{N}_. -]+-label$/u.test(s)));
    if (keys.size) return { keys, revision: data.revision as string };
  } catch {
    // 老站点或没有挂载母版的部署继续使用原有标牌。
  }
}

function cached<T>(map: Map<string, Promise<T>>, key: string, limit: number, load: () => Promise<T>) {
  const hit = map.get(key);
  if (hit) map.delete(key);
  else if (map.size >= limit) map.delete(map.keys().next().value!);
  const entry = hit ?? load();
  map.set(key, entry);
  if (!hit) entry.catch(() => { if (map.get(key) === entry) map.delete(key); });
  return entry;
}

async function decode(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  if (image.naturalWidth !== 208 || image.naturalHeight !== 108) throw new Error("无效母版");
  const ctx = surface();
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, 208, 108);
}

function surface() {
  const canvas = document.createElement("canvas");
  canvas.width = 208;
  canvas.height = 108;
  // 两条路径都会立刻读回像素。大批量切换时逐张从 GPU 读回会阻塞回放。
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("无法加载珐琅剪影");
  return ctx;
}

/** 单位库可含数百个隐藏项。进入可视范围才取图，同一兵种的不同队色共用一张母版。 */
export class EnamelIcons {
  private masters = new Map<string, Promise<ImageData>>();
  private paints = new Map<string, Promise<string>>();
  private entries = new Map<string, {
    load: () => Promise<string>;
    variant: (finish: EnamelFinish) => string;
  }>();
  private observer: IntersectionObserver;
  private active = true;
  readonly keys: Set<string>;
  private revision: string;

  constructor(index: { keys: Set<string>; revision: string }) {
    this.keys = index.keys;
    this.revision = index.revision;
    this.observer = new IntersectionObserver(rows => {
      for (const { target, isIntersecting } of rows) {
        if (!isIntersecting || !(target instanceof HTMLElement)) continue;
        this.observer.unobserve(target);
        this.paint(target);
      }
    }, { rootMargin: "72px" });
    register();
    live = this;
  }

  private paint(el: HTMLElement) {
    const id = el.dataset.paint!;
    const entry = this.entries.get(id);
    if (!entry) return;
    void entry.load().then(url => {
      // 快速切换时，先发起的解码可能最后才完成。
      if (this.active && el.dataset.paint === id) el.style.backgroundImage = 'url("' + url + '")';
    });
  }

  refinish(el: HTMLElement, finish: EnamelFinish) {
    const id = this.entries.get(el.dataset.paint!)?.variant(finish);
    if (!id || id === el.dataset.paint) return;
    el.dataset.paint = id;
    // 等新图就绪再换，隐藏的标牌仍在进入视口时着色。
    this.watch(el);
  }

  watch(el: HTMLElement) {
    // 换选中单位或复用标牌时，已染色的图在本帧直接还原。
    if (this.paints.has(el.dataset.paint!)) this.paint(el);
    else this.observer.observe(el);
  }
  forget(el: HTMLElement) { this.observer.unobserve(el); }

  dispose() {
    this.active = false;
    this.observer.disconnect();
    this.entries.clear();
    this.masters.clear();
    this.paints.clear();
    if (live === this) live = undefined;
  }

  private entry(key: string, hex: string, palette: IconPalette, finish: EnamelFinish, fallback: () => string): string {
    const id = [this.revision, key, hex, palette, finish].join(":");
    if (!this.entries.has(id)) {
      const url = assetUrl("game/enamel/" + this.revision + "/" + encodeURIComponent(key) + ".png");
      const load = () => cached(this.paints, id, 384, async () => {
        // 十人同屏会超过 64 种剪影。128 份 208×108 的像素缓存上限约 11 MiB。
        const image = await cached(this.masters, key, 128, () => decode(url));
        const pixels = renderEnamelMaster(image.data, image.width, image.height, hex, finish, palette === "tabletop");
        const ctx = surface();
        const dst = ctx.createImageData(image.width, image.height);
        dst.data.set(pixels);
        ctx.putImageData(dst, 0, 0);
        return ctx.canvas.toDataURL();
      }).catch(() => "data:image/svg+xml," + encodeURIComponent(fallback()));
      this.entries.set(id, { load, variant: f => this.entry(key, hex, palette, f, fallback) });
    }
    return id;
  }

  icon(key: string, color: string, width: number, height: number, palette: IconPalette, finish: EnamelFinish,
    fallback: () => string) {
    const id = this.entry(key, normalizeHex(color), palette, finish, fallback);
    return `<ba-enamel class="gl enamel" data-paint="${id}" style="width:${width}px;height:${height}px"></ba-enamel>`;
  }
}

let live: EnamelIcons | undefined;

export function refinishEnamel(root: Element, finish: EnamelFinish) {
  for (const el of root.querySelectorAll<HTMLElement>("ba-enamel")) live?.refinish(el, finish);
}

function register() {
  if (customElements.get("ba-enamel")) return;
  customElements.define("ba-enamel", class extends HTMLElement {
    connectedCallback() { if (!this.style.backgroundImage) live?.watch(this); }
    disconnectedCallback() { live?.forget(this); }
  });
}
if (import.meta.hot) import.meta.hot.dispose(() => live?.dispose());
