import { element as $ } from "./shell-ui";
import type { MapEntry } from "./maps.ts";
import "./map-pack.css";

const importOption = "@import", manageOption = "@manage";

export function setupMapPackUI(onFile: (file: File) => void, remove: (slug: string) => Promise<void>) {
  const selector = $<HTMLSelectElement>("mapSel");
  const picker = $<HTMLInputElement>("mapPackFile");
  const group = document.createElement("optgroup");
  group.label = "本机地图";
  const dialog = $<HTMLDialogElement>("mapPackDialog");
  const content = $("mapPackRows");
  const title = $("mapPackTitle");
  const hint = $("mapPackHint");
  const confirm = $<HTMLButtonElement>("mapPackConfirm");
  const cancel = $<HTMLButtonElement>("mapPackClose");
  const status = $("mapPackStatus");
  let timer: number | undefined;
  let entries: readonly MapEntry[] = [];

  picker.onchange = () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (file) onFile(file);
  };

  function message(text: string) {
    window.clearTimeout(timer);
    status.textContent = text;
    status.hidden = !text;
    if (text) timer = window.setTimeout(() => { status.hidden = true; }, 6500);
  }

  function refresh(maps: readonly MapEntry[], selected: string) {
    entries = maps;
    group.replaceChildren();
    for (const map of entries) {
      const suffix = entries.some(m => m !== map && m.nameZh === map.nameZh) ? " · " + map.slug.slice(5, 11) : "";
      group.append(new Option(map.nameZh + suffix, map.slug));
    }
    group.append(new Option("导入地图包…", importOption));
    if (entries.length) group.append(new Option("管理本机地图…", manageOption));
    if (!group.isConnected) selector.append(group);
    if (selected) selector.value = selected;
  }

  function manage() {
    title.textContent = "本机地图";
    hint.textContent = "移除后仍保留方案。重新导入同一张地图即可查看标注。";
    content.replaceChildren();
    cancel.textContent = "完成";
    confirm.hidden = true;
    for (const entry of entries) {
      const row = document.createElement("div");
      const name = document.createElement("span");
      name.textContent = entry.nameZh;
      const info = document.createElement("small");
      info.textContent = entry.size.map(m => m / 1000).join(" × ") + " km · " + entry.slug.slice(5, 11);
      name.append(info);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "danger";
      button.textContent = "移除";
      button.onclick = async () => {
        button.disabled = true;
        try {
          await remove(entry.slug);
          if (!dialog.open) return;
          if (!entries.length) dialog.close();
          else manage();
        } catch (error) {
          hint.textContent = (error as Error).message;
          button.disabled = false;
        }
      };
      row.append(name, button);
      content.append(row);
    }
    if (!dialog.open) dialog.showModal();
  }

  function choose(action: string) {
    if (action === importOption) picker.click();
    else if (action === manageOption) manage();
    else return false;
    return true;
  }

  function share(name: string) {
    title.textContent = "共享地图";
    hint.textContent = "将「" + name + "」上传到当前房间？所有成员将下载并打开这张地图。";
    content.replaceChildren();
    cancel.textContent = "取消";
    confirm.hidden = false;
    dialog.returnValue = "";
    dialog.showModal();
    return new Promise<boolean>(resolve => dialog.addEventListener("close",
      () => resolve(dialog.returnValue === "share"), { once: true }));
  }
  return { message, choose, refresh, share };
}
