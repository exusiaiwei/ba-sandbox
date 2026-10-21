// 房间：创建 / 加入 / 离开、分享链接、在线成员，以及光标和正在画的线的广播（y-websocket 的 awareness）。
import { newRoomKey, type Mark, type Store } from "./store";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const PEER_COLORS = ["#ff8a3d", "#3dd6c6", "#c77dff", "#f5c518", "#ff5c8a", "#7bd84a", "#5aa9ff", "#e0e0e0"];

export interface Peer {
  id: number;
  name: string;
  color: string;
  map: string | null;
  cursor: [number, number] | null;
  draft: Mark | null;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** 从分享链接或直接粘贴的密钥里取出房间密钥 */
export function parseRoomKey(text: string): string | null {
  const m = /room=([0-9a-f]{32})/i.exec(text) ?? /^\s*([0-9a-f]{32})\s*$/i.exec(text);
  return m ? m[1].toLowerCase() : null;
}

export class Room {
  name: string;
  color: string;
  private lastCursor = 0;
  private pendingCursor: [number, number] | null = null;
  private cursorTimer: number | null = null;
  /** 其他人的状态变化时回调（只含同一张地图上的人） */
  onPeers: ((peers: Peer[]) => void) | null = null;
  /** 进出房间后回调（主程序用来改网址、刷新界面） */
  onRoomChange: (() => void) | null = null;

  constructor(private store: Store, private slug: () => string, prefs: { name?: string; color?: string }, private save: (p: { name: string; color: string }) => void) {
    this.name = prefs.name || `队员${Math.floor(Math.random() * 90 + 10)}`;
    this.color = prefs.color || PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
    store.onDocChange(() => this.attach());
    store.onStatus(() => this.renderStatus());
    this.bindUI();
  }

  get awareness() {
    return this.store.provider?.awareness ?? null;
  }

  private attach() {
    const aw = this.awareness;
    this.renderPanel();
    if (!aw) {
      this.onPeers?.([]);
      return;
    }
    aw.setLocalStateField("user", { name: this.name, color: this.color });
    aw.setLocalStateField("map", this.slug());
    aw.on("change", () => {
      this.emitPeers();
      this.renderMembers();
    });
  }

  /** 地图切换后告诉别人自己在哪张图 */
  mapChanged() {
    this.awareness?.setLocalStateField("map", this.slug());
    this.awareness?.setLocalStateField("cursor", null);
    this.emitPeers();
  }

  /** 光标广播：最多每 60 ms 一次 */
  cursor(p: [number, number] | null) {
    const aw = this.awareness;
    if (!aw) return;
    this.pendingCursor = p;
    const now = performance.now();
    const flush = () => {
      this.cursorTimer = null;
      this.lastCursor = performance.now();
      aw.setLocalStateField("cursor", this.pendingCursor ? [Math.round(this.pendingCursor[0]), Math.round(this.pendingCursor[1])] : null);
    };
    if (now - this.lastCursor > 60) flush();
    else if (this.cursorTimer === null) this.cursorTimer = window.setTimeout(flush, 60);
  }

  /** 正在画的线（草稿）广播；画完或取消时传 null */
  draft(m: Mark | null) {
    this.awareness?.setLocalStateField("draft", m);
  }

  private peers(): Peer[] {
    const aw = this.awareness;
    if (!aw) return [];
    const out: Peer[] = [];
    aw.getStates().forEach((st, id) => {
      if (id === aw.clientID || !st.user) return;
      out.push({ id, name: st.user.name, color: st.user.color, map: st.map ?? null, cursor: st.cursor ?? null, draft: st.draft ?? null });
    });
    return out;
  }

  private emitPeers() {
    const slug = this.slug();
    this.onPeers?.(this.peers().filter((p) => p.map === slug));
  }

  // ---------- 面板 ----------

  shareLink(): string {
    const k = this.store.room?.key;
    if (!k) return "";
    const u = new URL(location.href);
    u.hash = `${this.slug()};room=${k}`;
    return u.href;
  }

  async create(carry: boolean) {
    const marks = carry ? this.store.forMap(this.slug()) : [];
    await this.store.joinRoom(newRoomKey(), marks);
    this.onRoomChange?.();
  }

  async join(key: string) {
    if (this.store.room?.key === key) return;
    await this.store.joinRoom(key);
    this.onRoomChange?.();
  }

  leave() {
    this.store.leaveRoom();
    this.onRoomChange?.();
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
      $("roomPanel").hidden = !$("roomPanel").hidden;
      this.renderPanel();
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
    $("roomLeave").onclick = () => {
      if (confirm("离开房间？房间里的内容会保留，之后用同一个链接还能回来。")) this.leave();
    };
    this.renderPanel();
  }

  renderPanel() {
    const inRoom = !!this.store.room;
    $("roomLocal").hidden = inRoom;
    $("roomIn").hidden = !inRoom;
    $<HTMLInputElement>("roomLink").value = this.shareLink();
    this.renderStatus();
    this.renderMembers();
  }

  private renderStatus() {
    const s = this.store.status;
    const text = { local: "本地方案", connecting: "连接中…", connected: "已连接", disconnected: "已断开，重连中…" }[s];
    $("roomStatus").textContent = text;
    $("roomBtn").dataset.status = s;
    $("roomBtn").title = this.store.room ? `房间：${text}` : "多人房间";
  }

  private renderMembers() {
    const list = $("roomMembers");
    if (!this.store.room) {
      list.innerHTML = "";
      return;
    }
    const me = `<li><i style="background:${this.color}"></i>${esc(this.name)}（我）</li>`;
    list.innerHTML = me + this.peers().map((p) => `<li><i style="background:${p.color}"></i>${esc(p.name)}<small>${p.map && p.map !== this.slug() ? " · 在别的地图" : ""}</small></li>`).join("");
    $("roomCount").textContent = String(this.peers().length + 1);
  }
}
