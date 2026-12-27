interface OverviewOptions {
  scope: "live" | "full";
  teamA: string;
  teamB: string;
  showCaps: boolean;
}

const escapeText = (label: string) => label.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// 战况外壳只依赖显示选项。统计值与作用范围仍由回放控制器更新。
export function renderOverviewCard({ scope, teamA, teamB, showCaps }: OverviewOptions): string {
  return `
    <div class="rp-kd-card instrument instrument-inset">
      <div class="rp-kd-head instrument-head">
        <div class="rp-kd-title">
          <b>全局战况</b>
          <span id="rpKdMeta">—</span>
        </div>
        <div class="rp-kd-seg" role="group" aria-label="统计区间">
          <button type="button" class="${scope === "live" ? "on" : ""}" data-scope="live">实时</button>
          <button type="button" class="${scope === "full" ? "on" : ""}" data-scope="full">全场</button>
        </div>
      </div>
      <div class="rp-totals" id="rpTotals"></div>
      <table class="rp-vs instrument-grid" aria-label="双方单位数量和点数">
        <thead><tr><th class="t0">${escapeText(teamA)}</th><th>数量 / 点</th><th class="t1">${escapeText(teamB)}</th></tr></thead>
        <tbody>
          ${[
            ["Alive", "AlivePts", "在场", "出动后仍在场的单位，含搭载中的单位。点数按出动时的价值计算。"],
            ["Kills", "KillPts", "击毁", "可归属本方的对敌击毁，按目标价值计点。"],
            ["Losses", "LossPts", "损失", "包含误伤和击毁者不明的损失。"],
          ].map(([key, points, label, tip]) => `<tr title="${tip}">
            <td><b id="rpTeam0${key}"></b> / <span id="rpTeam0${points}"></span></td>
            <th scope="row">${label}</th>
            <td><b id="rpTeam1${key}"></b> / <span id="rpTeam1${points}"></span></td>
          </tr>`).join("")}
          <tr title="出动按次数累计。离场包括已退还和其他未记战损的移除。"><td id="rpTeam0Sorties"></td><th scope="row">出动 / 离场</th><td id="rpTeam1Sorties"></td></tr>
          <tr title="对敌击毁点数除以本方损失点数"><td id="rpTeam0Ratio"></td><th scope="row">点数 K/D</th><td id="rpTeam1Ratio"></td></tr>
          <tr><td class="t0" id="rpTeam0Share"></td><th scope="row">击毁点占比</th><td class="t1" id="rpTeam1Share"></td></tr>
        </tbody>
      </table>
      <div class="rp-kd-track empty" id="rpKdTrack">
        <div class="rp-kd-a" id="rpKdBarA" style="width:50%"></div>
        <div class="rp-kd-b"></div>
        <i class="rp-kd-mid" aria-hidden="true"></i>
      </div>
      ${showCaps ? `<div class="rp-cap-strip" id="rpCapStrip"></div>` : ""}
    </div>`;
}
