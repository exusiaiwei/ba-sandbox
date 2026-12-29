import { bindLocalUnits, type Environment } from "./environment.ts";
import type { MapPackLibrary } from "./map-pack.ts";
import { checkMigrationPacks, previewPlan, type MigrationCopy, type MigrationDocument, type MigrationReport } from "./plan-migration.ts";
import "./plan-migration.css";

/** 本机预览。确认只返回副本内容，调用者决定何时写入与打开。 */
export async function previewMigration(doc: MigrationDocument, site: Environment, mapPacks: MapPackLibrary,
  signal: AbortSignal, skipped = 0): Promise<MigrationCopy | null> {
  const packs = await checkMigrationPacks(doc, site, mapPacks, signal);
  signal.throwIfAborted();
  const dialog = document.createElement("dialog");
  dialog.id = "planMigration";
  dialog.setAttribute("aria-labelledby", "migrationHeading");
  dialog.innerHTML = `
    <header><h2 id="migrationHeading">复制到当前版本</h2><small></small></header>
    <div class="pm-body">
      <div class="pm-options">
        <label><input type="radio" name="mode" value="defaults" checked>采用新版默认配置</label>
        <label><input type="radio" name="mode" value="preserve">保留原配装</label>
      </div>
      <p class="pm-policy"></p>
      <div class="pm-source">
        <span></span>
        <button type="button" class="pm-site">使用当前版本</button>
        <button type="button" class="pm-file">载入旧版单位数据</button>
        <input type="file" accept=".json,application/json" hidden>
      </div>
      <p class="pm-error" role="alert"></p>
      <label class="pm-coords chk"><input type="checkbox">在当前地图上沿用旧坐标。驻楼位置和路线另行核对。</label>
      <div class="pm-list"></div>
      <p class="pm-note"></p>
    </div>
    <footer><span aria-live="polite"></span><button type="button" class="pm-cancel" autofocus>取消</button>
      <button type="button" class="pm-save">另存副本</button></footer>`;
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const file = el<HTMLInputElement>('[type="file"]');
  const save = el<HTMLButtonElement>(".pm-save");
  const source = el(".pm-source");
  const error = el(".pm-error");
  const list = el(".pm-list");
  const revision = doc.unitsRevision ?? (doc.envId === site.envId ? site.unitsRevision : undefined);
  const known = revision === site.unitsRevision;
  const hasUnits = doc.marks.some(m => m.type === "unit");
  const maps = new Map(site.maps.map(m => [m.slug, m.nameZh]));
  for (const [slug, name] of packs.names) maps.set(slug, name);
  let table = known ? site : undefined;
  let report: MigrationReport;
  let pending: AbortController | undefined;
  el("header small").textContent = "游戏 " + site.gameVersion;
  el(".pm-coords").hidden = !doc.marks.some(m => !doc.mapRevisions[m.map] && maps.has(m.map));
  source.hidden = known || !hasUnits;
  el(".pm-site").hidden = !!revision;
  el(".pm-options").hidden = !hasUnits;

  function render() {
    const preserve = el<HTMLInputElement>('[value="preserve"]').checked;
    el(".pm-policy").textContent = !hasUnits ? "" : preserve
      ? "优先保留原武器和能力，无法唯一对应的配装会单独保留。"
      : "未改装的槽位使用新版默认值，手动选择的挂载仍逐项核对。";
    const description = el(".pm-source span");
    description.textContent = table
      ? (table === site ? "按当前版本核对" : "已载入旧版数据") + (table.gameVersion ? " · " + table.gameVersion : "")
      : revision ? "需要这份方案原来使用的单位数据" : "旧方案没有记录游戏版本";
    report = previewPlan(doc, site, {
      mode: preserve ? "preserve" : "defaults", source: table, packs,
      trustLegacyCoordinates: el<HTMLInputElement>('[type="checkbox"]').checked,
    });
    list.replaceChildren();
    for (const [status, title] of [["unresolved", "待核对"], ["changed", "有变化"], ["same", "可直接复制"]] as const) {
      const rows = report.rows.filter(r => r.status === status);
      if (!rows.length) continue;
      const group = document.createElement("details");
      group.open = status !== "same";
      group.className = "pm-" + status;
      const summary = document.createElement("summary");
      summary.textContent = title + " · " + rows.length;
      group.append(summary);
      const counts = new Map<string, number>();
      for (const row of rows) {
        const label = (maps.get(row.map) ?? row.map) + " / " + row.label;
        const key = label + "\n" + row.detail;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      for (const [key, count] of counts) {
        const p = document.createElement("p");
        const label = document.createElement("strong");
        const index = key.indexOf("\n");
        label.textContent = key.slice(0, index) + (count > 1 ? " ×" + count : "");
        p.append(label, key.slice(index + 1));
        group.append(p);
      }
      list.append(group);
    }
    const n = report.unresolved.length;
    el(".pm-note").textContent = !report.marks.length
      ? "暂无可复制的标记。请核对上方信息。"
      : n ? n + " 条未确认记录随副本保存，不会放上地图。" + (doc.unresolved?.length ? "含之前保留的 " + doc.unresolved.length + " 条。" : "")
        : "保留原方案。新副本仅保存在本机。";
    if (skipped) el(".pm-note").textContent += " 将跳过 " + skipped + " 条格式有误的标注，原文件不变。";
    el("footer span").textContent = "复制 " + report.marks.length + " 条";
    save.disabled = !!pending || !!error.textContent || !report.marks.length;
  }

  return new Promise(resolve => {
    const abort = () => finish(null);
    const finish = (result: MigrationCopy | null) => {
      pending?.abort();
      signal.removeEventListener("abort", abort);
      dialog.close();
      dialog.remove();
      resolve(result);
    };
    dialog.onkeydown = e => e.stopPropagation();
    dialog.oncancel = e => { e.preventDefault(); abort(); };
    el(".pm-cancel").onclick = abort;
    save.onclick = () => {
      if (!save.disabled) finish({ marks: report.marks, source: report.source, unresolved: report.unresolved });
    };
    for (const control of dialog.querySelectorAll<HTMLInputElement>('input:not([type="file"])')) control.onchange = render;
    el(".pm-site").onclick = () => {
      pending?.abort();
      pending = undefined;
      table = site;
      error.textContent = "";
      render();
    };
    el(".pm-file").onclick = () => file.click();
    file.onchange = async () => {
      const selected = file.files?.[0];
      file.value = "";
      if (!selected) return;
      pending?.abort();
      const request = pending = new AbortController();
      // 换文件期间或校验失败时，不把上次成功读取的表显示成新结果。
      table = undefined;
      error.textContent = "正在读取旧版数据…";
      render();
      try {
        const next = await bindLocalUnits(site, await selected.arrayBuffer(), request.signal);
        request.signal.throwIfAborted();
        if (revision && revision !== next.unitsRevision) throw new Error("这份数据与旧方案不匹配，请选择当时使用的文件。");
        table = next;
        error.textContent = "";
      } catch (e) {
        if (!request.signal.aborted) error.textContent = (e as Error).message;
      } finally {
        if (!request.signal.aborted) {
          pending = undefined;
          render();
        }
      }
    };
    render();
    document.body.append(dialog);
    dialog.showModal();
    signal.addEventListener("abort", abort, { once: true });
  });
}
