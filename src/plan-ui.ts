import type { Environment } from "./environment";
import type { Store } from "./store";
import { assertPlanCompatible, makePlan, parsePlan, serializePlan, type PlanDocument } from "./plan-document";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function download(text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = "断箭沙盘-" + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "") + ".json";
  link.click();
  URL.revokeObjectURL(link.href);
}

export function setupPlans(store: Store, site: Environment, replaying: () => boolean, close: () => void) {
  const input = el<HTMLInputElement>("importFile");
  const select = el<HTMLSelectElement>("planSelect");
  const open = el<HTMLButtonElement>("openPlan");
  const hint = el("planHint");
  let operation: AbortController | undefined;
  let revision = 0;
  let active: string | undefined;
  const recoverNotes = () => !!store.shared && store.status === "obsolete";
  const recover = el<HTMLButtonElement>("recoverNotes");
  recover.onclick = () => {
    const snapshot = store.interruptedNotes.at(-1);
    if (!snapshot) return;
    download(snapshot);
    store.interruptedNotes.pop();
    refresh();
  };
  function refresh() {
    const id = ++revision;
    recover.hidden = !store.interruptedNotes.length;
    if (!recover.hidden) recover.querySelector("small")!.textContent =
      "仅本标签页 · 余 " + store.interruptedNotes.length + " 份";
    const plan = store.localPlan;
    const blocked = replaying();
    el("planLibrary").hidden = !!store.room || blocked;
    const exportBtn = el<HTMLButtonElement>("exportBtn");
    const notes = recoverNotes();
    exportBtn.disabled = blocked && !notes;
    exportBtn.querySelector("span")!.textContent = notes ? "导出复盘批注 JSON" : "导出方案 JSON";
    exportBtn.querySelector("small")!.textContent = notes ? "仅批注，可导入本机方案" : "含所有地图标注";
    el<HTMLButtonElement>("importBtn").disabled = blocked || store.readOnly;
    if (store.room || blocked || !plan) return;
    void Promise.all([store.plans.all(), store.plans.legacy().catch(() => null)]).then(([entries, legacy]) => {
      if (id !== revision) return;
      // 目录查询可能晚于用户的选择返回。仅在切换方案或选项消失时重置。
      const chosen = active === plan.documentId ? select.value : "";
      select.replaceChildren();
      for (const item of entries) {
        const name = item.title + (item.envId === site.envId ? "" : " · 其他版本");
        select.add(new Option(name + " · " + item.documentId.slice(0, 5), item.documentId));
      }
      if (legacy) select.add(new Option("旧版本机方案 · 来源未知", "legacy"));
      active = plan.documentId;
      select.value = chosen || active;
      if (!select.value) select.value = active;
      selection();
    }).catch(error => { if (id === revision) hint.textContent = error.message; });
  }

  function selection() {
    const current = select.value === active;
    open.disabled = !select.value || current;
    open.textContent = select.value === "legacy" ? "预览迁移" : "打开";
    const count = store.localPlan?.unresolved?.length;
    hint.textContent = current
      ? count ? count + " 条未确认标记保留在导出文件中" : "自动保存在本机 · " + site.gameVersion
      : select.value === "legacy" ? "旧档会保留，确认后另存为新方案" : "不同版本的方案会先预览差异";
    el("downloadPlan").hidden = current;
  }

  async function selected() {
    const plan = select.value === "legacy" ? await store.plans.legacy() : await store.plans.read(select.value);
    if (!plan) throw new Error("未找到原方案");
    return plan;
  }

  function run(action: (signal: AbortSignal) => Promise<void>) {
    operation?.abort();
    const owner = operation = new AbortController();
    void action(owner.signal).catch(e => {
      if (!owner.signal.aborted) alert("方案操作失败 · " + e.message);
    }).finally(() => { if (operation === owner) operation = undefined; });
  }

  async function use(plan: PlanDocument, signal: AbortSignal, importing: boolean) {
    signal.throwIfAborted();
    let compatible = true;
    try { assertPlanCompatible(plan, site); } catch { compatible = false; }
    if (compatible && !importing) {
      await store.changeLocal(() => store.plans.open(plan.documentId, signal));
      return;
    }
    if (compatible && !plan.unresolved?.length) {
      const collisions = plan.marks.filter(m => store.marks.has(m.id)).length;
      const warning = collisions ? "其中 " + collisions + " 条同号标记将被覆盖。" : "";
      if (confirm("合并导入 " + plan.marks.length + " 条标记？" + warning)) store.mergePlan(plan);
      return;
    }
    if (store.room) throw new Error("此档需要另存为本机副本，请退出房间后导入");
    if (compatible) {
      if (confirm("此档含待确认条目，是否保留全部信息并另存副本？")) {
        await store.changeLocal(() => store.plans.createCopy(plan, undefined, signal));
      }
      return;
    }
    const { previewMigration } = await import("./plan-migration-ui");
    signal.throwIfAborted();
    const migrated = await previewMigration(plan, site, signal);
    if (!migrated || signal.aborted) return;
    const copy = { ...makePlan(site, migrated.marks), source: migrated.source, unresolved: migrated.unresolved };
    await store.changeLocal(() => store.plans.createCopy(copy, (plan.title || "导入方案") + " · 迁移副本", signal));
  }

  select.onchange = selection;
  open.onclick = () => {
    close();
    run(async signal => use(await selected(), signal, false));
  };
  el("downloadPlan").onclick = () => run(async signal => {
    const plan = await selected();
    if (!signal.aborted) download(serializePlan(plan));
  });
  el("copyPlan").onclick = () => {
    const name = prompt("为当前部署的副本命名", (store.localPlan?.title || "本机方案") + " 副本")?.trim();
    if (!name) return;
    close();
    run(async signal => {
      const snapshot = parsePlan(store.exportJSON());
      await store.changeLocal(() => store.plans.createCopy(snapshot, name.slice(0, 48), signal));
    });
  };
  el("exportBtn").onclick = () => {
    if (replaying() && !recoverNotes()) return;
    close();
    run(async () => download(recoverNotes() ? store.exportAnnotations() : store.exportJSON()));
  };
  el("importBtn").onclick = () => {
    if (replaying() || store.readOnly) return;
    close();
    input.click();
  };
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = "";
    if (!file || replaying() || store.readOnly) return;
    run(async signal => use(parsePlan(await file.text()), signal, true));
  };
  store.onDocChange(() => { operation?.abort(); refresh(); });
  store.onStatus(refresh);
  el("planBtn").addEventListener("click", refresh);
  refresh();

  return {
    refresh,
    cancel() { operation?.abort(); },
    offerLegacy() {
      const local = store.localPlan;
      if (!local || store.room || replaying() || operation) return;
      run(async signal => {
        const plan = await store.plans.takeLegacyOffer(local.documentId);
        if (plan && !signal.aborted && !store.room && !replaying() && store.localPlan === local) {
          await use(plan, signal, false);
        }
      });
    },
  };
}
