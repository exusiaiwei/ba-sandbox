import type { Store } from "./store";
import type { EditorSession } from "./editor-session";
import type { ReplayPlayer } from "./replay-view";
import { closePopovers, element as $ } from "./shell-ui";

export function setupReplayFiles(store: Store, editor: EditorSession, replay: ReplayPlayer) {
  function inviteChanged() {
    const invite = store.invitation;
    const available = !!invite && invite.replayId !== store.shared?.replayId;
    $("roomReplay").hidden = !available;
    $("roomBtn").classList.toggle("invited", available);
    $("roomContext").textContent = store.shared ? "复盘成员 · 批注和进度同步" : "规划成员 · 共享标绘";
    if (invite) {
      $("roomReplayName").textContent = invite.fileName;
      $("roomReplayJoin").textContent = invite.unitsRevision ? "选表加入" : "加入复盘";
      $("roomReplayHint").hidden = !invite.unitsRevision;
      $("roomReplayHint").textContent = invite.unitsRevision ? "需本机单位表 " + invite.unitsRevision.slice(0, 8) : "";
    }
  }
  store.onInvitation(inviteChanged);
  $("roomReplayJoin").onclick = () => {
    const invite = store.invitation;
    if (!invite) return;
    if (editor.privateReplay && !confirm("加入共享复盘将清除本机临时批注。继续？")) return;
    closePopovers();
    if (!invite.unitsRevision) return void replay.joinShared();
    const picker = $<HTMLInputElement>("joinUnitFile");
    const owner = store.room;
    picker.value = "";
    picker.onchange = () => {
      const file = picker.files?.[0];
      picker.value = "";
      if (file && store.room === owner && store.invitation?.replayId === invite.replayId) void replay.joinShared(file);
    };
    picker.click();
  };
  // ---------- 回放加载与拖拽投放 ----------
  const replayScope = $<HTMLDialogElement>("replayScope");
  function chooseReplay(files: FileList) {
    if (!files.length || replayScope.open) return;
    const list = Array.from(files);
    const archives = list.filter(f => /\.zip$/i.test(f.name));
    const tables = list.filter(f => /\.json$/i.test(f.name));
    if (archives.length !== 1 || tables.length > 1 || list.length !== 1 + tables.length) {
      alert("请选择一份 .replay.zip 录像，可同时选择一份 units.json 供本机复盘使用。");
      return;
    }
    const [file] = archives;
    if (tables.length) return void replay.loadFile(file, "private", tables[0]);
    const room = store.room;
    if (!room) return void replay.loadFile(file);
    const unitPicker = $<HTMLInputElement>("shareUnitFile");
    unitPicker.value = "";
    $("shareWithTable").onclick = () => unitPicker.click();
    unitPicker.onchange = () => {
      if (unitPicker.files?.length && replayScope.open) replayScope.close("reference");
    };
    replayScope.returnValue = "";
    replayScope.onclose = () => {
      replayScope.onclose = null;
      if (store.room !== room) return;
      const scope = replayScope.returnValue;
      const table = unitPicker.files?.[0];
      unitPicker.value = "";
      if (scope === "reference" && table) void replay.loadFile(file, scope, table);
      if (scope === "private" || scope === "room") void replay.loadFile(file, scope);
    };
    replayScope.showModal();
  }
  $("replayBtn").onclick = () => {
    closePopovers();
    $("replayFile").click();
  };
  $<HTMLInputElement>("replayFile").onchange = (e) => {
    const files = (e.target as HTMLInputElement).files;
    if (files) chooseReplay(files);
    (e.target as HTMLInputElement).value = "";
  };
  let dragDepth = 0;
  addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dragDepth++;
    $("dropOverlay").hidden = false;
  });
  addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  addEventListener("dragleave", () => {
    if (dragDepth <= 0) return;
    dragDepth--;
    if (dragDepth === 0) $("dropOverlay").hidden = true;
  });
  addEventListener("drop", (e) => {
    dragDepth = 0;
    $("dropOverlay").hidden = true;
    const files = e.dataTransfer?.files;
    if (!files || !files.length) return;
    e.preventDefault();
    chooseReplay(files);
  });

}
