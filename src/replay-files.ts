import { catalogLab } from "./replay-catalog-ui";
import { battleStage } from "./room-battle";
import type { Store } from "./store";
import type { ReplayPlayer } from "./replay-view";
import { closePopovers, element as $ } from "./shell-ui";

export function setupReplayFiles(store: Store, replay: ReplayPlayer, onMapPack?: (file: File) => void) {
  const picker = $<HTMLInputElement>("replayFile");
  function describe() {
    const shared = !!store.room;
    const replacing = !!store.table?.activity?.replay;
    const battle = store.table?.battle?.state;
    const action = replacing ? "为全房更换录像" : shared ? "全房一起看录像" : "在本机打开录像";
    picker.accept = shared || !catalogLab ? ".zip,.replay.zip" : ".zip,.replay.zip,.json";
    picker.multiple = !!catalogLab && !shared;
    $("replayBtn").querySelector("span")!.textContent = replacing ? "换录像" : shared ? "全房复盘" : "回放";
    $("replayBtn").title = action + "（.replay.zip）" + (battle ? "，将结束当前对战" : "");
    $("roomContext").textContent = replacing ? "一起复盘" : battle ? battleStage(battle) : "一起规划";
    $("dropTitle").textContent = onMapPack ? "松开以打开录像或导入地图包" : "松开即可" + action;
    $("dropHint").textContent = shared ? (replacing ? "新录像会替换当前复盘" : battle ? "全房复盘会结束当前对战" : "录像会全房播放") + (onMapPack ? " · 地图包只保存到本机" : "") : "文件仅在本机读取";
  }
  describe();
  store.onActivity(describe);
  let detach: (() => void) | undefined;
  store.onRoomChange(() => {
    detach?.();
    detach = store.table?.battle?.subscribe(describe);
  });
  function chooseReplay(files: FileList) {
    if (!files.length) return;
    const list = Array.from(files);
    const archives = list.filter(f => /\.zip$/i.test(f.name));
    const tables = list.filter(f => /\.json$/i.test(f.name));
    if (archives.length !== 1 || tables.length > (store.room || !catalogLab ? 0 : 1) || list.length !== 1 + tables.length) {
      return replay.roomError("请选择一份 .replay.zip 录像");
    }
    if (store.room && replay.locked) {
      return replay.roomError(store.watchingLecture ? "讲解师正在控制沙盘" : "暂时无法更换录像");
    }
    void replay.loadFile(archives[0], tables[0]);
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
    if (onMapPack && files.length === 1 && /\.bamap$/i.test(files[0].name)) return onMapPack(files[0]);
    chooseReplay(files);
  });

}
