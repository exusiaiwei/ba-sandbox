// 由 vite.config.ts 在构建时注入。开发服务器和静态构建使用同一份资源修订。
declare const __DATA_VERSIONS__: Record<string, string>;

// Vite 会在每个引用处内联整份资源清单。纯计算入口也会在没有构建常量的 Node 中导入本模块。
const versions: Record<string, string> = typeof __DATA_VERSIONS__ === "undefined" ? {} : __DATA_VERSIONS__;
export const hasAssetManifest = Object.keys(versions).length > 0;

export function assetUrl(path: string) {
  const version = versions[path];
  return `${import.meta.env?.BASE_URL ?? "./"}${path}${version ? `?v=${version}` : ""}`;
}

export async function revision(bytes: ArrayBuffer) {
  if (!globalThis.crypto?.subtle) throw new Error("校验环境资源需要 HTTPS 或 localhost");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest, 0, 8), b => b.toString(16).padStart(2, "0")).join("");
}

// ?v= 只影响缓存键。站点更新后，同一路径可能已返回另一套数据。
export async function loadSiteBytes(path: string, signal?: AbortSignal, expected = versions[path]) {
  signal?.throwIfAborted();
  if (!expected) throw new Error(`缺少环境资源修订 ${path}`);
  const response = await fetch(assetUrl(path), { signal });
  if (!response.ok) throw new Error(`加载 ${path} 失败（HTTP ${response.status}）`);
  const data = await response.arrayBuffer();
  signal?.throwIfAborted();
  const actual = await revision(data);
  signal?.throwIfAborted();
  if (actual !== expected) throw new Error(`${path} 内容与环境修订不匹配，请刷新页面`);
  return data;
}
