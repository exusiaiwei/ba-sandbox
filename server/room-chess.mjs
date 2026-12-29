import { Chess } from "chess.js";

// 只属于常驻的规划连接。名字供展示，座位的凭据始终是本次连接。
export class RoomChess {
  game = new Chess();
  moves = [];
  revision = 0;
  seats = {};
  restart;

  color(ws) {
    if (this.seats.w?.ws === ws) return "w";
    if (this.seats.b?.ws === ws) return "b";
  }

  state(ws) {
    return {
      revision: this.revision, moves: this.moves,
      white: this.seats.w?.name, black: this.seats.b?.name,
      you: this.color(ws), restart: this.restart,
    };
  }

  leave(ws) {
    const color = this.color(ws);
    if (!color) return false;
    delete this.seats[color];
    this.restart = undefined;
    this.revision++;
    return true;
  }

  // 同步检查并提交。棋局的版本号与地图、录像、讲解师控制权均无关。
  act(ws, { op, value, revision }) {
    if (revision !== this.revision) return "棋局已变化，请看清棋盘后重试";
    const color = this.color(ws);
    if (op === "white" || op === "black") {
      if (color) return "已在对局中，换边请先离座";
      const seat = op === "white" ? "w" : "b";
      if (this.seats[seat]) return "这个座位已有棋手";
      if (typeof value !== "string" || !value.trim()) return "请先填写昵称";
      this.seats[seat] = { ws, name: Array.from(value.trim()).slice(0, 16).join("") };
    } else {
      if (!color) return "请先选择执白或执黑";
      if (op === "leave") {
        this.leave(ws);
        return;
      }
      if (op === "restart") {
        if (this.seats.w && this.seats.b && !this.game.isGameOver()) {
          if (this.restart === color) return "已提出重开，请等待对方确认";
          if (!this.restart) {
            this.restart = color;
            this.revision++;
            return;
          }
        }
        this.game.reset();
        this.moves = [];
      } else if (op === "move") {
        if (this.game.isGameOver()) return "对局已结束，请重新开局";
        if (this.game.turn() !== color) return "请等待对方走棋";
        // chess.js 的对象走法会忽略普通走子的多余升变字段。逐字匹配合法的长代数记谱。
        if (typeof value !== "string" || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(value)) return "走子格式不正确";
        const move = this.game.moves({ square: value.slice(0, 2), verbose: true }).find(m => m.lan === value);
        if (!move) return "这步棋不符合规则";
        this.game.move(move);
        this.moves.push(value);
      } else return "未知的棋局操作";
    }
    this.restart = undefined;
    this.revision++;
  }
}
