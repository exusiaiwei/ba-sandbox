import { downloadRoomFile } from "./room-transfer.ts";
import type { RoomTable } from "./room-table.ts";
import type { Store } from "./store.ts";

type Transfer = { step: "upload" | "download" | "error"; percent?: number; slug: string };
const ongoing = new WeakMap<RoomTable, Transfer>();
const retries = new WeakMap<Store, () => void>();

export function setRoomMapRetry(store: Store, retry: () => void) {
  retries.set(store, retry);
}

export function retryRoomMap(store: Store) {
  retries.get(store)?.();
}

export function roomMapTransfer(store: Store) {
  const table = store.table;
  if (!table) return;
  const task = ongoing.get(table);
  if (task?.step === "upload" || (task && table.activity?.map === task.slug)) return task;
}

export function reportRoomMapFailure(store: Store, slug: string) {
  const table = store.table;
  if (table?.activity?.map === slug) ongoing.set(table, { step: "error", slug });
}

function connection(store: Store) {
  const { room, table } = store;
  if (!room || !table?.ready || !table.activity) throw new Error("请等待房间连接");
  const ticket = table.mapTicket;
  if (!ticket) throw new Error("此房间暂不支持自制地图");
  const url = new URL("ws/maps/" + room.id, location.href).href;
  const current = () => table === store.table && table.ready && table.mapTicket === ticket;
  return { room, table, ticket, url, current, activity: table.activity };
}

async function digest(bytes: ArrayBuffer) {
  const sha = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(sha)].map(n => n.toString(16).padStart(2, "0")).join("");
}

// 上传只暂存，随后由同一规划连接按原 revision 明确切图。未验证、上传失败或竞争输了都不改桌面。
export async function uploadRoomMapPack(store: Store, slug: string, bytes: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted();
  const { room, table, ticket, url, current, activity } = connection(store);
  if (store.readOnly || store.watchingLecture || activity.replay) throw new Error("当前无法更换房间地图");
  const { MAX_MAP_PACK_BYTES } = await import("../server/map-pack.mjs");
  if (bytes.byteLength > MAX_MAP_PACK_BYTES) throw new Error("地图超过上传上限");
  const transfer: Transfer = { step: "upload", slug };
  ongoing.set(table, transfer);
  try {
    const body = Uint8Array.from(bytes).buffer;
    const response = await fetch(url, {
      method: "POST", cache: "no-store", redirect: "error",
      headers: {
        "x-room-key": room.key, "x-map-ticket": ticket, "x-map-revision": String(activity.revision),
        "content-type": "application/octet-stream",
      },
      body, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error ?? "地图上传失败，请重试");
    if (data?.slug !== slug || data.packId !== await digest(body)) throw new Error("房间返回了不同的地图");
    signal.throwIfAborted();
    if (!current() || activity.revision !== table.activity?.revision) throw new Error("房间已切换，请重试");
    return data.packId as string;
  } finally {
    if (ongoing.get(table) === transfer) ongoing.delete(table);
  }
}

// 下载后按完整内容 ID 校验。挂载时与本机导入使用同一验签流程，缓存也不例外。
export async function downloadRoomMapPack(store: Store, slug: string, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  const { room, table, ticket, url, current, activity } = connection(store);
  const packId = activity.packId;
  if (activity.map !== slug || !packId || !/^[0-9a-f]{64}$/.test(packId)) throw new Error("房间未选中这张地图");
  const reload = roomMapTransfer(store)?.step === "error";
  const transfer: Transfer = { step: "download", slug };
  ongoing.set(table, transfer);
  try {
    const { MAX_MAP_PACK_BYTES } = await import("../server/map-pack.mjs");
    const bytes = await downloadRoomFile(url + "/" + packId, room.key, signal, {
      headers: { "x-map-ticket": ticket }, reload, maxBytes: MAX_MAP_PACK_BYTES,
      missing: "房间地图已失效，请重新共享",
      progress: percent => { transfer.percent = percent; },
    });
    if (await digest(bytes) !== packId) throw new Error("下载的地图与房间不同，请重新同步");
    signal.throwIfAborted();
    if (!current() || table.activity?.packId !== packId) throw new Error("房间已更换地图");
    return new Uint8Array(bytes);
  } catch (error) {
    if (current() && !signal.aborted && ongoing.get(table) === transfer) reportRoomMapFailure(store, slug);
    throw error;
  } finally {
    if (ongoing.get(table) === transfer) ongoing.delete(table);
  }
}

export function clearRoomMapFailure(store: Store, slug: string) {
  const table = store.table;
  if (table && table.activity?.map === slug && ongoing.get(table)?.step === "error") ongoing.delete(table);
}
