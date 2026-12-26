<a name="readme-top"></a>

<div align="center">
  <a href="https://basandbox.exusiaiwei.top/">
    <img src="docs/images/cover.jpg" width="100%" alt="断箭沙盘 · Broken Arrow Sandbox" />
  </a>

  <p><strong>浏览器里的《断箭》战术沙盘：开局前和队友摆兵推演，打完拖入回放同步复盘。</strong></p>

  <p>
    <strong><a href="https://basandbox.exusiaiwei.top/">打开沙盘 ↗</a></strong> ·
    <a href="https://www.bilibili.com/video/BV1gDmRzCEFf/">B 站演示</a> ·
    <a href="docs/guide.md">玩家手册</a> ·
    <a href="https://github.com/exusiaiwei/ba-sandbox/releases">更新日志</a> ·
    <a href="docs/development.md">开发指南</a> ·
    <a href="README.en.md" lang="en">English</a>
  </p>

  <p>
    <a href="public/maps/index.json"><img src="https://img.shields.io/badge/Maps-26-F5C273?style=flat&labelColor=102B30" alt="Maps: 26" /></a>
    <a href="public/units.json"><img src="https://img.shields.io/badge/Game%20Data-1.5.0.1-E5B567?style=flat&labelColor=102B30" alt="Game Data: 1.5.0.1" /></a>
    <a href="public/units.json"><img src="https://img.shields.io/badge/Units-392-2A5860?style=flat&labelColor=102B30" alt="Units: 392" /></a>
  </p>
</div>

## ✨ 核心功能

### 2D / 3D 地形、单位库与真实视野

收录 24 张对战地图（含官方占领区与部署区）及 2 张战役地图，支持 2D 俯视、3D 日间实景、战术底图与深色模式。按 <kbd>U</kbd> 从 1.5.0.1 全专精单位库放置单位并切换武器改装，可叠加射程圈与考虑地形、林地和建筑遮挡的真实视野（步兵驻楼按楼高观察），并支持烟幕、补给及拆楼/复原。

![波罗的斯克半岛 3D 实景：选中 M2A2 Bradley 后显示射程圈、林线与建筑遮挡下的真实视野以及右侧单位详情卡](docs/images/terrain-viewshed.jpg)

### Freedom Arrow 回放支持（按需）

原版启动、单位库与图标模式保持原样。只有导入的回放被识别为 Freedom Arrow / ArrowReplay（如 `aaVersion: 0.7.4-fa.1`）时，才按需读取独立的 FA 数据包与 SVG 图标清单，在该回放中显示真实单位属性、阵营与专精卡组（例如中国的“轻合成·空军”“火箭预备·中合成”），并按实体真实归属区分玩家、AI 与场景单位。退出回放或加载原版回放会立即恢复原版数据、图标与显示，不残留 FA 元素；原版回放不会请求 FA 资源。

FA 图标为自包含 SVG：7 幅来自上游自包含原始矢量母版，其余由真实原始 PNG 剪影轮廓描摹，来源与参数记录在[图标清单](public/fa/icons/index.json)。回放解析会结合 FA 私有状态事件与单位记录还原带时间戳的击杀和损失，并按玩家逐席核对终场统计。征服终场优先显示录像结算，中途占点、争夺和摧毁分数标为推算；缺少开局计时或对应剧本规则时不显示猜测值。FA 数据、侦察与结算规则只随识别出的 FA 回放加载，BA 回放继续使用原版数据和 VP 机制。

### 测距通视、飞行时间与机动规划

按 <kbd>L</kbd> 拉线测量距离与直线通视，选定发射单位和弹种后可估算火炮、迫击炮、火箭炮、弹道导弹及空射巡航弹的单发飞行时间。按 <kbd>N</kbd> 基于游戏导航图规划行军路线，可在同一组途经点上直接对比「移动」与「快速移动」的路线差异、公路/越野/穿林占比及预计到达时间。

![波罗的斯克半岛 2D 机动规划：左侧面板对比移动与快速移动用时，地图上标出沿路网规划的行军路线及分段里程](docs/images/route-planning.jpg)

### 多人协作房间与同步回放

支持公开大厅与仅凭链接进入的私密房间，实时同步战术标绘、九宫格坐标报点（如 `H5-6`，指向地图按 <kbd>Y</kbd> 全房高亮）、镜头召集/跟随以及房间聊天。拖入 `.replay.zip` 即可回放对局（单人模式本地解析，房间内自动共享），开启「讲解式」由讲解师统一控制进度与镜头，听众可随时自由观察再一键跟回，配合双色战损/占点时间轴与自定义阵营配色复盘。

![黑海岸 3D 联机回放：房间同步讲解式下叠加坐标报点高亮、战术标绘与底部战损占点时间轴](docs/images/replay-briefing.jpg)

## 🚀 快速开始

### 在线使用

直接访问 [basandbox.exusiaiwei.top](https://basandbox.exusiaiwei.top/)。单人标绘按地图保存在本机浏览器（IndexedDB），支持 `.json` 导出与合并导入；游戏回放默认位于 `%USERPROFILE%\AppData\LocalLow\SteelBalalaikaStudio\BrokenArrow\Downloads\Replays`，整包拖进页面即可解析。

### 本地运行

需要 Node.js 22.18+ 或 24。仓库已内置打包好的地图、导航图和单位库，无需本机安装游戏：

```bash
git clone https://github.com/exusiaiwei/ba-sandbox.git
cd ba-sandbox
npm ci
npm run dev
```

打开 `http://localhost:5180/` 即可使用全部单人功能。如需多人房间与共享回放，另开终端从仓库根目录启动同步服务（Vite 会自动将 `/ws/` 转发到 `1234` 端口）：

```bash
npm ci --prefix server
npm start --prefix server
```

执行 `npm test` 运行测试套件，`npm run build` 构建纯静态站点到 `dist/`。

## 📚 文档与资源

| 主题 | 入口 |
| --- | --- |
| 使用与操作 | [玩家手册](docs/guide.md) · [快捷键](docs/guide.md#keys) · [飞行时间](docs/guide.md#flight) · [机动规划练习](docs/guide.md#routes) |
| 协作与复盘 | [房间与报点](docs/guide.md#rooms) · [讲解式](docs/guide.md#lecture) · [回放与配色](docs/guide.md#replays) · [B 站演示视频](https://www.bilibili.com/video/BV1gDmRzCEFf/) |
| 开发与数据 | [开发指南](docs/development.md) · [导航与计时原理](docs/development.md#routing) · [地图与单位数据](docs/development.md#data) · [源码索引](docs/development.md#source) |
| 署名与反馈 | [素材署名](CREDITS.md) · [提交问题](https://github.com/exusiaiwei/ba-sandbox/issues) |

<p align="center">
  <a href="#readme-top">回到顶部 ↑</a> ·
  <a href="https://basandbox.exusiaiwei.top/">打开沙盘 ↗</a>
</p>

## 许可

沙盘的原创前端、服务端和计算工具采用 [MITNC-1.0](LICENSE)。地图、单位数据、模型和其他第三方素材不在这份许可范围内。素材来源和署名见 [CREDITS.md](CREDITS.md)。
