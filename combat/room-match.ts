import type { localBoard } from "../src/main";
import type { Room } from "../src/room";
import type { RoomBattle } from "../src/room-battle";
import { hasPopover } from "../src/shell-ui";
import { bindClock, clockControls, glyph, retreat } from "./play-controls";
import { createSeat } from "./room-player";
import { createRoomView } from "./room-view";
import { bindCombat } from "./binding";
import { fetchCardBytes } from "./card-source";
import { supplyOrders } from "./room-supply";
import { openHost } from "./host";
import type { Frame, Side } from "./room-contract";
import "./style.css";
import "./room-match.css";

type Board = NonNullable<typeof localBoard>;
type Host = Awaited<ReturnType<typeof openHost>>;
let draw: (() => void) | undefined, registered = false;

export async function enterRoom(board: Board, channel: RoomBattle, room: Room, current: () => boolean,
  listen: (f?: () => void) => void) {
  if (!registered) {
    board.view.onFrame(() => draw?.());
    registered = true;
  }
  const offer = channel.state;
  const side: Side = offer ? "B" : "A";
  const ctl = new AbortController(), { signal } = ctl;
  const root = document.createElement("section");
  root.id = "hostedMatch";
  root.innerHTML = `
    <div id="battle-hud" class="hud-cluster instrument">
      <div id="hostedSeats"><b data-side="A"></b><span> / </span><b data-side="B"></b></div>
      <span class="sep"></span>
      <button id="hostedInvite" class="pill-btn" title="复制房间链接">${glyph("M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2")}邀请</button>
      <button id="hostedFocus" class="pill-btn" title="定位己方" aria-label="定位己方" disabled>${glyph("M12 2v5m0 10v5M2 12h5m10 0h5M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16M12 11v2")}</button>
      <span class="sep"></span><button id="hostedExit" class="pill-btn">${retreat}<span></span></button>
    </div>
    <div id="battle-play" class="hud-cluster instrument" aria-label="双人对战">
      ${clockControls}
      <span class="sep"></span><b id="hostedSide" data-side="${side}">${side} 队</b>
      <span id="hostedState" role="status">准备中</span>
    </div>
    <div id="hostedNotice" role="status"></div>`;
  const el = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const btn = (id: string) => root.querySelector<HTMLButtonElement>("#hosted" + id)!;
  const play = root.querySelector<HTMLButtonElement>('[data-key="Space"]')!;
  const updateClock = bindClock(el("#battle-play"));
  const invite = btn("Invite"), exit = btn("Exit");
  const chat = document.getElementById("chatBtn")!;
  const slot = document.createComment("room-chat");
  const leaveLabel = side === "A" ? "结束对战" : "退出对战";
  exit.querySelector("span")!.textContent = leaveLabel;
  exit.title = side === "A" ? "双方返回原部署" : "返回规划，蓝方保留本局";
  exit.setAttribute("aria-label", leaveLabel);
  play.id = "hostedPlay";
  play.hidden = side !== "A";
  invite.hidden = true;
  updateClock(0, false);
  let host: Host | undefined, layer: ReturnType<typeof createRoomView> | undefined;
  let seat: ReturnType<typeof createSeat> | undefined;
  let orders: ReturnType<typeof supplyOrders> | undefined;
  let match: string | undefined, guest: string | undefined;
  let paused = true, lastTick = -1, lastFrame = 0, notice = 0, timer = 0;
  let preview: ReturnType<Board["beginPreview"]> | undefined;
  let first: Frame | undefined, latestB: Frame | undefined;
  const dev = import.meta.env.DEV ? (window as unknown as { sb: { player?: unknown } }).sb : undefined;

  const notify = (text: string) => {
    el("#hostedNotice").textContent = text;
    clearTimeout(notice);
    notice = window.setTimeout(() => { el("#hostedNotice").textContent = ""; }, 3400);
  };
  function close(reason?: string) {
    if (signal.aborted) return;
    ctl.abort();
    clearTimeout(notice);
    clearInterval(timer);
    listen();
    if (dev) delete dev.player;
    draw = undefined;
    channel.onOrder = channel.onFrame = undefined;
    seat?.close();
    host?.close();
    layer?.close();
    if (slot.isConnected) slot.replaceWith(chat);
    root.remove();
    document.body.classList.remove("combat-open", "hosted-open");
    preview?.close();
    if (channel.state?.id === match && channel.state?.seat === side) void channel.leave().catch(() => {});
    if (reason) {
      const message = document.createElement("div");
      message.className = "hosted-result";
      message.textContent = reason;
      document.body.append(message);
      setTimeout(() => message.remove(), 3400);
    }
  }

  function status(waiting: boolean) {
    if (!match) return "准备中";
    if (waiting) return lastTick > 0 ? "已暂停 · 等待补位" : "等待红方";
    if (side === "B" && performance.now() - lastFrame > 3000) return "等待托管端";
    if (lastTick < 0) return "同步中";
    if (!paused) return "交战中";
    if (lastTick > 0) return "已暂停";
    return side === "A" ? "双方就绪" : "等待开局";
  }

  function renderBar() {
    const state = channel.state;
    const waiting = !state?.guestId;
    play.disabled = waiting || !host || lastTick < 0;
    invite.hidden = !waiting || !host || !match;
    const label = status(waiting);
    const indicator = el("#hostedState");
    if (indicator.textContent !== label) indicator.textContent = label;
    for (const team of ["A","B"]) {
      const field = el('[data-side="' + team + '"]');
      const name = team === "A" ? state?.host ?? room.name : state?.guest ?? "空席";
      const text = team + " · " + name;
      if (field.textContent !== text) {
        field.textContent = text;
        field.title = text;
      }
    }
  }

  function focusTeam() {
    const own = seat?.player.observe()?.units.filter(u => u.team === side && u.hp > 0);
    if (!own?.length) return;
    const x = own.map(u => u.pos[0]), y = own.map(u => u.pos[1]);
    const w = Math.max(...x) - Math.min(...x), h = Math.max(...y) - Math.min(...y);
    const t: [number, number] = [Math.min(...x) + w / 2, Math.min(...y) + h / 2];
    const span = Math.max(640, 1.65 * h, 1.45 * w * innerHeight / innerWidth);
    const view = board.view;
    view.flyTo(view.mode === "2d" ? { mode: "2d", t, h: span } :
      { mode: "3d", t, o: [0, span, span * 0.6] }, matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  btn("Focus").onclick = focusTeam;

  function receive(value: unknown) {
    const frame = seat?.accept(value);
    if (!frame || signal.aborted) return;
    orders?.accept(frame.receipts);
    lastFrame = performance.now();
    const initial = lastTick < 0;
    const phaseChanged = initial || paused !== frame.paused;
    const changed = phaseChanged || lastTick !== frame.tick;
    paused = frame.paused;
    lastTick = frame.tick;
    if (changed || paused) layer?.sync(frame);
    if (changed) {
      btn("Focus").disabled = !frame.units.some(u => u.team === side && u.hp > 0);
      if (initial && board.view.metersPerPixel() > 2) focusTeam();
      updateClock(frame.time, !paused);
      if (phaseChanged) renderBar();
    }
  }

  const update = () => {
    const s = channel.state;
    if (!current() || !s || s.id !== match || s.seat !== side) {
      close(side === "B" ? "对战已结束，已返回规划" : "托管连接已断开");
      return;
    }
    if (side === "A" && guest !== s.guestId) {
      guest = s.guestId;
      host?.pause(true);
      if (guest && latestB) channel.frame({ ...latestB, paused: true, events: [] });
    }
    renderBar();
  };

  function toggle() {
    if (side !== "A" || play.disabled) return;
    host?.pause(!paused);
  }
  exit.onclick = () => close();
  play.onclick = toggle;
  invite.onclick = async () => {
    try { await navigator.clipboard.writeText(room.shareLink()); notify("房间链接已复制 · 对方进房后点「加入对战」"); }
    catch { notify("可直接复制地址栏中的房间链接"); }
  };
  const block = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
  for (const event of ["drop", "dragover", "dragenter"]) window.addEventListener(event, block, { capture: true, signal });
  try {
    preview = board.beginPreview(() => close(), true);
    document.body.classList.add("combat-open", "hosted-open");
    chat.replaceWith(slot);
    btn("Focus").after(chat);
    document.body.append(root);
    renderBar();
    const { hf, map, marks, garrisonAt } = preview;
    const environment = board.environment, catalog = environment.catalog;
    const cardBytes = await fetchCardBytes(signal);
    const { cards } = await bindCombat(environment, cardBytes, hf.rules);
    if (signal.aborted) return;
    if (!current()) throw Error("房间已变化，请重新进入");
    if (side === "A") {
      const engine = await openHost({
        hf, environment, marks, garrisonAt, signal, cardBytes,
        frames(a, b) {
          if (signal.aborted) return;
          latestB = b;
          if (!seat) { first = a; return; }
          receive(a);
          if (guest && channel.state?.id === match) channel.frame(b);
        },
        error(message, fatal) { if (fatal) close(message); else if (!signal.aborted) notify(message); },
      });
      if (signal.aborted) return engine.close();
      host = engine;
      if (!current() || channel.state) throw Error("房间已变化，请重新进入");
      await channel.start(room.name, map);
    } else {
      if (!offer || offer.map !== map || !current() || channel.state?.id !== offer.id)
        throw Error("这场对战已结束");
      await channel.join(room.name);
    }
    const s = channel.state;
    if (!s || s.seat !== side) throw Error("入座失败，请重试");
    match = s.id;
    if (signal.aborted || !current()) {
      await channel.leave().catch(() => {});
      return close();
    }
    seat = createSeat({ match, map, side, size: [hf.W, hf.H] },
      u => catalog.resolve(u.unitId, u.mods)?.name ?? String(u.unitId),
      order => {
        if (channel.state?.id !== match || channel.state?.seat !== side) throw Error("席位已失效");
        if (host) host.order("A", order);
        else channel.order(order);
      });
    if (dev) dev.player = seat.player;
    orders = supplyOrders(seat.player, signal);
    layer = createRoomView({ view: board.view, catalog, preview, side, notify, cards, submit: orders.submit,
      send(order) { const result = seat!.player.issue(order); if (!result.ok) notify(result.reason); },
    });
    draw = () => layer?.draw();
    if (side === "A") {
      channel.onOrder = order => { if (guest && channel.state?.guestId === guest) host?.order("B", order); };
      if (first) receive(first);
    } else channel.onFrame = receive;
    lastFrame = performance.now();
    listen(update);
    update();
    if (signal.aborted) return;
    timer = window.setInterval(renderBar, 1000);
    window.addEventListener("keydown", e => {
      const target = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || document.querySelector("dialog[open]") ||
          target?.closest("input,textarea,select,[contenteditable=true],#chatPanel,#chatBtn")) return;
      if (e.key === "Enter" || e.key === "Tab") return;
      if (hasPopover() || target?.closest("#memberBtn,.popover")) {
        if (e.key === "Escape" || (e.code === "Space" && target?.closest("button"))) return;
        if (!e.ctrlKey && !e.metaKey && !e.altKey) block(e);
        return;
      }
      if (e.code === "Space" && target instanceof HTMLButtonElement && target !== play) return;
      if (e.code === "Space" && !e.repeat) toggle();
      if (!e.ctrlKey && !e.metaKey && ["KeyW","KeyA","KeyS","KeyD","KeyQ","KeyE","KeyN","KeyU","Escape","ShiftLeft","ShiftRight","AltLeft","AltRight"].includes(e.code)) return;
      if ((e.ctrlKey || e.metaKey) && !["KeyZ", "KeyY", "KeyD"].includes(e.code)) return;
      block(e);
    }, { capture: true, signal });
    if (side === "B") notify("右键移动 · Q 进攻 · E 停止");
    board.view.requestRender();
  } catch (e) {
    if (signal.aborted) return;
    close();
    throw e;
  }
}
