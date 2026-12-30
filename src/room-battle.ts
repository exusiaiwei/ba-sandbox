export type Control = "A" | "B" | "all" | "watch";
export interface BattleState {
  id: string;
  map: string;
  host: string;
  hostClientId?: number;
  isHost: boolean;
  control: Control;
  sender: string;
  controls: Record<number, Control>;
}

export const battleStages = { drill: "推演中" };
export const battleRoles = { A: "蓝方", B: "红方", all: "双方", watch: "旁观" };

export function battleStage() {
  return battleStages.drill;
}

export function battleRole(state: BattleState | undefined, peerId?: number) {
  if (!state) return;
  return peerId === undefined ? state.control : state.controls[peerId] ?? "watch";
}

export function battleLabel(state: BattleState | undefined, peerId?: number) {
  const role = battleRole(state, peerId);
  if (!role || !state) return "";
  const host = peerId === undefined ? state.isHost : peerId === state.hostClientId;
  return (host ? "托管 · " : "") + battleRoles[role];
}

type Packet = { kind: "frame" | "order"; battleId: string; control?: Control; sender?: string };

const limits = { frame: 512 * 1024, order: 32 * 1024 };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// 状态和数据只在常驻的房间连接上传输，不写入协作文档或离线队列。
export class RoomBattle {
  state?: BattleState;
  supported = false;
  onChange?: () => void;
  onOrder?: (order: unknown, control: Control, sender: string) => void;
  private frameListener?: (frame: unknown) => unknown;
  private latest?: unknown;
  private lastFrame = -Infinity;
  private readonly listeners = new Set<() => void>();
  private readonly request: (data: object) => Promise<void>;
  private readonly send: (packet: Packet, data: Uint8Array) => boolean;

  constructor(request: RoomBattle["request"], send: RoomBattle["send"]) {
    this.request = request;
    this.send = send;
  }

  // 地图或推演模块仍在载入时只留最新完整快照，避免追播历史。
  set onFrame(listener: RoomBattle["frameListener"]) {
    this.frameListener = listener;
    if (listener && this.latest !== undefined) {
      const frame = this.latest;
      this.latest = undefined;
      this.deliver(frame);
    }
  }

  get onFrame() { return this.frameListener; }

  private deliver(frame: unknown) {
    if (!this.frameListener) this.latest = frame;
    else if (this.frameListener(frame) !== false) this.lastFrame = performance.now();
  }

  // 暂停时也会周期性传完整快照。发起、加载和断流时不能只因底图相同就显示已同步。
  get streaming() { return performance.now() - this.lastFrame < 5000; }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // null 表示支持、尚未开局。旧服务不返回这个字段。
  receive(state?: BattleState | null) {
    const supported = state !== undefined;
    if (this.supported === supported && JSON.stringify(this.state) === JSON.stringify(state ?? undefined)) return;
    if (this.state?.id !== state?.id) {
      this.latest = undefined;
      this.lastFrame = -Infinity;
    }
    this.supported = supported;
    this.state = state ?? undefined;
    this.onChange?.();
    for (const listener of this.listeners) listener();
  }

  private async act(op: "start" | "control" | "leave", options?: object) {
    if (!this.supported) throw Error("当前房间暂不支持多人推演");
    await this.request({ op, ...options, battleId: this.state?.id });
  }

  start(name: string, map: string) { return this.act("start", { name, map }); }
  setControl(control: Control) { return this.act("control", { control }); }
  leave() { return this.act("leave"); }

  private transmit(kind: Packet["kind"], value: unknown) {
    const s = this.state;
    if (!s || (kind === "frame" ? !s.isHost : s.isHost || s.control === "watch")) return false;
    const content = JSON.stringify(value);
    if (!content) return false;
    const data = encoder.encode(content);
    if (data.length > limits[kind]) return false;
    return this.send({ kind, battleId: s.id }, data);
  }

  frame(value: unknown) {
    const sent = this.transmit("frame", value);
    if (sent) this.lastFrame = performance.now();
    return sent;
  }
  order(value: unknown) { return this.transmit("order", value); }

  packet({ kind, battleId, control, sender }: Packet, bytes: Uint8Array) {
    const s = this.state;
    if (!s || battleId !== s.id || kind !== (s.isHost ? "order" : "frame") || bytes.length > limits[kind]) return;
    let value;
    try { value = JSON.parse(decoder.decode(bytes)); }
    catch { return; }
    if (kind === "frame") {
      this.deliver(value);
    } else if (typeof sender === "string" && sender && (control === "A" || control === "B" || control === "all")) {
      this.onOrder?.(value, control, sender);
    }
  }
}
