import { assetUrl } from "../assets.ts";
import { AIRY, ENGRAVED, normalizeHex, renderEnamelMaster } from "./enamel.ts";

export type IconPalette = "tabletop" | "original";
export type EnamelFinish = "engraved" | "airy";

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
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法加载珐琅剪影");
  return ctx;
}

/** 单位库可含数百个隐藏项。进入可视范围才取图，同一兵种的不同队色共用一张母版。 */
export class EnamelIcons {
  private masters = new Map<string, Promise<ImageData>>();
  private paints = new Map<string, Promise<string>>();
  private entries = new Map<string, () => Promise<string>>();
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
    const load = this.entries.get(el.dataset.paint!);
    if (!load) return;
    void load().then(url => {
      if (this.active) el.style.backgroundImage = 'url("' + url + '")';
    });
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

  icon(key: string, color: string, width: number, height: number, palette: IconPalette, finish: EnamelFinish,
    fallback: () => string) {
    const hex = normalizeHex(color);
    const id = [this.revision, key, hex, palette, finish].join(":");
    if (!this.entries.has(id)) {
      const url = assetUrl("game/enamel/" + this.revision + "/" + encodeURIComponent(key) + ".png");
      this.entries.set(id, () => cached(this.paints, id, 384, async () => {
        const image = await cached(this.masters, key, 64, () => decode(url));
        const cfg = finish === "airy" ? AIRY : ENGRAVED;
        const pixels = renderEnamelMaster(image.data, image.width, image.height, hex, cfg, palette === "tabletop");
        const ctx = surface();
        const dst = ctx.createImageData(image.width, image.height);
        dst.data.set(pixels);
        ctx.putImageData(dst, 0, 0);
        return ctx.canvas.toDataURL();
      }).catch(() => "data:image/svg+xml," + encodeURIComponent(fallback())));
    }
    return `<ba-enamel class="gl enamel" data-paint="${id}" style="width:${width}px;height:${height}px"></ba-enamel>`;
  }
}

let live: EnamelIcons | undefined;
function register() {
  if (customElements.get("ba-enamel")) return;
  customElements.define("ba-enamel", class extends HTMLElement {
    connectedCallback() { if (!this.style.backgroundImage) live?.watch(this); }
    disconnectedCallback() { live?.forget(this); }
  });
}
if (import.meta.hot) import.meta.hot.dispose(() => live?.dispose());
