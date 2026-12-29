type Color = "w" | "b";
type Action = "white" | "black" | "leave" | "restart" | "move";

export interface ChessState {
  revision: number;
  moves: string[];
  white?: string;
  black?: string;
  you?: Color;
  restart?: Color;
}

export class RoomChess {
  state?: ChessState;
  onChange?: () => void;
  private readonly send: (op: Action, value: string | undefined, revision: number) => Promise<void>;

  constructor(send: RoomChess["send"]) {
    this.send = send;
  }

  // 断线立即丢弃本机席位。重连与迟到都从规划连接获取完整棋谱。
  receive(state?: ChessState) {
    if (this.state?.revision === state?.revision) return;
    this.state = state;
    this.onChange?.();
  }

  async act(action: Action, value?: string, expectedRevision = this.state?.revision) {
    if (!this.state || expectedRevision === undefined) throw new Error("未连接到棋局，或房间暂不支持国际象棋");
    await this.send(action, value, expectedRevision);
  }
}
