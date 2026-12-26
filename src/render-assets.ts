import { assetUrl } from "./assets";

/** 默认目录沿用构建生成的逐文件版本。自定义目录可通过路径或查询参数指定修订。 */
export function renderAsset(folder: "models" | "game/labels", file: string, root?: string): string {
  if (root === undefined) return new URL(assetUrl(`${folder}/${file}`), document.baseURI).href;
  const dir = new URL(root, document.baseURI);
  if (!dir.pathname.endsWith("/")) dir.pathname += "/";
  const url = new URL(file, dir);
  if (!url.search) url.search = dir.search;
  return url.href;
}
