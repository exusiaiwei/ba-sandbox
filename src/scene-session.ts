// 只保留前台和返回所需的原始地图数据。Store、撤销历史和 WebGL 对象均不参与快照。
import type { MapData, MapInfo, MapSource } from "./maps.ts";
import type { loadScenery } from "./scenery.ts";
import type { CamState } from "./view.ts";
import { createVisionRules, DEFAULT_VISION_RULES, sameVisionRules, type VisionRules } from "./vision-rules.ts";

export interface SceneBinding extends MapSource {
  readonly rulesRevision: string;
  readonly rules: VisionRules;
}

const site: SceneBinding = Object.freeze({ mapRevision: "site", rulesRevision: "site", rules: DEFAULT_VISION_RULES });

function snapshot({ mapRevision, mapRoot, pack, rulesRevision, rules }: SceneBinding): SceneBinding {
  if (!mapRevision?.trim() || !rulesRevision?.trim() || !rules) throw new Error("缺少地图或视野规则修订");
  return Object.freeze({ mapRevision, mapRoot, ...(pack ? { pack } : {}), rulesRevision, rules: createVisionRules(rules) });
}

type SceneryData = Awaited<ReturnType<typeof loadScenery>>;
type MapAssets = { data: MapData; scenery: SceneryData; binding: SceneBinding };
type Bookmark = { camera: CamState; selected: string[] };

export class SceneSession {
  private current?: MapAssets;
  private saved?: { assets: MapAssets; bookmark: Bookmark };
  private pending?: AbortController;

  private readonly readMap: (slug: string, signal: AbortSignal, source: MapSource) => Promise<MapData>;
  private readonly readScenery: (info: MapInfo, signal: AbortSignal, source: MapSource) => Promise<SceneryData>;
  private readonly install: (assets: MapAssets & { rules: VisionRules }, rollback?: Bookmark) => void;
  private readonly bookmark?: () => Bookmark;

  constructor(readMap: SceneSession["readMap"], readScenery: SceneSession["readScenery"],
    install: SceneSession["install"], bookmark?: () => Bookmark) {
    this.readMap = readMap;
    this.readScenery = readScenery;
    this.install = install;
    this.bookmark = bookmark;
  }

  get activeBinding() {
    return this.current?.binding;
  }

  get planningMap() {
    return (this.saved?.assets ?? this.current)?.data.info.slug;
  }

  get planningCamera() {
    return this.saved?.bookmark.camera;
  }

  /** 异步阶段不动前台。绑定成功后在同一调用栈中切换，过期或绑定失败的位图由这里释放。 */
  async prepare(slug: string, cancel: AbortSignal, source: SceneBinding = site) {
    cancel.throwIfAborted();
    const binding = snapshot(source);
    this.pending?.abort();
    const request = this.pending = new AbortController();
    const signal = AbortSignal.any([cancel, request.signal]);
    // 单位表和规则不改变底图原始数据。即使 slug 相同，也不能复用另一修订的建筑与占点。
    const cached = [this.current, this.saved?.assets].find(a => a?.data.info.slug === slug
      && a.binding.mapRevision === binding.mapRevision && a.binding.mapRoot === binding.mapRoot
      && a.binding.pack?.id === binding.pack?.id);
    let unclaimed: MapData | undefined;
    const release = () => {
      signal.removeEventListener("abort", release);
      if (this.pending === request) this.pending = undefined;
      unclaimed?.tactical?.close();
      unclaimed = undefined;
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      const data = cached?.data ?? await this.readMap(slug, signal, binding);
      if (!cached) unclaimed = data;
      signal.throwIfAborted();
      if (data.info.slug !== slug) throw new Error("底图与请求的地图名称不符");
      const scenery = cached?.scenery ?? await this.readScenery(data.info, signal, binding);
      signal.throwIfAborted();
      const assets = { data, scenery, binding };
      return {
        info: data.info, binding, release,
        activate: (bookmark?: Bookmark) => {
          signal.throwIfAborted();
          if (this.pending !== request) throw new Error("地图资源已释放");
          signal.removeEventListener("abort", release);
          const saved = this.saved;
          if (bookmark && !saved && this.current) this.saved = { assets: this.current, bookmark };
          try {
            this.replace(assets);
            unclaimed = undefined; // 所有权交给当前场景
          } catch (error) {
            this.saved = saved;
            throw error;
          } finally {
            release();
          }
        },
      };
    } catch (error) {
      // 位图解码可能比中止通知更晚完成。
      release();
      throw error;
    }
  }

  restore() {
    this.pending?.abort();
    const saved = this.saved;
    if (!saved) return;
    this.replace(saved.assets);
    this.saved = undefined;
    return saved.bookmark;
  }

  private replace(next: MapAssets) {
    const current = this.current;
    if (current?.data === next.data && current.binding.rulesRevision === next.binding.rulesRevision
      && sameVisionRules(current.binding.rules, next.binding.rules)) return;
    // 直到提交前一刻，用户仍可能移动镜头或更换选择。
    const rollback = current && this.bookmark?.();
    try {
      this.install({ ...next, rules: next.binding.rules });
    } catch (error) {
      // 安装可能已更换地形；用尚未释放的旧数据重建前台。
      if (current) this.install({ ...current, rules: current.binding.rules }, rollback);
      throw error;
    }
    // 同一份底图可以被两种规则同时引用，离开最后一个引用时才关闭位图。
    if (current && current.data !== next.data && current.data !== this.saved?.assets.data) current.data.tactical?.close();
    this.current = next;
  }
}
