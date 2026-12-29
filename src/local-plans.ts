// 本机方案的目录和每份 Y.Doc 分开存储。只有写入、读回、校验全部成功才发布目录项。
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { recoverLocalDraft, supportsLocalRecovery } from "./legacy-plan.ts";
import type { Environment } from "./environment.ts";
import type { Mark } from "./scene-contract.ts";
import { assertPlanCompatible, includePackRevisions, makePlan, parsePlan, serializePlan, validatePlan, type PlanDocument } from "./plan-document.ts";

const INDEX = "ba-sandbox:plans:v2";
const LEGACY = "ba-sandbox:local-default";
const planKey = (id: string) => `ba-sandbox:plan:v2:${id}`;

export interface PlanEntry {
  documentId: string;
  envId: string;
  title: string;
  createdAt: number;
  fromLegacy?: boolean;
}

export interface LocalPlan {
  doc: Y.Doc;
  idb: IndexeddbPersistence;
  plan: PlanDocument;
  snapshot(): PlanDocument;
  close(): Promise<void>;
}

/** 只读探测时中止首次建库，旧版标签页仍独占原来的键。 */
function database(name: string, create?: (db: IDBDatabase) => void): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name);
    let absent = false;
    req.onupgradeneeded = () => {
      if (create) create(req.result);
      else {
        absent = true;
        req.transaction!.abort();
      }
    };
    req.onerror = () => absent ? resolve(null) : reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

// 目录项与当前文档指针同一事务提交。首次打开的两个标签页由同一个读写事务选出默认档。
async function directory<T>(mode: IDBTransactionMode,
  action: (plans: IDBObjectStore, current: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database(INDEX, d => {
    d.createObjectStore("plans", { keyPath: "documentId" });
    d.createObjectStore("current");
  });
  const tx = db!.transaction(["plans", "current"], mode);
  db!.close();
  return new Promise((resolve, reject) => {
    const req = action(tx.objectStore("plans"), tx.objectStore("current"));
    tx.oncomplete = () => resolve(req.result);
    tx.onabort = () => reject(tx.error ?? new Error("方案目录写入中断"));
  });
}

/** y-indexeddb 在连接时就追加当前状态。只读旧档和导出历史档只重放 updates，不接入写入器。 */
async function readOnly<T>(name: string, read: (doc: Y.Doc) => T): Promise<T | null> {
  const db = await database(name);
  if (!db) return null;
  const doc = new Y.Doc();
  try {
    const updates = await new Promise<Uint8Array[]>((resolve, reject) => {
      const tx = db.transaction("updates", "readonly");
      const req = tx.objectStore("updates").getAll();
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error ?? new Error("方案读取中断"));
    });
    doc.transact(() => { for (const update of updates) Y.applyUpdate(doc, update); });
    return read(doc);
  } finally {
    db.close();
    doc.destroy();
  }
}

function snapshot(doc: Y.Doc, id: string): PlanDocument {
  const header = doc.getMap<Omit<PlanDocument, "marks">>("plan").get("header");
  if (header?.documentId !== id) throw new Error("文档身份不符或方案已损坏");
  const marks = Array.from(doc.getMap<Mark>("marks").values());
  return structuredClone({ ...header, marks });
}

async function attach(site: Environment, id: string): Promise<LocalPlan> {
  const doc = new Y.Doc();
  const idb = new IndexeddbPersistence(planKey(id), doc);
  async function close() {
    try { await idb.destroy(); }
    finally { doc.destroy(); }
  }
  try {
    await idb.whenSynced;
    const plan = snapshot(doc, id);
    assertPlanCompatible(plan, site);
    return { doc, idb, plan, snapshot: () => snapshot(doc, id), close };
  } catch (e) {
    await close();
    throw e;
  }
}

/** 初始状态在建库事务内一次性写入，避免把 whenSynced 当成持久化成功通知。 */
async function stage(plan: PlanDocument) {
  const { marks, ...header } = plan;
  const seed = new Y.Doc();
  seed.getMap("plan").set("header", header);
  const target = seed.getMap("marks");
  seed.transact(() => { for (const mark of marks) target.set(mark.id, mark); });
  const update = Y.encodeStateAsUpdate(seed);
  seed.destroy();
  let created = false;
  const db = await database(planKey(plan.documentId), d => {
    created = true;
    // 与 y-indexeddb 的首次建库布局一致。
    d.createObjectStore("updates", { autoIncrement: true }).add(update);
    d.createObjectStore("custom");
  });
  db!.close();
  if (!created) throw new Error("方案 ID 已存在");
}

export class LocalPlans {
  private site: Environment;

  constructor(site: Environment) {
    this.site = site;
  }

  async all(): Promise<PlanEntry[]> {
    const rows: PlanEntry[] = await directory("readonly", plans => plans.getAll());
    return rows.sort((a, b) => b.createdAt - a.createdAt);
  }

  async list() {
    return (await this.all()).filter(p => p.envId === this.site.envId);
  }

  async legacy(): Promise<PlanDocument | null> {
    return readOnly(LEGACY, doc => {
      const marks = Array.from(doc.getMap<Mark>("marks").values());
      if (!marks.length) return null;
      const plan = parsePlan(JSON.stringify(marks));
      return { ...plan, documentId: "local-default", title: "旧版本机方案" };
    });
  }

  // 仅本次启动的反馈。目录中已经有方案时，始终优先打开用户上次选择的那一份。
  restoredId?: string;
  recoveryFailed = false;

  async restore(autoRecover = true): Promise<LocalPlan> {
    const id = await directory("readonly", (_, current) => current.get(this.site.envId));
    if (id) return this.load(id);
    if (autoRecover && supportsLocalRecovery(this.site) && !(await this.all()).length) {
      try {
        const original = await this.legacy();
        if (original) {
          const copy = await recoverLocalDraft(original, this.site, AbortSignal.timeout(10000));
          if (copy.marks.length) {
            const handle = await this.create(copy, "旧方案副本", true);
            if (handle.plan.documentId === copy.documentId) this.restoredId = copy.documentId;
            return handle;
          }
        }
      } catch {
        // 不可读或校验失败时不改动旧档。启动后仍可重试、导出或手动核对。
        this.recoveryFailed = true;
      }
    }
    return this.create(makePlan(this.site, []), "本机方案", true);
  }

  async read(id: string): Promise<PlanDocument> {
    const entry: PlanEntry | undefined = await directory("readonly", plans => plans.get(id));
    if (!entry) throw new Error("方案不在本机目录中");
    const plan = await readOnly(planKey(id), doc => snapshot(doc, id));
    if (!plan || plan.envId !== entry.envId) throw new Error("本机方案缺失或环境不符");
    // 本机 Y.Doc 的头早于后来加入的地图。先拒绝矛盾的声明，再读取标注自身记录的修订。
    return includePackRevisions(validatePlan(plan));
  }

  private async load(id: string) {
    const plan = await this.read(id);
    assertPlanCompatible(plan, this.site);
    return attach(this.site, id);
  }

  async open(id: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const handle = await this.load(id);
    try {
      await directory("readwrite", (_, current) => {
        signal?.throwIfAborted();
        return current.put(id, this.site.envId);
      });
      return handle;
    } catch (e) {
      await handle.close();
      throw e;
    }
  }

  async createCopy(plan: PlanDocument, title?: string, signal?: AbortSignal): Promise<LocalPlan> {
    signal?.throwIfAborted();
    assertPlanCompatible(plan, this.site);
    const { documentId, envId, mapRevisions, unitsRevision } = plan;
    const copy = makePlan(this.site, plan.marks);
    copy.source = structuredClone(plan.source ?? { documentId, envId, mapRevisions, unitsRevision });
    if (plan.unresolved?.length) copy.unresolved = structuredClone(plan.unresolved);
    return this.create(copy, title?.trim() || (plan.title ? `${plan.title} 副本` : "方案副本"), false, signal);
  }

  private async create(plan: PlanDocument, title: string, first: boolean, signal?: AbortSignal): Promise<LocalPlan> {
    const { documentId } = plan;
    const envId = this.site.envId;
    const entry: PlanEntry = { documentId, envId, title, createdAt: Date.now() };
    Object.assign(plan, entry);
    if (plan.source?.documentId === "local-default") entry.fromLegacy = true;
    const { marks, ...header } = plan;
    const expected = serializePlan({ ...header, marks });
    await stage(plan);
    let handle: LocalPlan | undefined;
    let published = false;
    try {
      signal?.throwIfAborted();
      const readBack = await readOnly(planKey(documentId), doc => snapshot(doc, documentId));
      if (!readBack || serializePlan(readBack) !== expected) throw new Error("新方案读回校验失败");
      handle = await attach(this.site, documentId);
      signal?.throwIfAborted();
      const previous = await directory("readwrite", (plans, current) => {
        const get = current.get(envId);
        get.onsuccess = () => {
          if (signal?.aborted) return current.transaction.abort();
          if (first && get.result) return;
          plans.add(entry);
          current.put(documentId, envId);
        };
        return get;
      });
      if (first && previous) return this.load(previous);
      published = true;
      return handle;
    } finally {
      if (!published) {
        await handle?.close();
        // 仅回收本次调用新建、尚未发布的临时库。
        indexedDB.deleteDatabase(planKey(documentId));
      }
    }
  }
}
