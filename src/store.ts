// 标注存储：一个 Yjs 文档 = 一份方案。现在只存在本机 IndexedDB；
// 以后开房间时把同一个文档接到 y-websocket，界面代码不用改。
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";

export type MarkType = "pen" | "arrow" | "area" | "ring" | "mark" | "unit";
export type MarkColor = "own" | "enemy" | "warn" | "route" | "neutral";

export interface Mark {
  id: string;
  map: string;
  type: MarkType;
  color: MarkColor;
  /** 米，原点地图左上，y 向南 */
  pts: [number, number][];
  /** area / ring 的半径（米） */
  r?: number;
  label?: string;
  /** type = unit 时的单位 id（对应 public/units.json） */
  unitId?: number;
  /** 单位朝向（弧度，0 = 面朝北，顺时针为负——与 three.js 绕 +Y 一致） */
  yaw?: number;
  /** 直升机/飞机的飞行高度档 */
  alt?: "low" | "high";
  /** 步兵在建筑上时是否站楼顶观察（默认是） */
  garrison?: boolean;
  /** 步兵吸附进楼时记录的楼顶离地高度（米）；没在楼里则没有 */
  roof?: number;
  /** 防空：是否开雷达（有雷达的单位，默认开） */
  radar?: boolean;
  /** 防空：不选中时也显示警戒区（专职防空默认显示） */
  aaZone?: boolean;
  by?: string;
  at: number;
}

export const COLORS: Record<MarkColor, { hex: string; name: string }> = {
  own: { hex: "#3b8bf6", name: "我方" },
  enemy: { hex: "#ef4444", name: "敌方" },
  warn: { hex: "#f5c518", name: "警示" },
  route: { hex: "#22c55e", name: "路线" },
  neutral: { hex: "#f1f1f1", name: "中性" },
};

export class Store {
  readonly doc = new Y.Doc();
  readonly marks = this.doc.getMap<Mark>("marks");
  readonly undo = new Y.UndoManager(this.marks, { captureTimeout: 300 });
  readonly ready: Promise<void>;

  constructor(name = "local-default") {
    const p = new IndexeddbPersistence(`ba-sandbox:${name}`, this.doc);
    this.ready = p.whenSynced.then(() => undefined);
  }

  forMap(slug: string): Mark[] {
    const out: Mark[] = [];
    this.marks.forEach((m) => m.map === slug && out.push(m));
    return out.sort((a, b) => a.at - b.at);
  }

  /** 新增、删除这类一次性操作各自成为单独的撤销步骤；只有 update（拖动单位）在 300 ms 内连续时会合并 */
  private discrete(fn: () => void) {
    this.undo.stopCapturing();
    fn();
    this.undo.stopCapturing();
  }

  add(m: Omit<Mark, "id" | "at">): Mark {
    const mark: Mark = { ...m, id: crypto.randomUUID(), at: Date.now() };
    this.discrete(() => this.marks.set(mark.id, mark));
    return mark;
  }

  update(id: string, patch: Partial<Mark>) {
    const m = this.marks.get(id);
    if (m) this.marks.set(id, { ...m, ...patch });
  }

  remove(ids: string[]) {
    this.discrete(() => this.doc.transact(() => ids.forEach((id) => this.marks.delete(id))));
  }

  clearMap(slug: string) {
    this.remove(this.forMap(slug).map((m) => m.id));
  }

  /** 每次变化回调一次（含远端同步和撤销） */
  onChange(fn: () => void) {
    this.marks.observe(fn);
  }

  exportJSON(): string {
    const marks: Mark[] = [];
    this.marks.forEach((m) => marks.push(m));
    return JSON.stringify({ format: "ba-sandbox", version: 1, exportedAt: new Date().toISOString(), marks }, null, 1);
  }

  /** 合并导入：同 id 覆盖，返回导入条数 */
  importJSON(text: string): number {
    const d = JSON.parse(text);
    const list: Mark[] = Array.isArray(d) ? d : d.marks;
    if (!Array.isArray(list)) throw new Error("不是沙盘方案文件");
    this.doc.transact(() => {
      for (const m of list) {
        if (!m || typeof m.map !== "string" || !Array.isArray(m.pts)) continue;
        const id = typeof m.id === "string" ? m.id : crypto.randomUUID();
        this.marks.set(id, { ...m, id, at: m.at ?? Date.now() });
      }
    });
    return list.length;
  }
}
