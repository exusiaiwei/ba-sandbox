# 断箭战术沙盘

浏览器里的《断箭》战术沙盘：全部 22 张对战地图，2D 俯视 / 3D 实景，官方占领区和部署区，画箭头、区域、射程圈、标记，测距和通视，
摆放单位（按专精筛选；射程圈 + 考虑地形、林地、建筑遮挡的视野范围，步兵进楼按楼高观察）；
防空警戒区：低空/高空两层被遮挡后的覆盖范围和覆盖比例，开雷达按数据倍率放大射程，拖动防空单位实时比较阵地。
标注存在本机浏览器（IndexedDB），可以导出、导入 `.json`。之后会加多人房间。

## 开发

```bash
npm install
npm run dev        # http://localhost:5180
npm run build      # 输出 dist/，纯静态，可直接放 GitHub Pages 或任意静态服务器
```

## 部署到自己的 VPS

两个容器：nginx（静态网页 + `/ws/` 转发）和房间同步服务（`server/`）。完整步骤、网关配置、备份和更新见 [deploy/DEPLOY.md](deploy/DEPLOY.md)。
自己部署的版本带游戏标牌，要先在本机运行 `../.venv/bin/python scripts/extract_labels.py`。

```bash
npm run package     # 生成 release/ba-sandbox-<日期>-<提交>.tar.gz，交给 VPS 按 DEPLOY.md 部署
DEPLOY_HOST=你的ssh主机别名 DEPLOY_DIR=/srv/ba-sandbox npm run deploy   # 或者从本机直接 rsync 部署
```

本地开发时房间功能需要同时跑同步服务：`cd server && npm i && node server.mjs`（Vite 把 `/ws` 代理到 1234 端口）。

## 地图数据

`public/maps/` 由上级项目的脚本从本机游戏文件生成（需要先只读挂载游戏所在分区）：

```bash
../.venv/bin/python ../tools/export_map.py all        # 高程、地物分类、小地图
../.venv/bin/python ../tools/export_instances.py all  # 建筑和树木的摆放位置、外形包围盒
../.venv/bin/python ../tools/export_objectives.py     # 官方占领区和部署区
../.venv/bin/python scripts/build_units.py           # 单位库（来自 ../data/guide/units.json）
npm run maps                                          # 打包成网页格式（scripts/build_maps.py 顶部有格式说明）
```

网页数据只包含处理后的高程、地物分类、摆放坐标和包围盒，不包含游戏的模型和贴图。

## 距离单位

数据里的射程和地图坐标是引擎单位，游戏界面显示的距离约为它的 2 倍。沙盘内部全用引擎单位，
只在显示距离时乘 `UI_SCALE`（`src/overlay.ts`），所以测距、射程圈标注、单位卡片里的数字和游戏界面一致；射程圈预设也是界面距离。

## 结构

- `src/view.ts`：渲染。一个场景两台相机（2D 正交俯视 / 3D 透视），地形是 MeshStandardMaterial 注入着色。
- `src/scenery.ts`：建筑体块和低多边形树（InstancedMesh，树按 1.5 km 区块按距离剔除）。
- `src/heightfield.ts`：高度采样、射线拾取、通视。
- `src/overlay.ts`：标注、占领点、测距线的贴地绘制和文字标签。
- `src/store.ts`：标注存储（Yjs 文档 + IndexedDB，以后接房间同步）。
- `src/tools.ts`：绘图工具和指针交互。
- `src/backdrop.ts`：地图外的作战室场景（沙盘土层剖面、刻坐标的木框、作战桌和文件），贴图全由 canvas 生成。
- `src/units.ts`、`src/unitui.ts`：单位库、射程圈、单位卡片、图标拖动。视野范围计算在 `heightfield.ts` 的 `viewshed`。

## 测试

内置浏览器面板没有 WebGL。用无头 Chromium 加 SwiftShader 截图验证；开发模式下 `window.sb` 暴露了 view、store、tools 等对象，方便脚本操作。
