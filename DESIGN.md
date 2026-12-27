# 沙盘外观开发

默认外观沿用当前沙盘。全局战况是紧凑间距和数据层级的参考，黑海岸的低多边形树林是场景质感的参考。两者各有自己的绘制技术和比例，共用一套本机外观配置。

## 先试一个改动

运行 `npm run dev`，打开开发地址下的 `/design#black-coast/3d`，点「近看树林」。「侧排棋子」「圆树冠」「象牙面板」「爆燃」可以任意组合。「还原」恢复默认外观。棋子和战况卡使用示例数据，地图、标绘、规划和回放均为真实应用。**在地图上作出的编辑仍会写入当前方案，进房后仍然共享。**

修改 [experiments/appearance](experiments/appearance) 下相应的 JSON，再关掉并重新打开该项即可读取。开发页按需读取文件，生产构建没有展示间、样本清单或切换入口。普通开发页也可以在控制台调用 `await sbAppearance.use(["board", "vegetation"])` 或 `await sbAppearance.use([])`，方便在真实回放中核对。选择只在本页生效，刷新恢复默认。当前未开放第三方文件导入。

打开 `/design?fx=burst#black-coast/3d` 会在林缘停在爆燃后 0.24 秒。可试放、暂停、拖动进度和切换半速。暂停后点「爆燃」即可在同一帧对比两种画法。试放和重播会定位镜头，不创建单位或标记。房间内或播放录像时禁用试放，切换外观仍对当前页面生效。

```json
{
  "schema": 1,
  "id": "unit-study",
  "revision": "r2",
  "board": { "renderer": "side", "maxWidth": 154, "gap": 8, "accent": "#f0c786" }
}
```

[外观解析](src/appearance.ts)只接受已知字段，按部位从 `miniature` 继承。每次切换只指定所需的完整组合，同一部位不能重复。配置文件可选已登记的绘制器并修改参数。新增构图、材质算法和资源类型时应在源码中实现和评审。配置不含脚本、URL、业务命令或权限。

## 选择改动位置

| 想改什么 | 从哪里开始 | 保持哪些约定 |
|---|---|---|
| 剪影、名字、战损、压力 | [棋子绘制器](src/board/renderer.ts)、[测量](src/board/piece-geometry.ts)、[样式](src/plate-hud.css) | 剪影、框选点和可点区域对齐。受损、修复和压力变化均不挪动剪影 |
| 同楼排列、选择、遮挡 | [排版](src/board/layout.ts)、[投影和事件](src/board/layer.ts) | 组内按四边占位排列，组间按实际高度避让。折叠时框选包括叠牌背后的班 |
| 战况、成员、临时面板 | [共享样式](src/shell/instruments.css)、[战况模板](src/shell/overview.ts)、[右侧栏](src/shell/rail.css)、[弹层](src/shell-ui.ts) | 保留数字对齐、焦点和草稿。打开成员小图不能挤掉聊天 |
| 树林 | [树冠和材质](src/scene-art/vegetation.ts)、[区块与实例](src/scenery.ts) | 树种、坐标、实例尺寸、地表、视野与林地范围由地图和规则决定 |
| 击毁、烟尘、碎片 | [特效层](src/effects/layer.ts)、[实例批次](src/effects/batches.ts)、[爆燃](src/effects/burst.ts) | 输入限于宿主提供的事件与时刻。禁止从特效反推伤害、遮挡或战场状态 |
| 外观组合、失败回退 | [控制器](src/design/controller.ts)、[切换顺序](src/appearance.ts) | 切换时保留镜头、选区、房间连接、录像时刻、撤销历史。请求迟到时只允许最新组合生效 |

### 棋子

规划和回放各自判断可见性、单位身份、状态和允许的操作。把显示所需字段交给 `createPiece`，隐藏单位不得进入可点击投影。标题和名称采用纯文本。标牌图像通过现有图标解析器生成，在没有本机标牌时使用军标。

绘制器在宿主元素内实现 `measure`、`update`、`dispose`。框选、选中、筛选变暗、开火可同时发生。测量给出相对投影点的四边占位、框选点、点击区、独立名称范围和叠牌偏移。DOM 绘制器要把点击区落实到实际元素，透明留白放行。鼠标按下时通过宿主对象找到单位，框选使用已投影的坐标。业务代码不查找绘制器内部元素。

默认版把损伤图标放在血条上方。实验版将四个部件放在左侧独立位置。新的排版可以选择其他位置。固定镜头下，单位受损不改变自身或同楼相邻班的位置。只有默认版检查损伤图标在血条上方。

### 界面

带顶部微光的面板使用 `.shell-rim`。密集战况和状态表使用 `.instrument`、`.instrument-head`、`.instrument-grid`，局部卡片加 `.instrument-inset`。阵营与健康状态有各自语义。当前象牙色实验只作用于已接入的两类部件，深色底图优先。

右侧常驻内容进入 `#rightRail`，按角色使用 `.rail-head`、`.rail-detail`、`.rail-end`。窄横屏高度不足时允许详情移到聊天左侧。临时浮层用按钮的 `aria-controls` 关联 `.popover`，由宿主处理互斥、Esc 和焦点。房间操作的影响对象和权限继续由原控制器判断。

### 场景和资源

林木工厂按场景持有近远两档几何、材质和纹理，多个区块借用同一组资源。换树时保留实例和矩阵，替换完成后由所有者统一释放。林地范围开启时隐藏树模型，显示真实地表分类。标牌遮罩按图标目录管理，换绘制器继续复用。

切换等待当前指针手势结束，再同步重建受影响的外观和命中信息。准备阶段不持有旧场景引用。坏包保留旧组合。皮肤选择不得进入环境标识、方案、录像、房间消息或无头接口。

### 特效

[回放](src/replay-meshes.ts)把当前帧已有的 `recentKills` 转为击毁事件，提供时刻、种子、平面位置和地面高度。[展示间](src/design/destruction-preview.ts)使用本地时钟和一个固定样例。两处分别持有一个 `EffectsLayer`，都按当前时刻直接取样。绘制器不启动计时器、不读取录像或房间，也不写入视野计算使用的烟幕。

`effects.destruction` 选择默认的 `classic` 或实验版 `burst`。`scale` 为 0.5 到 1.5，`fragments` 为 0 到 12 的整数，控制实验版 3D 碎片和火星对数。新增击毁画法在特效层登记绘制器，并更新外观配置的字段校验。每层首次遇到有效事件才分配资源，沿用回放 5 秒和 64 次击毁的上限。当前两种画法各复用三组实例，切换绘制器、退出回放或清除试放时由该层回收。暂停或回拖时不累积粒子。

## 提交前复核

- 运行 `npm test` 和 `npm run build`。检查生产产物不包含展示间及实验清单。
- 浏览器用例接受本机 Playwright 的入口路径作为首个参数。按需设置 `CHROMIUM_PATH`。例如 `node tests/appearance.browser.mjs /path/to/playwright/index.mjs`。
- `piece.browser.mjs`、`plate-anchor.browser.mjs` 和 `board.browser.mjs` 检查位置、状态组合、长短名同楼、透明区命中和双击。另跑 `planning.browser.mjs` 检查真实地图操作。
- `shell.browser.mjs` 检查宽屏、窄屏和矮横屏。用 `appearance.browser.mjs` 检查拖拽、坏配置和连续切换，用 `shared-review.browser.mjs` 检查五人复盘和换片时迟到的配置。
- `effects.browser.mjs` 检查试放、合成录像切入、暂停换肤和进度回拖。用 `effects.test.mjs` 验证默认位置、确定性、实例容量及释放。
- 固定相同的图标来源、镜头、字体与缩放，对照默认版。软件渲染可设 `TEST_WEBGL=lite` 降低地表网格精度。共享房间测试默认跳过 GPU 绘制，实际外观另由单页浏览器用例验证。
