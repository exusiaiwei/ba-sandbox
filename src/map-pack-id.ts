/** 成品包的短标识由包括导航在内的地图内容生成，与站点地图分开。 */
export function packRevision(slug: string): string | undefined {
  return /^pack-[a-f0-9]{24}$/.test(slug) ? slug.slice(5) : undefined;
}
