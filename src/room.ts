// 房间：创建 / 加入 / 离开、分享链接、在线成员，以及光标和正在画的线的广播（y-websocket 的 awareness）。
import { battleRole, battleRoles, battleStages } from "./room-battle";
import { packRevision } from "./map-pack-id";
import { newRoomKey, type Store } from "./store";
import type { Mark } from "./scene-contract.ts";
import type { CamState } from "./view";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const PEER_COLORS = ["#ff8a3d", "#3dd6c6", "#c77dff", "#f5c518", "#ff5c8a", "#7bd84a", "#5aa9ff", "#e0e0e0"];

export interface Peer {
  id: number;
  name: string;
  color: string;
  map: string | null;
  cursor: [number, number] | null;
  draft: Mark | null;
  /** 镜头：在哪张图、看哪里 */
  view: (CamState & { map: string }) | null;
  /** 召集：每召集一次 n 加一 */
  summon: { n: number; map: string } | null;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 从分享链接或直接粘贴的密钥里取出房间密钥 */
export function parseRoomKey(text: string): string | null {
  const m = /room=([0-9a-f]{32})/i.exec(text) ?? /^\s*([0-9a-f]{32})\s*$/i.exec(text);
  return m ? m[1].toLowerCase() : null;
}

export interface LobbyRoom {
  id: string;
  key: string;
  title: string;
  builtin: boolean;
  online: number;
  battle?: keyof typeof battleStages;
  replay: { fightId: number | string; mapSlug: string; fileName: string; playing: boolean } | null;
  updatedAt: number;
}

export class Room {
  name: string;
  color: string;
  currentTitle = "";
  private lobbyRooms: LobbyRoom[] = [];
  private lobbyTimer?: number;
  private lobbyRequest = 0;
  private lastCursor = 0;
  private pendingCursor: [number, number] | null = null;
  private cursorTimer: number | null = null;
  /** 其他人的状态变化时回调（只含同一张地图上的人） */
  onPeers: ((peers: Peer[]) => void) | null = null;
  /** 进出房间后回调（主程序用来改网址、刷新界面） */
  onRoomChange: (() => void) | null = null;
  /** 正在跟随的人（awareness clientID） */
  following: number | null = null;
  /** 被跟随的人换了地图或镜头时回调，主程序负责切图和移动镜头 */
  onFollow: ((p: Peer) => void) | null = null;
  onStopFollow: (() => void) | null = null;
  /** 地图 slug → 显示名 */
  mapName: (slug: string) => string = (s) => s;
  planningSlug?: () => string;
  private privateReplay = false;
  private lastCam = "";
  private pendingCam: string | null = null;
  private camTimer: number | null = null;
  private lastFollowView = "";
  private summonN = 0;
  /** 每个人上一次召集的序号：第一次见到时只记下，不弹提示（免得进房就看到旧的召集） */
  private summonSeen = new Map<number, number>();
  private toastTimer: number | null = null;

  constructor(private store: Store, private slug: () => string, prefs: { name?: string; color?: string }, private save: (p: { name: string; color: string }) => void) {
    this.name = prefs.name || `队员${Math.floor(Math.random() * 90 + 10)}`;
    this.color = prefs.color || PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
    store.onRoomChange(() => this.attach());
    store.onStatus(() => this.renderStatus());
    store.onLecture(() => {
      this.hideToast();
      if (this.following !== null) this.onStopFollow?.();
      this.lastCam = "";
      this.pendingCam = null;
      this.following = !this.privateReplay && store.watchingLecture ? store.lecturer : null;
      this.lastFollowView = "";
      this.renderFollow();
      this.renderMembers();
      this.watchPeers();
    });
    this.bindUI();
  }

  get awareness() {
    return this.store.roomProvider?.awareness ?? null;
  }

  /** 私看时保持文档在线，停止收发前台的镜头、光标、草稿和召集。 */
  setPrivate(active: boolean) {
    if (active === this.privateReplay) return;
    this.privateReplay = active;
    this.stopFollow();
    this.clearPending();
    this.hideToast();
    this.summonSeen.clear();
    if (active) {
      this.onPeers?.([]);
      const aw = this.awareness;
      const state = aw?.getLocalState();
      if (aw && state) aw.setLocalState({ ...state, cursor: null, draft: null, view: null, summon: null });
    } else {
      this.following = this.store.watchingLecture ? this.store.lecturer : null;
      this.lastFollowView = "";
      this.watchPeers();
    }
    this.renderFollow();
    this.renderMembers();
  }

  private clearPending() {
    if (this.cursorTimer !== null) clearTimeout(this.cursorTimer);
    this.cursorTimer = null;
    this.pendingCursor = null;
    if (this.camTimer !== null) clearTimeout(this.camTimer);
    this.camTimer = null;
    this.pendingCam = null;
    this.lastCam = "";
  }

  private detach?: () => void;

  private attach() {
    this.detach?.();
    this.detach = undefined;
    const aw = this.awareness;
    this.stopFollow();
    this.hideToast();
    this.clearPending();
    this.renderPanel();
    if (!aw) {
      this.onPeers?.([]);
      return;
    }
    aw.setLocalState({ user: { name: this.name, color: this.color } });
    if (this.canBroadcast()) aw.setLocalStateField("map", this.slug());
    this.summonSeen.clear();
    const provider = this.store.roomProvider!;
    const sync = () => this.renderLecture();
    const update = () => {
      this.emitPeers();
      this.watchPeers();
      this.renderMembers();
    };
    const stop = this.store.table?.battle?.subscribe(() => {
      if (this.following !== null && (this.battle?.seat || this.busy(this.following))) this.stopFollow();
      this.hideToast();
      this.renderLecture();
      update();
    });
    this.detach = () => {
      stop?.();
      provider.off("sync", sync);
      aw.off("change", update);
    };
    provider.on("sync", sync);
    aw.on("change", update);
    update();
  }

  private get battle() {
    return this.store.table?.battle?.state;
  }

  private busy(id: number) {
    const role = battleRole(this.battle, id);
    return role === "A" || role === "B";
  }

  private canBroadcast() {
    const current = this.slug();
    return !this.privateReplay && !this.battle?.seat && (!packRevision(current) || this.store.table?.activity?.map === current);
  }

  /** 地图切换后告诉别人自己在哪张图 */
  mapChanged() {
    if (!this.canBroadcast()) return;
    this.awareness?.setLocalStateField("scene", this.store.shared?.replayId ?? null);
    this.awareness?.setLocalStateField("map", this.slug());
    this.awareness?.setLocalStateField("cursor", null);
    this.emitPeers();
  }

  /** 光标广播：最多每 60 ms 一次 */
  cursor(p: [number, number] | null) {
    if (!this.canBroadcast()) return;
    const aw = this.awareness;
    if (!aw) return;
    this.pendingCursor = p;
    const now = performance.now();
    const flush = () => {
      this.cursorTimer = null;
      if (!this.canBroadcast() || aw !== this.awareness) return;
      this.lastCursor = performance.now();
      aw.setLocalStateField("cursor", this.pendingCursor ? [Math.round(this.pendingCursor[0]), Math.round(this.pendingCursor[1])] : null);
    };
    if (now - this.lastCursor > 60) flush();
    else if (this.cursorTimer === null) this.cursorTimer = window.setTimeout(flush, 60);
  }

  /** 镜头广播：有变化才发，最多每 120 ms 一次 */
  camera(c: CamState) {
    if (!this.canBroadcast()) return;
    const aw = this.awareness;
    // 听众无需回传跟随中的镜头，避免整间房重复广播相同画面。
    if (!aw || !this.slug() || this.store.watchingLecture) return;
    const r = (v: number) => Math.round(v);
    const v = { map: this.slug(), mode: c.mode, t: c.t.map(r), ...(c.h ? { h: r(c.h) } : {}), ...(c.o ? { o: c.o.map(r) } : {}) };
    const str = JSON.stringify(v);
    this.pendingCam = str;
    if (str === this.lastCam) return;
    const flush = () => {
      this.camTimer = null;
      if (!this.canBroadcast() || aw !== this.awareness || !this.pendingCam || this.pendingCam === this.lastCam) return;
      this.lastCam = this.pendingCam;
      aw.setLocalStateField("view", JSON.parse(this.pendingCam));
    };
    if (this.camTimer === null) {
      flush();
      this.camTimer = window.setTimeout(flush, 120);
    }
  }

  /** 召集：让房间里其他人收到"过来看"的提示 */
  summon() {
    if (!this.canBroadcast()) return;
    this.awareness?.setLocalStateField("summon", { n: ++this.summonN, map: this.slug() });
  }

  peer(id: number): Peer | undefined {
    return this.peers().find((p) => p.id === id);
  }

  follow(id: number) {
    if (this.privateReplay || this.battle?.seat || this.busy(id)) return;
    if (this.store.lecturer !== null && this.store.lecturer !== id) return;
    const p = this.peer(id);
    if (!p) return;
    this.following = id;
    this.lastFollowView = "";
    this.renderFollow();
    this.renderMembers();
    this.applyFollow(p);
  }

  stopFollow(why?: string) {
    if (this.following === null) return;
    this.following = null;
    this.onStopFollow?.();
    this.renderFollow();
    this.renderMembers();
    if (why) this.toast(why);
  }

  private applyFollow(p: Peer) {
    const str = JSON.stringify(p.view);
    if (!p.view || str === this.lastFollowView) return;
    this.lastFollowView = str;
    this.onFollow?.(p);
  }

  /** 在线状态变化：处理跟随和召集 */
  private watchPeers() {
    if (this.privateReplay) return;
    const peers = this.peers();
    if (this.store.lecturer !== null) {
      // 新成员有时先收到席位，再收到讲解师的在线状态和镜头。
      this.renderFollow();
      const p = peers.find((peer) => peer.id === this.following);
      if (p) this.applyFollow(p);
      return;
    }
    for (const p of peers) {
      const n = p.summon?.n ?? 0, seen = this.summonSeen.get(p.id);
      if (seen === n) continue;
      this.summonSeen.set(p.id, n);
      if (seen !== undefined && n > 0) this.showSummon(p);
    }
    if (this.following !== null) {
      const f = peers.find((p) => p.id === this.following);
      if (!f) this.stopFollow("跟随的人已离开房间");
      else this.applyFollow(f);
    }
  }

  /** 正在画的线（草稿）广播；画完或取消时传 null */
  draft(m: Mark | null) {
    if (!this.canBroadcast()) return;
    this.awareness?.setLocalStateField("draft", m);
  }

  private peers(): Peer[] {
    const aw = this.awareness;
    if (!aw) return [];
    const out: Peer[] = [];
    aw.getStates().forEach((st, id) => {
      if (id === aw.clientID || typeof st.user?.name !== "string") return;
      if (this.busy(id) || (st.scene ?? null) !== (this.store.shared?.replayId ?? null)) {
        out.push({ id, name: st.user.name, color: st.user.color, map: null, cursor: null, draft: null, view: null, summon: null });
        return;
      }
      out.push({ id, name: st.user.name, color: st.user.color, map: st.map ?? null, cursor: st.cursor ?? null, draft: st.draft ?? null, view: st.view ?? null, summon: st.summon ?? null });
    });
    return out;
  }

  private emitPeers() {
    if (this.privateReplay) return;
    const slug = this.slug();
    this.onPeers?.(this.peers().filter((p) => p.map === slug));
  }

  // ---------- 面板 ----------

  shareLink(): string {
    const k = this.store.room?.key;
    if (!k) return "";
    const u = new URL(location.href);
    u.hash = `${this.planningSlug?.() ?? this.slug()};room=${k}`;
    return u.href;
  }

  async create(carry: boolean) {
    const marks = carry && !packRevision(this.slug()) ? this.store.forMap(this.slug()) : [];
    const key = newRoomKey();
    const connected = await this.connect(key, "私密房间", marks);
    if (connected && this.store.room?.key === key) return key;
  }

  async createPublic(title: string, carry: boolean) {
    const marks = carry && !packRevision(this.slug()) ? this.store.forMap(this.slug()) : [];
    try {
      const r = await fetch(new URL("ws/lobby", location.href), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()) as { key: string; title: string };
      await this.connect(d.key, d.title, marks);
    } catch (e) {
      alert(`创建公开房间失败：未连接同步服务（${(e as Error).message}）`);
    }
  }

  async refreshLobby() {
    const listEl = document.getElementById("roomLobbyList");
    if (!listEl) return;
    window.clearTimeout(this.lobbyTimer);
    const request = ++this.lobbyRequest;
    try {
      const r = await fetch(new URL("ws/lobby?protocol=2", location.href), { cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = (await r.json()) as { rooms?: LobbyRoom[] };
      if (request !== this.lobbyRequest) return;
      this.lobbyRooms = d.rooms ?? [];
      if (this.store.room) {
        const hit = this.lobbyRooms.find((x) => x.id === this.store.room?.id);
        if (hit) {
          this.currentTitle = hit.title;
          const t = document.getElementById("roomCurTitle");
          if (t) t.textContent = hit.title;
        }
      }
      if (!this.lobbyRooms.length) {
        listEl.innerHTML = `<div class="lobby-empty">暂无公开房间，可在下方新建</div>`;
        return;
      }
      const html = this.lobbyRooms
        .map((rm) => {
          const onlineTxt = rm.online > 0 ? `<span class="online">${rm.online} 人在线</span>` : `<span>空闲</span>`;
          const stage = rm.battle === "waiting" || rm.battle === "playing" ? " · " + battleStages[rm.battle] : "";
          const rpTxt = rm.replay
            ? ` · 复盘${rm.replay.mapSlug ? ` ${esc(this.mapName(rm.replay.mapSlug))}` : ""}${rm.replay.fightId ? ` #${esc(String(rm.replay.fightId))}` : ""}`
            : "";
          return `<div class="lobby-row">
            <div class="lobby-info">
              <b>${esc(rm.title)}${rm.builtin ? `<em class="tag">默认</em>` : ""}</b>
              <small>${onlineTxt}${stage}${rpTxt}</small>
            </div>
            <button type="button" data-join-id="${esc(rm.id)}">进入</button>
          </div>`;
        })
        .join("");
      if (listEl.innerHTML !== html) listEl.innerHTML = html;
    } catch {
      if (request !== this.lobbyRequest) return;
      listEl.innerHTML = `<div class="lobby-empty">未检测到本地或远端同步服务（运行 <code>cd server &amp;&amp; npm start</code> 即可启用大厅与联机）</div>`;
    } finally {
      if (request === this.lobbyRequest && !this.store.room && !$("roomPanel").hidden) {
        this.lobbyTimer = window.setTimeout(() => {
          if (!this.store.room && !$("roomPanel").hidden && !document.hidden) void this.refreshLobby();
        }, 5000);
      }
    }
  }

  async join(key: string, title = "") {
    if (this.store.room?.key === key && this.store.status !== "obsolete" && !this.store.readOnly) return;
    await this.connect(key, title || this.lobbyRooms.find((x) => x.key === key)?.title || "");
  }

  private async connect(key: string, title: string, marks: Mark[] = []) {
    try {
      await this.store.joinRoom(key, marks);
      if (this.store.room?.key !== key) return false;
      this.currentTitle = title;
      this.renderPanel();
      this.onRoomChange?.();
      return true;
    } catch (e) {
      if ((e as Error).name !== "AbortError") alert("未加入房间，当前方案已保留。 " + (e as Error).message);
      return false;
    }
  }

  leave() {
    if (!this.store.leaveRoom()) return;
    this.currentTitle = "";
    this.onRoomChange?.();
    void this.refreshLobby();
  }

  private bindUI() {
    const nameEl = $<HTMLInputElement>("roomName");
    nameEl.value = this.name;
    nameEl.onchange = () => {
      this.name = nameEl.value.trim().slice(0, 16) || this.name;
      nameEl.value = this.name;
      this.awareness?.setLocalStateField("user", { name: this.name, color: this.color });
      this.save({ name: this.name, color: this.color });
    };
    $("roomBtn").onclick = () => {
      const opening = $("roomPanel").hidden;
      $("roomPanel").hidden = !opening;
      this.renderPanel();
      if (opening) void this.refreshLobby();
    };
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && !this.store.room && !$("roomPanel").hidden) void this.refreshLobby();
    });
    $("roomRefresh").title = "刷新人数、对战与复盘状态";
    $("roomRefresh").onclick = () => void this.refreshLobby();
    $("roomLobbyList").onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-join-id]");
      if (!b) return;
      const room = this.lobbyRooms.find(r => r.id === b.dataset.joinId);
      if (room) void this.join(room.key, room.title);
    };
    $("roomCreatePub").onclick = () => {
      const input = $<HTMLInputElement>("roomPubTitle");
      void this.createPublic(input.value, $<HTMLInputElement>("roomCarry").checked);
      input.value = "";
    };
    $("roomCreate").onclick = () => this.create($<HTMLInputElement>("roomCarry").checked);
    $("roomJoin").onclick = () => {
      const k = parseRoomKey($<HTMLInputElement>("roomJoinKey").value);
      if (!k) return alert("没认出房间密钥：请粘贴完整的房间链接，或 32 位的房间密钥");
      this.join(k);
    };
    $("roomCopy").onclick = async () => {
      const link = this.shareLink();
      try {
        await navigator.clipboard.writeText(link);
        $("roomCopy").textContent = "已复制";
      } catch {
        $<HTMLInputElement>("roomLink").select();
        $("roomCopy").textContent = "请手动复制";
      }
      setTimeout(() => ($("roomCopy").textContent = "复制"), 1500);
    };
    $("roomSummon").onclick = () => {
      this.summon();
      const b = $("roomSummon");
      b.textContent = "已召集";
      setTimeout(() => (b.textContent = "召集大家到我这里"), 1500);
    };
    $("roomMembers").onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-id]");
      if (!b) return;
      const id = Number(b.dataset.id);
      if (this.following === id) this.stopFollow();
      else this.follow(id);
    };
    $("lectureToggle").onclick = () => this.store.toggleLecture();
    $("followBar").querySelector("button")!.onclick = () => {
      if (this.store.isLecturer) this.store.toggleLecture();
      else if (this.store.watchingLecture && this.following === null) this.follow(this.store.lecturer!);
      else this.stopFollow();
    };
    $("summonToast").onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-a]");
      if (!b) return;
      const id = Number($("summonToast").dataset.id);
      this.hideToast();
      const p = this.peer(id);
      if (!p) return;
      if (b.dataset.a === "follow") this.follow(id);
      else if (b.dataset.a === "go") {
        this.lastFollowView = "";
        this.applyFollow(p);
      }
    };
    $("roomLeave").onclick = () => {
      const message = this.store.status === "obsolete" ? "未同步内容不会自动提交。请先在「方案」中导出，仍要离开吗？"
        : "离开房间？房间里的内容会保留，之后用同一个链接还能回来。";
      if (confirm(message)) this.leave();
    };
    this.renderPanel();
  }

  renderPanel() {
    const inRoom = !!this.store.room;
    $("roomLocal").hidden = inRoom;
    $("roomIn").hidden = !inRoom;
    const ct = document.getElementById("roomCurTitle");
    if (ct) ct.textContent = this.currentTitle || "多人房间";
    $<HTMLInputElement>("roomLink").value = this.shareLink();
    this.renderStatus();
    this.renderLecture();
    this.renderMembers();
  }

  private renderStatus() {
    const s = this.store.status;
    const text = { local: "本地方案", connecting: "连接中…", connected: "已连接", disconnected: "已断开，重连中…", obsolete: "实例或权限已变更，已停止同步。请在「方案」导出后重新加入" }[s] + (s === "connected" && this.store.readOnly ? " · 只读" : "");
    $("roomStatus").textContent = text;
    $("roomBtn").dataset.status = s;
    $("roomBtn").title = this.store.room ? `房间：${text}` : "多人房间";
  }

  private renderLecture() {
    const { isLecturer, watchingLecture, lectureReady, roomProvider: provider } = this.store;
    const btn = $<HTMLButtonElement>("lectureToggle");
    btn.hidden = watchingLecture;
    btn.disabled = !!this.battle || this.store.readOnly || (this.privateReplay && !isLecturer) || !lectureReady || !provider?.synced;
    const label = isLecturer ? "结束讲解" : "开始讲解";
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle("primary", !isLecturer);
    const hint = $("lectureHint");
    const text = this.battle ? "对战结束后可开始讲解"
      : isLecturer ? this.store.shared ? "你是讲解师 · 控制复盘进度与镜头" : "你是讲解师 · 控制规划镜头"
      : watchingLecture ? `讲解师 · ${this.peer(this.store.lecturer!)?.name ?? "连接中…"}`
      : !provider?.synced ? "等待房间连接…" : !lectureReady ? "当前服务器未启用讲解式"
      : this.store.shared ? "讲解师控制复盘进度与镜头" : "其他成员可跟随讲解师的规划镜头";
    if (hint.textContent !== text) hint.textContent = text;
    $("roomSummon").hidden = this.privateReplay || !!this.battle?.seat || isLecturer || watchingLecture;
  }

  private memberHtml = "";

  private renderMembers() {
    const list = $("roomMembers");
    if (!this.store.room) {
      this.memberHtml = "";
      list.innerHTML = "";
      return;
    }
    const dot = (color: string) => `<i style="background:${/^#[0-9a-f]{6}$/i.test(color) ? color : "currentColor"}"></i>`;
    const badge = (id?: number) => {
      const role = battleRole(this.battle, id);
      return role ? `<b data-seat="${role}">${battleRoles[role]}</b>` : "";
    };
    const me = `<li>${dot(this.color)}${esc(this.name)}（我）${this.store.isLecturer ? " · 讲解师" : ""}${badge()}</li>`;
    const peers = this.peers();
    const html = me + peers.map((p) => {
      const where = p.map && p.map !== this.slug() ? ` · ${esc(this.mapName(p.map))}` : "";
      const who = `${dot(p.color)}${esc(p.name)}${badge(p.id)}<small>${this.store.lecturer === p.id ? "讲解师" : where}</small>`;
      if (this.privateReplay || this.store.lecturer !== null || this.battle?.seat || this.busy(p.id))
        return `<li>${who}</li>`;
      const on = this.following === p.id;
      return `<li>${who}<button data-id="${p.id}" class="${on ? "on" : ""}" title="画面跟着对方走：换图、移动、缩放都同步">${on ? "跟随中" : "跟随"}</button></li>`;
    }).join("");
    if (html !== this.memberHtml) {
      this.memberHtml = html;
      list.innerHTML = html;
      $("roomCount").textContent = String(peers.length + 1);
    }
  }

  private renderFollow() {
    const bar = $("followBar");
    const p = this.following !== null ? this.peer(this.following) : undefined;
    const { isLecturer, watchingLecture, lecturer } = this.store;
    const detached = watchingLecture && this.following === null;
    bar.hidden = this.privateReplay || (lecturer === null && !p);
    this.renderLecture();
    if (bar.hidden) return;
    const color = lecturer !== null ? "var(--accent)" : p!.color;
    $("stage").style.setProperty("--follow", color);
    bar.style.setProperty("--c", color);
    bar.classList.toggle("lecture", lecturer !== null);
    bar.classList.toggle("speaker", isLecturer);
    bar.classList.toggle("detached", detached);
    const title = isLecturer ? "讲解式 · 你是讲解师"
      : watchingLecture ? `讲解师 · ${this.peer(lecturer!)?.name ?? "连接中…"}` : `正在跟随 ${p!.name}`;
    const hint = isLecturer ? this.store.shared ? "你控制复盘与镜头" : "你控制规划镜头" : detached ? "自由观察"
      : watchingLecture ? "拖动或按 Esc 暂离镜头" : "拖动画面或按 Esc 退出";
    const action = isLecturer ? "结束讲解" : detached ? "跟回讲解师" : watchingLecture ? "自由观察" : "退出跟随";
    for (const [selector, text] of [["span", title], ["small", hint], ["button", action]]) {
      const el = bar.querySelector(selector)!;
      if (el.textContent !== text) el.textContent = text;
    }
  }

  private showSummon(p: Peer) {
    const el = $("summonToast");
    el.dataset.id = String(p.id);
    el.classList.remove("plain");
    el.style.setProperty("--c", p.color);
    const where = p.summon && p.summon.map !== this.slug() ? `去「${this.mapName(p.summon.map)}」看` : "过来看";
    el.querySelector("span")!.textContent = `${p.name} 召集大家${where}`;
    el.hidden = false;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.hideToast(), 20000);
  }

  private toast(text: string) {
    const el = $("summonToast");
    el.dataset.id = "";
    el.querySelector("span")!.textContent = text;
    el.classList.add("plain");
    el.hidden = false;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.hideToast(), 4000);
  }

  private hideToast() {
    const el = $("summonToast");
    el.hidden = true;
    el.classList.remove("plain");
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
  }
}
