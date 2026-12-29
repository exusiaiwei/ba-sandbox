interface Options {
  headers?: Record<string, string>;
  missing: string;
  maxBytes?: number;
  retrying?: () => void;
  reload?: boolean;
  progress?: (percent?: number) => void;
}

// 录像和地图共用带房间认证的条件请求。即便代理重编码或没给长度，也要限制实际解码字节数。
async function readFile(response: Response, { maxBytes = Infinity, progress }: Options): Promise<ArrayBuffer> {
  const size = response.headers.has("content-encoding") ? 0 : Number(response.headers.get("content-length"));
  const tooBig = () => new Error("下载文件超出上限");
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
    await response.body?.cancel();
    throw tooBig();
  }
  progress?.();
  if (!response.body) return new ArrayBuffer(0);
  if (!size && !Number.isFinite(maxBytes)) return response.arrayBuffer();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const buffer = size ? new Uint8Array(size) : null;
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > (size || maxBytes)) {
      await reader.cancel();
      throw tooBig();
    }
    if (buffer) buffer.set(value, offset);
    else chunks.push(value);
    offset += value.byteLength;
    if (size) progress?.(Math.floor(100 * offset / size));
  }
  if (size && offset !== size) throw new Error("文件下载不完整");
  if (buffer) return buffer.buffer;
  const bytes = new Uint8Array(offset);
  offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

export async function downloadRoomFile(url: string, key: string, signal: AbortSignal, options: Options) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const timeout = AbortSignal.timeout(120_000);
    let status = 0;
    try {
      const response = await fetch(url, {
        headers: { "x-room-key": key, ...options.headers },
        cache: attempt || options.reload ? "reload" : "no-cache",
        signal: AbortSignal.any([signal, timeout]), redirect: "error",
      });
      status = response.status;
      if (status === 404) throw new Error(options.missing);
      if (status === 403) throw new Error("房间验证失败，请重新加入房间");
      if (!response.ok) throw new Error(`下载失败（HTTP ${status}）`);
      return await readFile(response, options);
    } catch (error) {
      signal.throwIfAborted();
      if (status >= 400 && status < 500 && status !== 408) throw error;
      if (attempt) {
        if (timeout.aborted) throw new Error("下载超时");
        if (error instanceof TypeError) throw new Error("下载中断，请检查网络");
        throw error;
      }
      options.retrying?.();
      await new Promise(resolve => setTimeout(resolve, 800));
    }
  }
}
