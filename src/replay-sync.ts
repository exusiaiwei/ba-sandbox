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

// 文件按内容寻址。正常进房让浏览器带 ETag 校验，失败后绕过旧缓存再试一次。
export async function downloadReplay(url: string, key: string, signal: AbortSignal, retrying: () => void, reload = false,
  progress?: (percent?: number) => void) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(120_000);
    let status = 0;
    try {
      const response = await fetch(url, {
        headers: { "x-room-key": key },
        cache: attempt || reload ? "reload" : "no-cache",
        signal: AbortSignal.any([signal, timeout]),
      });
      status = response.status;
      if (status === 404) throw new Error("回放已过期或不存在，请让队友重新上传");
      if (status === 403) throw new Error("房间验证失败，请重新加入房间");
      if (!response.ok) throw new Error(`下载失败（HTTP ${status}）`);
      const total = Number(response.headers.get("content-length"));
      progress?.();
      if (!progress || !response.body || !total || response.headers.has("content-encoding")) return await response.arrayBuffer();
      const reader = response.body.getReader();
      const buffer = new Uint8Array(total);
      let offset = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer.set(value, offset);
        offset += value.byteLength;
        progress(Math.floor(100 * offset / total));
      }
      if (offset !== total) throw new Error("录像下载不完整");
      return buffer.buffer;
    } catch (error) {
      signal.throwIfAborted();
      if (status >= 400 && status < 500 && status !== 408) throw error;
      if (attempt) {
        if (timeout.aborted) throw new Error("下载超时");
        if (error instanceof TypeError) throw new Error("下载中断，请检查网络");
        throw error;
      }
      retrying();
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
}
