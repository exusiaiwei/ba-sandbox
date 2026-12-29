import { hasCustomMods, type UnitDef } from "./units";
import type { Mark } from "./scene-contract.ts";

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// The board and the drill edit the same slot IDs. The caller owns persistence.
export function modFields(base: UnitDef, mods: Mark["mods"]) {
  const modded = hasCustomMods(base, mods);
  return base.mods?.length
    ? `<div class="uc-mods">
        <div class="uc-mod-head">
          <span>改装配置</span>
          ${modded ? `<button type="button" class="uc-mod-reset" data-act="resetMods">重置</button>` : ""}
        </div>
        ${base.mods.map((mod) => {
          const curOpt = mods?.[mod.id] ?? mod.def;
          const changed = curOpt !== mod.def;
          const optsHtml = mod.opts
            .map((o) => `<option value="${o.id}"${o.id === curOpt ? " selected" : ""}>${esc(o.n)}${o.c > 0 ? ` (+${o.c})` : ""}</option>`)
            .join("");
          return `<label class="uc-mod-row"><span>${esc(mod.slot)}</span><select data-mod="${mod.id}" class="${changed ? "changed" : ""}">${optsHtml}</select></label>`;
        }).join("")}
      </div>`
    : "";
}

export function bindModFields(card: HTMLElement, base: UnitDef, mods: Mark["mods"],
  change: (mods: Mark["mods"]) => void) {
  card.querySelector<HTMLButtonElement>('[data-act="resetMods"]')?.addEventListener("click", () => {
    change(undefined);
  });
  card.querySelectorAll<HTMLSelectElement>("select[data-mod]").forEach((sel) => {
    sel.addEventListener("change", () => {
      const modId = Number(sel.dataset.mod);
      const optId = Number(sel.value);
      const modDef = base.mods?.find((x) => x.id === modId);
      const next: Record<number, number> = { ...(mods ?? {}) };
      if (modDef && optId === modDef.def) delete next[modId];
      else next[modId] = optId;
      change(Object.keys(next).length ? next : undefined);
    });
  });
}
