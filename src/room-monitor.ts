import { battleRole, battleRoles, battleStage } from "./room-battle";
import type { ReplayPlayer } from "./replay-view";
import type { Room } from "./room";
import type { Store } from "./store";
import type { View } from "./view";
import { element as $ } from "./shell-ui";
import { retryRoomMap, roomMapTransfer } from "./room-map-pack";
import "./room-monitor.css";

interface Health {
  revision?: number;
  phase: "ready" | "loading" | "connecting" | "download" | "decode" | "upload" | "error";
  percent?: number;
  latency?: number;
  samples: number[];
  fps?: number;
  hidden: boolean;
  drift?: number;
}

const phaseNames = {
  ready: "已同步", loading: "载入中", connecting: "连接中", download: "下载中",
  decode: "读录像", upload: "上传中", error: "未同步",
};

function node(tag: string, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function setupRoomMonitor(store: Store, room: Room, replay: ReplayPlayer, view: View, slug: () => string) {
  const button = $("memberBtn");
  const panel = $("memberPanel");
  const retry = $<HTMLButtonElement>("memberRetry");
  const end = $<HTMLButtonElement>("memberEnd");
  let frames = 0, last = performance.now(), fps: number | undefined;
  view.onFrame(() => { frames++; });

  function health(): Health {
    const table = store.table!;
    const scene = table.activity;
    const target = scene?.replay;
    const matched = scene?.map && (target ? store.shared?.replayId === target.replayId
      : !store.shared && slug() === scene.map);
    const mapTransfer = roomMapTransfer(store);
    const transfer = mapTransfer ?? replay.transfer;
    const phase = !table.ready || store.status !== "connected" ? "connecting"
      : transfer?.step ?? (matched ? "ready" : "loading");
    let drift;
    if (target && phase === "ready") {
      const timeline = store.replayState;
      const elapsed = timeline.get("playing") ? Math.max(0, Date.now() + table.offset - Number(timeline.get("updatedAt"))) : 0;
      const goal = Number(timeline.get("baseTMs")) + elapsed * Number(timeline.get("speed"));
      if (Number.isFinite(goal)) drift = Math.round(Math.abs(goal - replay.tMs) / 100) / 10;
    }
    return { phase, drift, revision: scene?.revision, percent: transfer?.percent,
      latency: table.latency, samples: [...table.samples], hidden: document.hidden, fps };
  }

  function render() {
    const aw = room.awareness;
    if (!aw || !store.table) return;
    const activity = store.table.activity;
    const recording = activity?.replay;
    const battle = store.table.battle?.state;
    panel.querySelector("footer")!.hidden = !!battle?.seat;
    const rows = document.createDocumentFragment(), dots = document.createDocumentFragment();
    let count = 0, synced = 0;
    for (const [id, state] of aw.getStates()) {
      if (typeof state.user?.name !== "string") continue;
      const self = id === aw.clientID;
      const role = battleRole(battle, self ? undefined : id);
      const data: Health | undefined = self ? health() : state.health;
      const phase = data && data.revision === activity?.revision && Object.hasOwn(phaseNames, data.phase)
        ? data.phase : "loading";
      const behind = phase === "ready" && Number(data?.drift) >= 1;
      const ok = phase === "ready" && !behind;
      if (ok) synced++;
      const dot = node("i");
      dot.title = state.user.name + (self ? "（我）" : "") + (role ? " · " + battleRoles[role] : "") + " · " + (behind ? "进度有偏差" : phaseNames[phase]);
      dot.className = ok ? "ready" : phase === "error" ? "error" : "waiting";
      if (++count <= 10) dots.append(dot);
      const row = node("div");
      row.className = "member-grid member-row";
      const name = node("div");
      const color = node("i");
      if (/^#[0-9a-f]{6}$/i.test(state.user.color)) color.style.background = state.user.color;
      name.append(color, node("span", state.user.name));
      if (self) name.append(node("small", "我"));
      if (id === store.lecturer) name.append(node("b", "讲解"));
      if (role) {
        const seat = node("b", battleRoles[role]);
        seat.dataset.seat = role;
        name.append(seat);
      }
      const status = node("span", behind ? "相差 " + data!.drift + "s" :
        phase === "download" && Number.isFinite(data?.percent) ? "下载 " + data!.percent + "%" : phaseNames[phase]);
      status.className = dot.className;
      if (phase === "download" && typeof data?.percent === "number") {
        status.style.setProperty("--progress", Math.max(0, Math.min(100, data.percent)) + "%");
        status.classList.add("downloading");
      }
      const history = node("div");
      history.className = "member-signal";
      history.title = "最近 30 秒的网络延迟";
      if (Array.isArray(data?.samples)) for (const value of data.samples.slice(-10)) {
        if (!Number.isFinite(value)) continue;
        const bar = node("i");
        bar.style.height = Math.min(15, 3 + Math.max(0, value) / 18) + "px";
        bar.className = value > 300 ? "error" : value > 180 ? "waiting" : "ready";
        history.append(bar);
      }
      const ms = data?.latency;
      const network = node("span", typeof ms === "number" ? ms + " ms" : "—");
      if (ms !== undefined && ms > 180) network.className = "waiting";
      const rate = data?.fps;
      const frame = node("span", !data ? "—" : data.hidden ? "后台" : rate === undefined ? "静止" : rate + " 帧");
      if (!data?.hidden && rate !== undefined && rate < 20) frame.className = "waiting";
      row.append(name, status, history, network, frame);
      rows.append(row);
    }
    $("memberList").replaceChildren(rows);
    $("memberDots").replaceChildren(dots);
    const stage = recording ? "复盘" : battle ? battleStage(battle) : "规划";
    $("memberCount").textContent = !store.table.ready ? "未连接" : stage + " · " + count + " 人";
    $("memberScene").textContent = stage + " · " + room.mapName(recording?.mapSlug ?? activity?.map ?? slug());
    $("memberScene").title = recording?.fileName ?? "";
    const you = battle?.seat ? "我方 " + battle.seat : "我在规划";
    $("memberSummary").textContent = !store.table.ready ? "等待连接"
      : battle && synced === count ? you : synced + " / " + count + " 已同步";
    const mapFailed = roomMapTransfer(store)?.step === "error";
    retry.hidden = !recording && !mapFailed;
    const mismatch = store.replayVersionMismatch;
    retry.textContent = mapFailed ? "重试地图" : mismatch ? "版本不同" : "重新同步";
    retry.disabled = !store.table.ready || (!mapFailed && (mismatch || !!(replay.transfer && replay.transfer.step !== "error")));
    end.hidden = !recording || store.watchingLecture || store.readOnly;
    end.disabled = !store.table.ready;
  }

  function sample() {
    const aw = room.awareness;
    if (!aw || !store.table) return;
    const now = performance.now(), elapsed = now - last;
    // 沙盘静止时按需绘制，不把空闲、后台限帧误报成卡顿。
    if (elapsed >= 900) {
      fps = document.hidden || (!replay.playing && frames < 10) ? undefined : Math.round(1000 * frames / elapsed);
      frames = 0;
      last = now;
    }
    const next = health();
    if (JSON.stringify(aw.getLocalState()?.health) !== JSON.stringify(next)) aw.setLocalStateField("health", next);
    render();
  }

  let timer: number | undefined;
  let detach: (() => void) | undefined;
  store.onRoomChange(() => {
    detach?.();
    detach = store.table?.battle?.subscribe(render);
    window.clearInterval(timer);
    button.hidden = panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (!store.room) return;
    button.hidden = false;
    frames = 0;
    last = performance.now();
    fps = undefined;
    sample();
    timer = window.setInterval(sample, 1000);
  });
  store.onActivity(sample);
  store.onLecture(render);
  store.onStatus(sample);
  document.addEventListener("visibilitychange", sample);
  button.addEventListener("click", sample);
  $("memberRoom").onclick = () => {
    if (!store.table?.battle?.state?.seat) $("roomBtn").click();
  };
  retry.onclick = () => {
    if (roomMapTransfer(store)?.step === "error") retryRoomMap(store);
    else void replay.followRoom(true);
  };
  end.onclick = () => void replay.endRoomReplay();
}
