import type { Environment } from "./environment";
import { recoverLocalDraft, supportsLocalRecovery } from "./legacy-plan";
import type { MapPackLibrary } from "./map-pack";
import type { Store } from "./store";
import { assertPlanCompatible, makePlan, parsePlan, parsePlanImport, serializePlan, type PlanDocument } from "./plan-document";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function download(text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  link.download = "断箭沙盘-" + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "") + ".json";
  link.click();
  URL.revokeObjectURL(link.href);
}

export function setupPlans(store: Store, site: Environment, replaying: () => boolean, close: () => void,
  mapPacks: MapPackLibrary) {
  const input = el<HTMLInputElement>("importFile");
  const select = el<HTMLSelectElement>("planSelect");
  const open = el<HTMLButtonElement>("openPlan");
  const hint = el("planHint");
  const pending = el<HTMLDetailsElement>("planPending");
  const notice = el("legacyNotice");
  const result = el("planImportResult");
  const action = notice.querySelector<HTMLButtonElement>(".primary")!;
  const quick = supportsLocalRecovery(site);
  let ready = false;
  let dismissed = false;
  let timer: number | undefined;
  let resultTimer: number | undefined;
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
  function dismiss() {
    dismissed = true;
    notice.hidden = true;
    clearTimeout(timer);
  }
  function clearResult() {
    clearTimeout(resultTimer);
    result.hidden = true;
  }
  function report(title: string, counts: ReturnType<Store["mergePlan"]>, pending = 0) {
    clearResult();
    const { added, overwritten, skipped } = counts;
    result.textContent = title + " · 新增 " + added + " · 覆盖 " + overwritten + " · 跳过 " + skipped
      + (pending ? " · 待核对 " + pending : "");
    result.hidden = false;
    resultTimer = window.setTimeout(clearResult, 6500);
  }
  notice.querySelector<HTMLButtonElement>(".icon")!.onclick = dismiss;
  function message(text: string, label = "", onClick: (() => void) | null = null) {
    clearTimeout(timer);
    notice.querySelector("span")!.textContent = text;
    action.hidden = !onClick;
    action.textContent = label;
    action.onclick = onClick;
    notice.hidden = false;
  }
  function showPending() {
    dismiss();
    if (el("planPanel").hidden) el("planBtn").click();
    if (active) select.value = active;
    selection();
    pending.open = true;
  }
  function recovered(plan: PlanDocument) {
    const n = plan.unresolved?.length;
    const text = "已恢复 " + plan.marks.length + " 条标注";
    if (n) message(text + "，另有 " + n + " 条待核对", "查看", showPending);
    else {
      message(text + "，旧方案已保留");
      timer = window.setTimeout(dismiss, 6500);
    }
  }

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
    if (store.room || blocked || !plan || !ready) {
      notice.hidden = true;
      return;
    }
    void Promise.all([store.plans.all(), store.plans.legacy().catch(() => undefined)]).then(([entries, legacy]) => {
      if (id !== revision) return;
      // 目录查询可能晚于用户的选择返回。仅在切换方案或选项消失时重置。
      const chosen = active === plan.documentId ? select.value : "";
      // 按创建顺序给同名方案编号。新增副本时，原方案的显示名保持不变。
      const counts = new Map<string, number>();
      const options = entries.reverse().map(item => {
        const name = item.title + (item.envId === site.envId ? "" : " · 其他版本");
        const n = (counts.get(name) ?? 0) + 1;
        counts.set(name, n);
        return new Option(n === 1 ? name : name + "（" + n + "）", item.documentId);
      });
      select.replaceChildren(...options.reverse());
      if (legacy) select.add(new Option("旧方案原件 · " + legacy.marks.length + " 条标注", "legacy"));
      active = plan.documentId;
      select.value = chosen || active;
      if (!select.value) select.value = active;
      selection();
      if (dismissed) return;
      if (plan.documentId === store.plans.restoredId) recovered(plan);
      else if (legacy === undefined) message("暂时无法读取旧方案，原件已保留", "重试", refresh);
      else if (legacy && plan.source?.documentId !== "local-default" && !entries.some(e => e.fromLegacy)) {
        const text = store.plans.recoveryFailed ? "未能恢复旧方案，原件已保留"
          : "旧方案里有 " + legacy.marks.length + " 条标注";
        message(text, quick ? "恢复为新方案" : "核对旧方案", () => restoreOriginal(quick));
      } else notice.hidden = true;
    }).catch(error => { if (id === revision) hint.textContent = error.message; });
  }

  function selection() {
    const current = select.value === active;
    open.disabled = !select.value || current;
    const legacy = select.value === "legacy";
    open.textContent = legacy ? (quick ? "恢复副本" : "手动核对") : "打开";
    el("manualPlan").hidden = !legacy || !quick;
    const items = store.localPlan?.unresolved ?? [];
    const count = items.length;
    pending.hidden = !current || !count;
    if (pending.hidden) pending.open = false;
    else {
      pending.querySelector("summary")!.textContent = count + " 条待核对";
      pending.querySelector("ol")!.replaceChildren(...items.map(({ mark, reason }) => {
        const row = document.createElement("li");
        const map = site.maps.find(m => m.slug === mark.map)?.nameZh ?? mapPacks.name(mark.map) ?? mark.map;
        const name = mark.label || (mark.unitId !== undefined ? site.catalog.unitDef(mark.unitId)?.name : undefined);
        row.textContent = [map, name, mark.pts[0].map(v => Math.round(v)).join(", "), reason].filter(Boolean).join(" · ");
        return row;
      }));
    }
    hint.textContent = current
      ? count ? "待核对的标注保存在方案内，暂未显示在地图上" : "自动保存在本机 · " + site.gameVersion
      : legacy ? "另存并打开副本，原件和当前方案都会保留" : "不同版本的方案会先预览差异";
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

  async function use(plan: PlanDocument, signal: AbortSignal, importing: boolean, skipped = 0) {
    signal.throwIfAborted();
    if (importing && !plan.marks.length && !plan.unresolved?.length) {
      report("没有可导入的标注", { added: 0, overwritten: 0, skipped });
      return;
    }
    const skipNote = skipped ? "\n将跳过 " + skipped + " 条格式有误的标注，原文件不变。" : "";
    let compatible = true;
    try { assertPlanCompatible(plan, site); } catch { compatible = false; }
    if (compatible && !importing) {
      await store.changeLocal(() => store.plans.open(plan.documentId, signal));
      return;
    }
    if (compatible && !plan.unresolved?.length) {
      const collisions = plan.marks.filter(m => store.marks.has(m.id)).length;
      const warning = collisions ? "\n其中 " + collisions + " 条将覆盖已有标注。" : "";
      if (confirm("合并导入 " + plan.marks.length + " 条标注？" + warning + skipNote)) {
        report("已合并", store.mergePlan(plan, skipped));
      }
      return;
    }
    if (store.room) throw new Error("此档需要另存为本机副本，请退出房间后导入");
    if (compatible) {
      if (confirm("此档含待确认条目，是否保留这些条目并另存副本？" + skipNote)) {
        await store.changeLocal(() => store.plans.createCopy(plan, undefined, signal));
        report("已另存副本", { added: plan.marks.length, overwritten: 0, skipped }, plan.unresolved?.length);
      }
      return;
    }
    const { previewMigration } = await import("./plan-migration-ui");
    signal.throwIfAborted();
    const migrated = await previewMigration(plan, site, mapPacks, signal, skipped);
    if (!migrated || signal.aborted) return;
    const copy = { ...makePlan(site, migrated.marks), source: migrated.source, unresolved: migrated.unresolved };
    await store.changeLocal(() => store.plans.createCopy(copy, (plan.title || "导入方案") + " · 迁移副本", signal));
    if (importing) report("已另存副本", { added: copy.marks.length, overwritten: 0, skipped }, copy.unresolved.length);
  }

  function restoreOriginal(automatic: boolean) {
    if (store.room || replaying()) return;
    close();
    run(async signal => {
      const original = await store.plans.legacy();
      signal.throwIfAborted();
      if (!original) return refresh();
      if (!automatic) return use(original, signal, false);
      message("正在核对旧方案…");
      try {
        const copy = await recoverLocalDraft(original, site, signal);
        if (!copy.marks.length) {
          message("旧标注需要手动核对，原件已保留", "查看", () => restoreOriginal(false));
          return;
        }
        await store.changeLocal(async () => {
          const handle = await store.plans.createCopy(copy, "旧方案副本", signal);
          store.plans.restoredId = handle.plan.documentId;
          return handle;
        });
        dismissed = false;
      } catch {
        if (!signal.aborted) message("恢复失败，旧方案和当前方案都已保留", "重试", () => restoreOriginal(true));
      }
    });
  }

  select.onchange = selection;
  el("manualPlan").onclick = () => restoreOriginal(false);
  open.onclick = () => {
    if (select.value === "legacy") return restoreOriginal(quick);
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
    clearResult();
    run(async signal => {
      const { plan, skipped } = parsePlanImport(await file.text());
      await use(plan, signal, true, skipped);
    });
  };
  store.onDocChange(() => { operation?.abort(); clearResult(); refresh(); });
  store.onStatus(refresh);
  el("planBtn").addEventListener("click", refresh);
  refresh();

  return {
    refresh,
    cancel() { operation?.abort(); },
    ready() { ready = true; refresh(); },
  };
}
