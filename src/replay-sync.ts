import { downloadRoomFile } from "./room-transfer.ts";
import type * as Y from "yjs";
import type { ReplayProgress } from "./replay-controller.ts";
import type { Store } from "./store.ts";

const LOCAL_PROGRESS = "local-replay";

/** 只订阅当前复盘文档。离开后同时解除时间轴和 provider 监听，迟到的旧连接事件无效。 */
export function observeReplayProgress(
  store: Pick<Store, "shared" | "provider" | "replayState">,
  apply: () => void,
  status: () => void,
) {
  const provider = store.provider;
  if (!provider || !store.shared) return;
  const state = store.replayState;
  const changed = (event: Y.YMapEvent<unknown>) => {
    if (provider === store.provider && event.transaction.origin !== LOCAL_PROGRESS) apply();
  };
  const synced = (ready: boolean) => {
    if (provider !== store.provider) return;
    status();
    if (ready) apply();
  };
  state.observe(changed);
  provider.on("sync", synced);
  return () => {
    state.unobserve(changed);
    provider.off("sync", synced);
  };
}

export function writeReplayProgress(store: Pick<Store, "doc" | "replayState">, progress: ReplayProgress, by: string) {
  store.doc.transact(() => {
    for (const [key, value] of Object.entries(progress)) {
      if (value !== undefined) store.replayState.set(key, value);
    }
    store.replayState.set("by", by);
  }, LOCAL_PROGRESS);
}

export function downloadReplay(url: string, key: string, signal: AbortSignal, retrying: () => void, reload = false,
  progress?: (percent?: number) => void) {
  return downloadRoomFile(url, key, signal, {
    retrying, reload, progress, missing: "回放已过期或不存在，请让队友重新上传",
  });
}
