// 来自游戏的 labels_colors_settings。颜色只属于本机视图，回放数据和房间状态始终保留 A/B。
export const LABEL_COLORS = {
  player: "#0023DA",
  transferred: "#46D2FF", // 目前解码的轨迹没有可靠的移交标记
  allies: ["#00FF66", "#008F0E", "#B9FA74", "#062B00"],
  enemies: ["#E52C23", "#FFB606", "#6A0400", "#DC7A76", "#FE5403"],
} as const;

export type Team = 0 | 1;
interface Player { id: number; team: Team; slotIdx: number }

export function teamColor(team: number, own: Team) {
  return team === own ? LABEL_COLORS.player : LABEL_COLORS.enemies[0];
}

/** 深色标牌用浅色衬边，图标本身仍保留配置色。 */
export function darkLabel(hex: string) {
  const rgb = parseInt(hex.slice(1), 16);
  return (rgb >> 16) * 0.299 + ((rgb >> 8) & 255) * 0.587 + (rgb & 255) * 0.114 < 68;
}

export class ReplayColors {
  readonly own: Team;
  readonly self: number | null;
  private byId = new Map<number, string>();

  constructor(players: Iterable<Player>, own: Team, self?: number) {
    this.own = own;
    const sorted = [...players].sort((a, b) => a.slotIdx - b.slotIdx || a.id - b.id);
    const friends = sorted.filter(p => p.team === this.own);
    this.self = friends.find(p => p.id === self)?.id ?? friends[0]?.id ?? null;
    const { player, allies, enemies } = LABEL_COLORS;
    let ally = 0, enemy = 0;
    for (const p of sorted) {
      const color = p.team !== this.own ? enemies[enemy++ % enemies.length]
        : p.id === this.self ? player : allies[ally++ % allies.length];
      this.byId.set(p.id, color);
    }
  }

  key(team: Team) {
    return team === this.own ? "own" : "enemy";
  }

  name(team: Team) {
    return (team === 0 ? "Alpha" : "Bravo") + (team === this.own ? " · 我方" : " · 敌方");
  }

  player(id: number, team: Team) {
    return this.byId.get(id) ?? teamColor(team, this.own);
  }
}
