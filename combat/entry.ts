import type { localBoard } from "../src/main";
import type { Room } from "../src/room";
import type { Store } from "../src/store";
import type { ReplayPlayer } from "../src/replay-view";
import { packRevision } from "../src/map-pack-id";
import { closePopovers, element as $ } from "../src/shell-ui";
import { orderIconSvg } from "../src/game-icons";
import "./entry.css";

type Board = NonNullable<typeof localBoard>;

function roomAction(id: string) {
  const box = document.createElement("div");
  box.className = "room-duel";
  box.innerHTML = `<div><b>双人对战</b><small></small></div>
    <button type="button" class="primary" id="${id}"></button>`;
  return { box, button: box.querySelector("button")!, hint: box.querySelector("small")! };
}

export function setupCombat(board: Board, store: Store, room: Room, replay: ReplayPlayer,
  map: () => string, inPreview: () => boolean) {
  const button = document.createElement("button");
  button.type = "button";
  button.id = "combatEntry";
  button.className = "pill-btn";
  button.innerHTML = orderIconSvg("attack", 16) + "<span></span>";
  $("replayBtn").after(button);
  const local = roomAction("roomDuelCreate"), joined = roomAction("roomDuelAction");
  const carry = $<HTMLInputElement>("roomCarry");
  local.button.textContent = "开私密对战";
  $("roomLocal").prepend(local.box);
  $("roomIn").querySelector(".lecture-box")!.before(joined.box);

  let channel = store.table?.battle;
  let detach: (() => void) | undefined;
  let refresh: (() => void) | undefined;
  let busy = false;
  let messageTimer = 0;
  let wake: (() => void) | undefined;

  function updatePanel() {
    if ($("roomPanel").hidden) return;
    const battle = channel?.state;
    const hidden = replay.active || replay.loading || !!store.shared || inPreview();
    local.box.hidden = hidden || !!store.room || !!packRevision(map());
    joined.box.hidden = hidden || !store.room || !channel?.supported || store.readOnly;
    if (local.box.hidden && joined.box.hidden) return;
    if (battle) {
      joined.hint.textContent = battle.guest ? battle.host + " 对 " + battle.guest : battle.host + " 在等红方";
      joined.button.textContent = battle.guest ? "对战中" : "执红方加入";
      joined.button.disabled = busy || !!battle.guest || store.lecturer !== null;
      return;
    }
    const units = store.forMap(map()).filter(m => m.type === "unit");
    const a = units.filter(m => m.color === "own").length;
    const b = units.filter(m => m.color === "enemy").length;
    const why = store.lecturer !== null ? "请先结束讲解" :
      !a || !b ? "请先摆好红蓝双方单位" : a + b > 96 ? "最多 96 个单位" : "";
    const count = "蓝 " + a + "  ·  红 " + b;
    local.hint.textContent = !carry.checked ? "需勾选带上当前地图标注" : why || count + "  ·  带上当前标注";
    local.button.disabled = busy || !!why || !carry.checked || !board.local;
    joined.hint.textContent = why || count + "  ·  你执蓝方";
    joined.button.textContent = "执蓝方发起";
    joined.button.disabled = busy || !!why;
  }

  function sync() {
    if (channel !== store.table?.battle) {
      detach?.();
      detach = undefined;
      channel = store.table?.battle;
    }
    if (!detach && channel) detach = channel.subscribe(sync);
    refresh?.();
    wake?.();
    const inRoom = !!store.room, battle = channel?.state;
    const label = !inRoom ? "战斗模拟" : !battle ? "发起对战" : battle.guest ? "对战中" : "加入对战";
    button.hidden = replay.active || !!store.shared || (inRoom && (!channel?.supported || store.readOnly || store.lecturer !== null));
    button.disabled = busy || (inRoom && !!battle?.guest);
    button.title = !inRoom ? "单机推演 · 双人对战可在房间里发起" : !battle ? "用当前部署对战，你执蓝方" :
      battle.guest ? battle.host + " 和 " + battle.guest + " 正在对战" : battle.host + " 已开局，点击执红方";
    button.setAttribute("aria-label", label);
    button.querySelector("span")!.textContent = label;
    button.classList.toggle("on", !!battle && !battle.guest);
    updatePanel();
  }

  // 建房握手与桌面完成首张地图同步是两件事。只接着进入这一次新建的私密房间。
  function waitForRoom(key: string, slug: string) {
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: string) => {
        clearTimeout(timeout);
        wake = undefined;
        if (error) reject(Error(error)); else resolve();
      };
      const timeout = setTimeout(() => finish("房间仍在同步，稍后可点「发起对战」"), 10000);
      wake = () => {
        const table = store.table, active = table?.activity;
        if (store.room?.key !== key || map() !== slug || active?.replay || (active?.map && active.map !== slug))
          return finish("房间已切换，请重新发起");
        if (table?.ready && !table.battle.supported) return finish("此房间暂不支持对战");
        if (active?.map && table?.ready && store.roomProvider?.synced) finish();
      };
      wake();
    });
  }

  async function launch(createRoom = false) {
    if (inPreview() || busy || button.hidden || button.disabled) return;
    if (createRoom && (store.room || local.button.disabled || !carry.checked || !board.local || packRevision(map()))) return;
    busy = true;
    sync();
    try {
      if (createRoom) {
        const slug = map();
        const key = await room.create(true);
        if (!key) return;
        await waitForRoom(key, slug);
        if (store.room?.key !== key || channel?.state) return;
      }
      if (store.room) {
        const table = channel, prior = table?.state?.id;
        if (!table?.supported || table.state?.guest) return;
        const { enterRoom } = await import("./room-match");
        if (channel === table && !inPreview() && prior === table.state?.id)
          await enterRoom(board, table, room, () => store.table?.battle === table && !store.readOnly,
            f => { refresh = f; });
      } else if (!createRoom && board.local) {
        const current = board.capture();
        const { enter } = await import("./start");
        if (current() && board.local) await enter();
      }
    } catch (e) {
      closePopovers();
      const note = $("planImportResult");
      note.textContent = e instanceof Error ? e.message : "启动对战失败";
      note.hidden = false;
      clearTimeout(messageTimer);
      messageTimer = window.setTimeout(() => { note.hidden = true; }, 4000);
    } finally { busy = false; sync(); }
  }

  store.onRoomChange(sync);
  store.onLecture(sync);
  store.onStatus(sync);
  store.onActivity(sync);
  board.onSwitch(sync);
  board.onChange(updatePanel);
  $("roomBtn").addEventListener("click", updatePanel);
  carry.addEventListener("change", updatePanel);
  button.onclick = joined.button.onclick = () => void launch();
  local.button.onclick = () => void launch(true);
  sync();
}
