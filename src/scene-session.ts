// 只保留前台和返回所需的原始地图数据。Store、撤销历史和 WebGL 对象均不参与快照。
import type { MapData, MapInfo } from "./maps.ts";
import type { loadScenery } from "./scenery.ts";
import type { CamState } from "./view.ts";

type SceneryData = Awaited<ReturnType<typeof loadScenery>>;
type MapAssets = { data: MapData; scenery: SceneryData };
type Bookmark = { camera: CamState; selected: string | null };

export class SceneSession {
  private current?: MapAssets;
  private saved?: { assets: MapAssets; bookmark: Bookmark };
  private generation = 0;

  private readonly readMap: (slug: string, signal: AbortSignal) => Promise<MapData>;
  private readonly readScenery: (info: MapInfo, signal: AbortSignal) => Promise<SceneryData>;
  private readonly install: (assets: MapAssets) => void;

  constructor(readMap: SceneSession["readMap"], readScenery: SceneSession["readScenery"], install: SceneSession["install"]) {
    this.readMap = readMap;
    this.readScenery = readScenery;
    this.install = install;
  }

  get planningMap() {
    return (this.saved?.assets ?? this.current)?.data.info.slug;
  }

  get planningCamera() {
    return this.saved?.bookmark.camera;
  }

  /** 异步阶段不动前台。绑定成功后在同一调用栈中切换，过期或绑定失败的位图由这里释放。 */
  async prepare(slug: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const generation = ++this.generation;
    const cached = [this.current, this.saved?.assets].find(a => a?.data.info.slug === slug);
    const data = cached?.data ?? await this.readMap(slug, signal);
    const check = () => {
      signal.throwIfAborted();
      if (generation !== this.generation) throw new DOMException("地图已切换", "AbortError");
    };
    let released = false;
    const release = () => {
      if (!released && !cached) data.tactical?.close();
      released = true;
    };
    try {
      check();
      const assets = cached ?? { data, scenery: await this.readScenery(data.info, signal) };
      check();
      return {
        info: data.info, release,
        activate: (bookmark?: Bookmark) => {
          check();
          if (released) throw new Error("地图资源已释放");
          const saved = this.saved;
          if (bookmark && !saved && this.current) this.saved = { assets: this.current, bookmark };
          try {
            this.replace(assets);
          } catch (error) {
            this.saved = saved;
            throw error;
          }
          released = true; // 所有权交给当前场景
        },
      };
    } catch (error) {
      release();
      throw error;
    }
  }

  restore() {
    ++this.generation;
    const saved = this.saved;
    if (!saved) return;
    this.replace(saved.assets);
    this.saved = undefined;
    return saved.bookmark;
  }

  private replace(next: MapAssets) {
    if (this.current === next) return;
    try {
      this.install(next);
    } catch (error) {
      // 安装可能已更换地形；用尚未释放的旧数据重建前台。
      if (this.current) this.install(this.current);
      throw error;
    }
    if (this.current && this.current !== this.saved?.assets) this.current.data.tactical?.close();
    this.current = next;
  }
}
