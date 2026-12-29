import type { VerifiedMapPack } from "../server/map-pack.mjs";
import { packRevision } from "./map-pack-id.ts";
import type { MapEntry } from "./maps.ts";

export type { VerifiedMapPack };
type MapPackage = { pack: VerifiedMapPack; bytes: Uint8Array };
type Listing = Pick<VerifiedMapPack, "id" | "slug" | "entry">;

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("ba-sandbox:map-packs", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("index");
      req.result.createObjectStore("files");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function transaction<T>(stores: string[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => IDBRequest<T>) {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const req = run(tx);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error ?? new Error("本机地图读写失败"));
    });
  } finally { db.close(); }
}

function listed(item: Listing) {
  return item && packRevision(item.slug) && /^[a-f0-9]{64}$/.test(item.id) && item.entry?.slug === item.slug
    && typeof item.entry.nameZh === "string" && typeof item.entry.name === "string"
    && Array.isArray(item.entry.size) && item.entry.size.length === 2 && item.entry.size.every(Number.isFinite);
}

async function readFile(file: Blob) {
  const { MAX_MAP_PACK_BYTES } = await import("../server/map-pack.mjs");
  if (!(file instanceof Blob) || file.size === 0 || file.size > MAX_MAP_PACK_BYTES)
    throw new Error("请选择一份不超过 32 MB 的地图包");
  return new Uint8Array(await file.arrayBuffer());
}

/** 目录只用于列出选项。解码、分享和使用持久化副本前都重新验签，不信任 IndexedDB 的字段。 */
export class MapPackLibrary {
  private entries = new Map<string, Listing>();
  private recent?: MapPackage;
  private site: ReadonlySet<string>;
  constructor(maps: readonly MapEntry[]) {
    this.site = new Set(maps.map(m => m.slug));
  }

  get maps() { return Array.from(this.entries.values(), item => item.entry); }
  name(slug: string) { return this.entries.get(slug)?.entry.nameZh; }
  has(slug: string) { return this.entries.has(slug); }

  async restore() {
    const entries = await transaction(["index"], "readonly", tx => tx.objectStore("index").getAll());
    for (const item of entries) if (listed(item) && !this.site.has(item.slug)) this.entries.set(item.slug, item);
  }

  private async verify(bytes: Uint8Array, slug?: string, id?: string): Promise<MapPackage> {
    const { verifyMapPack } = await import("../server/map-pack.mjs");
    const pack = await verifyMapPack(bytes);
    if (!listed(pack) || this.site.has(pack.slug) || (slug && pack.slug !== slug) || (id && pack.id !== id))
      throw new Error("地图包与所选地图不符");
    return { pack, bytes };
  }

  private async save(item: MapPackage, required: boolean) {
    const { slug, id, entry } = item.pack;
    const listing = { slug, id, entry };
    const blob = new Blob([item.bytes.slice()]);
    try {
      await transaction(["index", "files"], "readwrite", tx => {
        tx.objectStore("files").put(blob, slug);
        return tx.objectStore("index").put(listing, slug);
      });
    } catch {
      if (required) throw new Error("无法保存地图，请检查浏览器的可用空间和存储权限");
    }
    this.entries.set(slug, listing);
    this.recent = item;
    return item;
  }

  async importFile(file: File) {
    if (!/\.bamap$/i.test(file.name)) throw new Error("请选择 .bamap 地图包");
    const item = await this.verify(await readFile(file));
    return this.save(item, true);
  }

  async remove(slug: string) {
    if (!this.entries.has(slug)) return;
    await transaction(["index", "files"], "readwrite", tx => {
      tx.objectStore("files").delete(slug);
      return tx.objectStore("index").delete(slug);
    });
    this.entries.delete(slug);
    if (this.recent?.pack.slug === slug) this.recent = undefined;
  }

  async open(slug: string, signal: AbortSignal, room?: { id: string; download: () => Promise<Uint8Array> }) {
    signal.throwIfAborted();
    if (!packRevision(slug) || this.site.has(slug)) throw new Error("无效的地图包标识");
    if (room && !/^[a-f0-9]{64}$/.test(room.id)) throw new Error("房间地图缺少版本信息");
    const id = room?.id ?? this.entries.get(slug)?.id;
    if (this.recent?.pack.slug === slug && this.recent.pack.id === id) return this.recent;
    try {
      const file = await transaction(["files"], "readonly", tx => tx.objectStore("files").get(slug));
      if (!file) throw new Error("本机没有这张地图，请重新导入地图包");
      const item = await this.verify(await readFile(file), slug, id);
      signal.throwIfAborted();
      this.recent = item;
      return item;
    } catch (error) {
      signal.throwIfAborted();
      if (!room) throw error;
    }
    const item = await this.verify(await room.download(), slug, id);
    signal.throwIfAborted();
    return this.save(item, false);
  }
}
