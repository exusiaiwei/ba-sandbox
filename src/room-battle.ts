export interface BattleState {
  id: string;
  map: string;
  host: string;
  guest?: string;
  guestId?: string;
  hostClientId?: number;
  guestClientId?: number;
  seat?: "A" | "B";
}

export const battleStages = { waiting: "等待对战", playing: "交战中" };
export const battleRoles = { A: "A · 托管", B: "B", plan: "规划" };

export function battleStage(state: BattleState) {
  return state.guestId ? battleStages.playing : battleStages.waiting;
}

// 席位按连接区分。旧中继不提供远端成员编号时，宁可留空也不靠昵称匹配。
export function battleRole(state: BattleState | undefined, peerId?: number) {
  if (!state) return;
  if (peerId === undefined) return state.seat ?? "plan";
  if (peerId === state.hostClientId) return "A";
  if (peerId === state.guestClientId) return "B";
  if (state.hostClientId !== undefined && (!state.guestId || state.guestClientId !== undefined)) return "plan";
}

type Packet = { kind: "frame" | "order"; battleId: string; guestId: string };

const limits = { frame: 128 * 1024, order: 32 * 1024 };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// 只传递席位和两端的临时消息，不向协作文档或离线队列写入。
export class RoomBattle {
  state?: BattleState;
  supported = false;
  onChange?: () => void;
  onFrame?: (frame: unknown) => void;
  onOrder?: (order: unknown) => void;
  private readonly listeners = new Set<() => void>();
  private readonly request: (data: object) => Promise<void>;
  private readonly send: (packet: Packet, data: Uint8Array) => boolean;

  constructor(request: RoomBattle["request"], send: RoomBattle["send"]) {
    this.request = request;
    this.send = send;
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // null 表示支持、尚未开局。旧服务不返回这个字段。
  receive(state?: BattleState | null) {
    const supported = state !== undefined;
    if (this.supported === supported && this.state?.id === state?.id &&
        this.state?.guestId === state?.guestId && this.state?.seat === state?.seat &&
        this.state?.hostClientId === state?.hostClientId && this.state?.guestClientId === state?.guestClientId) return;
    this.supported = supported;
    this.state = state ?? undefined;
    this.onChange?.();
    for (const listener of this.listeners) listener();
  }

  private async act(op: "start" | "join" | "leave", name?: string, map?: string) {
    if (!this.supported) throw Error("当前房间暂不支持联机推演");
    await this.request({ op, name, map, battleId: this.state?.id, guestId: this.state?.guestId });
  }

  start(name: string, map: string) { return this.act("start", name, map); }
  join(name: string) { return this.act("join", name); }
  leave() { return this.act("leave"); }

  private transmit(kind: Packet["kind"], value: unknown) {
    const s = this.state;
    if (!s?.guestId || s.seat !== (kind === "frame" ? "A" : "B")) return false;
    const content = JSON.stringify(value);
    if (!content) return false;
    const data = encoder.encode(content);
    if (data.length > limits[kind]) return false;
    return this.send({ kind, battleId: s.id, guestId: s.guestId }, data);
  }

  frame(value: unknown) { this.transmit("frame", value); }
  order(value: unknown) {
    if (!this.transmit("order", value)) throw Error("指令未发出，请检查连接和席位");
  }

  packet({ kind, battleId, guestId }: Packet, bytes: Uint8Array) {
    const s = this.state;
    if (!s?.guestId || battleId !== s.id || guestId !== s.guestId) return;
    const accept = kind === "frame" && s.seat === "B" ? this.onFrame :
      kind === "order" && s.seat === "A" ? this.onOrder : undefined;
    if (!accept || bytes.length > limits[kind]) return;
    let value;
    try { value = JSON.parse(decoder.decode(bytes)); }
    catch { return; }
    accept(value);
  }
}
