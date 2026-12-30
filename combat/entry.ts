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
  box.className = "room-drill";
  box.innerHTML = `<div><b>多人推演</b><small></small></div>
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
  const local = roomAction("roomDrillCreate"), joined = roomAction("roomDrillAction");
  const carry = $<HTMLInputElement>("roomCarry");
  local.button.textContent = "建房推演";
  $("roomLocal").prepend(local.box);
  $("roomIn").querySelector(".lecture-box")!.before(joined.box);

  let channel = store.table?.battle;
  let detach: (() => void) | undefined;
  let mounting = false, retry = 0, failed = "";
  let checkPreview: (() => void) | undefined;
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
    const units = store.forMap(map()).filter(m => m.type === "unit");
    const count = units.length ? "蓝 " + units.filter(m => m.color === "own").length +
      " · 红 " + units.filter(m => m.color === "enemy").length : "空沙盘";
    local.hint.textContent = carry.checked ? count + " · 带上当前标注" : "从空沙盘开始";
    local.button.disabled = busy || !board.local;
    joined.hint.textContent = battle ? "正在跟随房间" : store.lecturer !== null ? "请先结束讲解" : count + " · 全房一起推演";
    joined.button.textContent = battle ? "同步中" : "开始推演";
    joined.button.disabled = busy || !!battle || !board.roomReady(map());
  }

  function report(e: unknown) {
    closePopovers();
    const note = $("planImportResult");
    note.textContent = e instanceof Error ? e.message : "推演未能启动";
    note.hidden = false;
    clearTimeout(messageTimer);
    messageTimer = window.setTimeout(() => { note.hidden = true; }, 5000);
  }

  // 房间是唯一的入口。推演状态、地图和协作文档可能以任意顺序到达。
  async function follow() {
    const table = channel, state = table?.state;
    if (!table || !state || mounting || inPreview() || state.id === failed) return;
    if (!board.roomReady(state.map) || state.map !== map()) {
      if (!retry) retry = window.setTimeout(() => { retry = 0; sync(); }, 350);
      return;
    }
    const current = () => store.table?.battle === table && table.state?.id === state.id && map() === state.map;
    mounting = true;
    try {
      const { enter } = await import("./start");
      if (current() && !inPreview() && board.roomReady(state.map)) {
        await enter(board, { channel: table, room, current, isHost: state.isHost,
          readOnly: store.readOnly, onExit(fn) { checkPreview = fn; } });
      }
    } catch (e) {
      if (current()) {
        failed = state.id;
        report(e);
        if (state.isHost) await table.leave().catch(report);
      }
    } finally { mounting = false; sync(); }
  }

  function sync() {
    if (channel !== store.table?.battle) {
      detach?.();
      detach = undefined;
      channel = store.table?.battle;
    }
    if (!detach && channel) detach = channel.subscribe(sync);
    wake?.();
    const inRoom = !!store.room, battle = channel?.state;
    checkPreview?.();
    if (!battle) failed = "";
    const retrying = battle && failed === battle.id;
    const label = !inRoom ? "战斗模拟" : !battle ? "开始推演" : retrying ? "重新同步" : "同步推演";
    button.hidden = replay.active || !!store.shared || (inRoom && (!channel?.supported || (!battle && (store.readOnly || store.lecturer !== null))));
    button.disabled = busy || (inRoom && (battle ? !retrying : !board.roomReady(map())));
    button.title = !inRoom ? "单人推演 · 在房间中可一起推演" : battle ? "跟随房间推演" : "从当前沙盘开始，全房一起推演";
    button.setAttribute("aria-label", label);
    button.querySelector("span")!.textContent = label;
    updatePanel();
    if (battle) void follow();
  }

  // 建房握手与桌面完成首张地图同步是两件事。只接着进入这一次新建的私密房间。
  function waitForRoom(key: string, slug: string) {
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: string) => {
        clearTimeout(timeout);
        wake = undefined;
        if (error) reject(Error(error)); else resolve();
      };
      const timeout = setTimeout(() => finish("房间仍在同步，稍后可点「开始推演」"), 10000);
      wake = () => {
        const table = store.table, active = table?.activity;
        if (store.room?.key !== key || map() !== slug || active?.replay || (active?.map && active.map !== slug))
          return finish("房间已切换，请重新发起");
        if (table?.ready && !table.battle.supported) return finish("此房间暂不支持推演");
        if (active?.map && table?.ready && store.roomProvider?.synced) finish();
      };
      wake();
    });
  }

  async function launch(createRoom = false) {
    if (inPreview() || busy || button.hidden || button.disabled) return;
    if (createRoom && (store.room || local.button.disabled || !board.local || packRevision(map()))) return;
    busy = true;
    sync();
    try {
      if (createRoom) {
        const slug = map();
        const key = await room.create(carry.checked);
        if (!key) return;
        await waitForRoom(key, slug);
        if (store.room?.key !== key || channel?.state) return;
      }
      if (store.room) {
        if (channel?.state) failed = "";
        else if (channel?.supported && board.roomReady(map())) await channel.start(room.name, map());
      } else if (!createRoom && board.local) {
        const current = board.capture();
        const { enter } = await import("./start");
        if (current() && board.local) await enter(board);
      }
    } catch (e) { report(e); } finally { busy = false; sync(); }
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
  return sync;
}
