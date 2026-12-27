import { bindLocalUnits, type Environment } from "./environment";
import type { ReplayBinding } from "./replay-binding";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export async function readUnitTable(file: File, site: Environment, signal: AbortSignal) {
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  return bindLocalUnits(site, data, signal);
}

/** 只持有本次复盘最近一次成功载入的本机表。选文件失败或取消时保持原场景。 */
export class ReplayCatalogUI {
  private request?: AbortController;
  private local?: Environment;

  constructor(private site: () => Environment, private apply: (next: Environment) => void) {
    const input = el<HTMLInputElement>("rpUnitFile");
    el("rpPickTable").onclick = () => input.click();
    input.onchange = () => {
      const file = input.files?.[0];
      input.value = "";
      if (file) void this.choose(file);
    };
    el("rpUseSite").onclick = () => void this.choose(this.site());
    el("rpUseLocal").onclick = () => { if (this.local) void this.choose(this.local); };
    el("rpCancelTable").onclick = () => this.cancel();
  }

  cancel() {
    this.request?.abort();
    this.request = undefined;
    el("rpCancelTable").hidden = true;
    el("rpTableError").textContent = "";
  }

  clear() {
    this.cancel();
    this.local = undefined;
    el<HTMLDetailsElement>("rpEnvironment").open = false;
  }

  private async choose(source: File | Environment) {
    this.cancel();
    const request = this.request = new AbortController();
    const { signal } = request;
    el("rpCancelTable").hidden = false;
    try {
      const env = source instanceof File ? await readUnitTable(source, this.site(), signal) : source;
      signal.throwIfAborted();
      this.apply(env);
    } catch (error) {
      if (!signal.aborted) el("rpTableError").textContent = (error as Error).message;
    } finally {
      if (this.request === request) {
        this.request = undefined;
        el("rpCancelTable").hidden = true;
      }
    }
  }

  show({ environment: env, parsed, raw, map, missingUnits, unmatchedLoadouts }: ReplayBinding) {
    const local = env.source === "local";
    if (local && raw) this.local = env;
    const version = env.gameVersion || "版本未知";
    const recorded = parsed.header.clientVersion;
    const mismatch = recorded && recorded !== env.gameVersion;
    const label = el("rpTableName");
    label.textContent = (local ? "本机 " : "站点 ") + version;
    el("rpRecorded").textContent = "录像 " + (recorded || "版本未知");
    el("rpRecorded").classList.toggle("warn", !!mismatch);
    const revisions = el("rpRevisions");
    revisions.textContent = `单位 ${env.unitsRevision.slice(0, 8)} · 地图 ${env.mapRevisions[map.slug].slice(0, 8)} · 规则 ${env.rulesRevision.slice(0, 8)}`;
    revisions.title = [env.envId, env.replayEnvId, map.slug, env.mapRevisions[map.slug], env.unitsRevision, env.rulesId, env.rulesRevision, env.decoderId, env.decoderRevision].join("\n");
    const notes = [];
    if (local) notes.push(`本机表含 ${env.catalog.units.length} 个单位，地图和规则沿用站点版本。`);
    if (mismatch || !recorded || !env.gameVersion) notes.push("版本未核实，视野与战报推算仅供参考。");
    if (local && !Object.keys(env.catalog.replaySmokeAmmo(recorded)).length) notes.push("此表缺少炮击烟幕数据，无法按弹种推算烟幕。");
    if (missingUnits) notes.push(`${missingUnits} 种单位在表中缺失。`);
    if (unmatchedLoadouts) notes.push(`${unmatchedLoadouts} 个单位的部分挂载无法核对。`);
    el("rpEnvironment").hidden = !raw && !notes.length;
    el("rpRevisions").hidden = !raw;
    el("rpTableNote").textContent = notes.join("");
    el("rpTableControls").hidden = !raw;
    el("rpUseSite").hidden = !this.local;
    el("rpUseLocal").hidden = !this.local;
    el<HTMLButtonElement>("rpUseSite").disabled = !local;
    el<HTMLButtonElement>("rpUseLocal").disabled = local;
    el("rpPickTable").textContent = this.local ? "换文件" : "选择本机 units.json";
  }
}
