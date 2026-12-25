# 战斗模拟预览

在本地沙盘摆好单位，按平常的方式选择改装，再点「战斗模拟」。开局暂停时，选中单位可以改装，也可以给运输车配载并修改班组。按 N 打开增援，连续点选后用队列里的「改装」逐个调整，最后点地图派出。队列按改装后的实际人数和座位重新配载，坐不下的班组步行。

首次开始或单步时会记下开局，包括已经确认的改装和配载。「局面」可以回到这个时点。返回部署后保留沙盘原来的方案，局内改动不会写回。推演只在本机运行，进入前需要退出联机房间和回放。

部分炸弹、巡航导弹和其他特殊弹药暂未接入结算。改装窗口和增援队列会列出这些弹药。单位仍可入场，只有已接入的武器可以开火。自由空战只取消固定翼的费用、出动排队、数量、燃油和弹药限制。

## 本地构建

在仓库根目录用 Node.js 24 执行以下命令。

```sh
npm ci
npm run test:combat
npm run build:preview
npm run preview:combat -- --port 5207 --strictPort
```

产物在 `dist-combat-preview/`，可以由普通 HTTP 静态服务器托管，支持子目录。使用独立端口时浏览器本地存储分开，已有沙盘可用导出和导入迁移。静态包使用北约军标，不包含游戏标牌、原始数据库、调试接口或同步服务。普通 `npm run build` 仍只构建 `dist/`，不会打开战斗入口。

- [半岛沙盘](http://127.0.0.1:5207/#baltiisk-peninsula/3d)
- [双机拦截](http://127.0.0.1:5207/?combat=mixed&trial=intercept#baltiisk-peninsula/3d)
- [六对六自由空战](http://127.0.0.1:5207/?combat=mixed&trial=airshow#baltiisk-peninsula/3d)

沙盘全量回归包含同步服务测试，需另行执行 `npm ci --prefix server` 和 `npm test`。构建和运行战斗预览无需安装或启动同步服务。

本地调试用 `npm run combat`，默认端口 5197。可用 `COMBAT_PORT` 改端口，`COMBAT_LABELS` 指向本机已有标牌目录。调试时可通过 `window.sb.combat` 操作本地推演。

## 更新单位数据

预览直接读取 `combat/data/cards.json`。更新 `public/units.json` 时，用对应版本的本机数据执行 `node combat/derive.mjs /path/to/data/game`，然后复跑 `npm run test:combat` 和预览构建。生成器只写出战斗所需字段。单元测试从沙盘可见的槽位枚举组合，核对属性、能力和弹药覆盖。构建检查单位目录的摘要，拒绝旧表配新目录。
