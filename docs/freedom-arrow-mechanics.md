# Freedom Arrow 0.9.15 与断箭原版：回放重算机制差异审计

> 审计日期：2026-12-26
>
> 对象：本机 Freedom Arrow **0.9.15** / 断箭 **1.5.0.2**，以及 `feat/freedom-arrow` 分支中的按需 FA 适配。
>
> 目的：分清回放里哪些结论来自服务端实录、哪些由沙盘重新计算，并列出 FA 对后者已经确认的改动。本文是机制审计与实现依据，**不表示这些机制已经全部兼容**。

## 0. 结论摘要

1. **最高风险是阵营视角下的可见性推断。** 沙盘在 [replay.ts](../src/replay.ts) 的 `computeTeamSpotted()` 中用逐帧纯函数重算“谁发现了谁”，并据此隐藏未点亮敌军。FA 运行时直接改写了同一套底层 FOW 配置：林地/建筑隐蔽、开火暴露、已点亮惩罚、林地阻光曲线都与沙盘当前写死的数值不同；还通过 Harmony 补丁对**地面目标**的发现距离设置上限，并把补给堆的 `AntiVisible` 固定为 `0.4`。
2. **FA 数据包已经修正了静态单位属性，但这不足以修正公式。** `public/fa/units.json` 已包含 FA 最终的单位隐蔽基值、观瞄三档、烟幕弹药时长、装甲、速度、武器改型等；例如原版 550 个已有单位中有 152 个的 `Stealth/CurrentStealth` 被 FA 修改。问题在于沙盘仍把 FA 的原始观瞄直接当发现距离，并继续乘原版的 `2× / 2× / 1.5` 等因子。审计还发现 `computeTeamSpotted()` 把原始 `Stealth/AntiVisible` 直接放在除数一侧，而仓库自己的视图预设与 FA 运行时都把该原始值视为越小越隐蔽；对非 1 隐蔽目标，现有重算方向可能连原版语义都不一致（见 §3.1、§3.7）。
3. **沙盘缺少 FA/原版引擎的有状态点亮模型。** 安装的 FA 运行时诊断直接读取目标 FOG 组件的 `antiVisible`、`flash`、`spotted` 与观察者 `opticsGround`。沙盘的发现函数每帧从零计算，只用一个“最近 1.4 秒内开过火”的布尔代理 `firing`，没有已点亮惩罚、逐武器闪光值或状态持续/衰减。
4. **并非所有回放结论都同样危险。** 轨迹、开火事件、HP、压力、故障、弹药、热诱、IFV 补给与终场阵亡等是实录或由实录直接采样；在它们的基础上不再二次模拟伤害就不会引入公式误差。风险集中在可见性、未点亮隐藏、烟幕落地/持续推断，以及任何未来新增的“命中率/伤害/拦截”预测。
5. **当前按需隔离仍应保留，但 FA 回放不能宣称“完整机制兼容”。** 在建立并标定 FA 机制档案前，最安全的降级是：只展示实录事实，不用未经校准的发现结果隐藏单位，并明确标注“视角点亮为未验证推算”。

## 1. 证据来源与可信度

| 级别 | 来源 | 用途与限制 |
| --- | --- | --- |
| **A · 当前安装运行时** | 本机 `Mods/FreedomArrow.Runtime.dll`（SHA-256 前缀 `16A0F348F799B757`）反编译的 `DetectionConfig`、`SpottingCap`、`MissileHitChance`、`CoverDamage` 等；`UserData/FreedomArrow/*.json` 的有效配置；`diagnostics/runtime-*.jsonl` 的实际安装记录 | 直接证明 0.9.15 写了哪些字段、补丁挂在哪个游戏函数上。反编译仅用于核对，不提交进仓库 |
| **B · 回执与生效表** | `runtime-receipt.json`（包 `freedomarrow.gameplay`，版本 `0.9.15`，24 张表、215241 处变更）；把回执应用到原版表后的最终行；本项目 `public/fa/units.json` | 精确证明数据最终值。具体如何进入封闭的原生战斗公式仍需 A 或受控实验佐证 |
| **C · 上游公开源码快照** | `Cole-Graham/freedom-arrow` 的 `codex/pla-development`，提交 `be49cdd…`，`releases/0.6/source/runtime-qa/` 与合同 JSON | 解释字段语义与公式设计意图。快照早于本机 0.9.15，**旧版数值不能当作当前值**；当前值一律取 A/B |
| **D · 沙盘既有逆向实现** | [heightfield.ts](../src/heightfield.ts)、[replay.ts](../src/replay.ts)、[flight.ts](../src/flight.ts)、[cruise.ts](../src/cruise.ts) 的注释、常量和测试 | 说明沙盘现在假定什么。这些是对原版引擎的近似复现，不是 FA 的规则 |
| **E · 待验证推断** | 把 FA 参数代入沙盘已知原版公式所得的后果 | 用来排优先级与设计实验，不应当作已经实测的 FA 行为 |

本次审阅过本机 0.9.15 的运行时诊断文件，但最近一次会话停留在菜单/大厅，没有实际对局，因此**没有采集到 `spot_range` 实战样本**。好在本机 0.9.15 已内置相应诊断输出，见 §6.3，可直接用于下一阶段标定。

## 2. 沙盘回放到底重算了什么

### 2.1 以实录为准的部分

| 回放内容 | 数据性质 | 实现位置 | 对 FA 的含义 |
| --- | --- | --- | --- |
| 单位生成/回收、位置、朝向、高度、运输/驻楼迁移 | 服务端网络流实录 | `parseReplayStream` → `ReplayUnitTrack`；`sampleUnitAt` 仅插值 | 不应再按物理或规则模拟 |
| 开火、导弹轨迹、终场阵亡、占点、经济、拆楼 | 网络流/模型实录 | `ReplayShot`、`ReplayMissileTrack`、`ReplayKill` 等 | 不需要验证原版弹道/伤害公式才能播放 |
| 血量、压力、四部件故障、随车补给、热诱余量、弹药耗尽 | 从 `0xdd` 等状态同步包采样 | `sampleUnitStatus()`，[replay.ts:1804](../src/replay.ts) | **优先使用**；即使 FA 改了伤害/压制/APS 公式，实录结果仍是游戏真实发生的事 |
| 步兵满编人数 | FA 数据包提供 `men`；存活人数由 HP 比例折算 | `squadAliveMen()`，[replay.ts:1796](../src/replay.ts) | 满编数来自生效表；存活人数是估算，不等同于服务端逐兵实录，标为“约/推算”更严谨 |
| 玩家卡组、阵营、终场 `Destructions/Losses` | `replay_model.json` | `parseReplayStream` | FA ArrowReplay 不写 `UnitDeaths`，时间点击杀/阵亡不能由终场汇总反推 |

### 2.2 由沙盘公式重算或推断的部分

| 回放显示/结论 | 当前做法 | 代码 | 风险 |
| --- | --- | --- | --- |
| 切到某阵营后敌军是否“已点亮”、哪些敌军被隐藏 | 逐帧枚举观察者/目标，按隐蔽、林地/建筑、开火代理、观瞄、3D 通视重算 | `computeTeamSpotted()` [replay.ts:2210](../src/replay.ts)；`syncTeamVision()` [replay-view.ts:414](../src/replay-view.ts) | **最高**；错误会直接隐藏真实可见单位或展示不应看到的单位 |
| 敌军补给堆是否被看到 | 用观察者地面视野作为最大距离，再做地形/烟幕通视 | `computeTeamSpotted()` 的 `spottedSupplies` 循环 | **高**；未计 FA 给补给堆设置的隐蔽 |
| 地形/建筑/林地/烟幕遮挡及所需观瞄 | 高程场逐米射线，累计地形距离、穿林额外成本、穿烟额外成本 | [heightfield.ts:8-33](../src/heightfield.ts)、[heightfield.ts:110-128](../src/heightfield.ts)、`viewshed/lineOfSight` | **高**；林地阻光被 FA 直接改参数；烟幕穿透是否仍为原值待实测 |
| 林/楼隐蔽的 UI 提示与视野热力图 | 写死“林中隐蔽 ×2”，视图外圈倍率默认 `1`、内圈 `3`，上限 `MAX_ANTI_VISIBLE=1.5` | [plate-hud.ts:58](../src/plate-hud.ts)、[fog-scan.ts:21-31](../src/fog-scan.ts)、[heightfield.ts:356](../src/heightfield.ts) | **高**；即使不隐藏单位，可见的“×2”徽记、单位卡“林楼×2”和覆盖图都仍按原版写法显示 |
| 某单位此刻是否在开火（影响暴露） | 最近 `1400 ms` 内存在该单位的 `WeaponShot` 即 `firing=true`；暴露只乘固定 `1.5` | [replay.ts:1902](../src/replay.ts)、[replay.ts:2278-2279](../src/replay.ts) | **高**；只是闪光/开火状态代理，不读取逐武器 `FlashPerShot`，也没有引擎惩罚状态 |
| 火炮/迫击炮烟幕何时落地、持续多久、半径多大 | 从开火事件与仰角/速度估算落地时刻；半径与持续时间取当前弹药表 | [replay.ts:1285-1305](../src/replay.ts)；FA 回放使用 FA 包的 `artillerySmoke` | 中；数据部分已随 FA 包更新，落地时刻是估算，非实录烟云实体 |
| 单兵/载具自身发烟 | 从技能事件推断位置，写死持续 `30000 ms`、半径步兵 `30`/载具 `35` | [replay.ts:1310-1338](../src/replay.ts) | 中；不是来自 FA 表的参数，若 FA 修改自身烟幕即失真 |
| 飞行时间、固定翼巡航时间、机动路线/耗时 | 用原版逆向的曲线/常量/模拟步长重算，输入部分来自 FA 数据包 | [flight.ts](../src/flight.ts)、[cruise.ts](../src/cruise.ts)、[route.ts](../src/route.ts) | 中；属于**事前规划估算**，不是回放过去事实；FA 的高级弹道/特性支持有限 |

## 3. 核心：发现、隐蔽与视野

### 3.1 沙盘当前公式

`computeTeamSpotted()` 对每个非运输状态的敌方单位计算：

```text
cover  = 飞机/直升机 ? 1 : 驻楼 ? 2 : 位于林地 ? 2 : 1
reveal = firing ? 1.5 : 1
mult   = max(1 / 1.5, baseStealth × cover / reveal)
maxR   = max(45, 观察者观瞄 / mult)
```

- `baseStealth` 取 `trackUnitDef(e.track).stealth`，在 FA 会话中已是 FA 最终单位表的值。**注意这里的原始值越小表示越隐蔽**：FA 有效表/安装运行时把步兵原始 `AntiVisible` 从约 `0.571` 降为 `0.5`，把补给堆设为 `0.4` 并注释为“UI stealth 2.5（raw 0.4）”，即 UI 隐蔽约为 `1/raw`。当前代码却把它放在除数分母 `optics / (baseStealth × cover / reveal)`，使更小的原始值反而得到更大的发现范围；这与仓库自身 [overlay.ts:32-37,951-961](../src/overlay.ts) 的“隐蔽 1.75 对应 outerMul=1.75、预算 optics/1.75”方向相反。此内部矛盾是**代码事实**，对引擎实际方向的影响列为最高优先级受控实验（§3.7）。
- 观察者观瞄：平面目标用地面档（低空目标可切低/高空档）；对地固定翼目标地面档；对低空飞机/直升机等使用对应低/高空档。固定翼目标忽略林地遮挡。
- 只有在 `maxR` 内且 `lineOfSight().visible` 为真、`requiredOptics <= maxR` 才算点亮。
- **函数没有记忆**：同一帧结果只依赖当前位置、开火代理、静态数据与地图；没有“上次已点亮”“建筑内惩罚”“闪光能量”等状态。

同一套隐蔽假设也出现在视野热度图与部队联合迷雾：外圈默认按开阔目标，内圈写死 `3.0`。截至上游 `a76279c`，联合迷雾的覆盖图采样已重构到 [team-fog.ts](../src/team-fog.ts)、[fog-sampler.ts](../src/fog-sampler.ts) 与后台 worker，并由 [fog-scan.ts:21-31](../src/fog-scan.ts) 的 `groundScan()` 固定 `outerMul: 1`、`innerMul: 3`。这次重构改变的是性能与缓存，**没有把原版 FOW 参数改为可配置档案**；而且 [replay-view.ts:426-429](../src/replay-view.ts) 的 `spottedUnits/spottedSupplies` 仍直接来自逐帧 `computeTeamSpotted()`。因此它不仅是“隐藏/显示”的阈值，也影响可见扇区形状。

### 3.2 FA 运行时实际覆盖的 FOW 配置

反编译当前安装的 `FreedomArrow.Runtime.dll → FreedomArrow.DetectionConfig`：

- `Install()` 读取 `<FA>/detection-config.json`，通过 Harmony 在 `EcsLoader.InitBattleSequentialSystem` 前后写入/恢复 `GameConfig.Instance.FogOfWarConfig`。
- `Read/Write()` 直接读写 `MaxFlashValue`、`SpottedPenalty`、`SpottedPenaltyBuildings`，以及 `VisibleTerrainType` 中 `Forest=2` 的 `Cover/Opacity/Multiplier` 和 `Buildings=3` 的 `Cover`。
- 失败时恢复 `vanilla` 配置，因此这些覆盖只在 FA 运行时判定已应用时生效；分析 FA 对局就必须使用 FA 档案。

本机 `detection-config.json` 的 0.9.15 目标值与沙盘写死值对照：

| 引擎字段 / 现象 | 沙盘当前假定（原版逆向） | FA 0.9.15 安装值 | 判定与后果 |
| --- | --- | --- | --- |
| 林地 `Cover` | `2.0`（`FOREST_COVER`，以及 `computeTeamSpotted` 的三元表达式） | **`ForestCover = 3.0`** | **已确认不同。** 对林中地面目标，FA 的隐蔽乘数由 2 提到 3；沙盘会高估其在林中的可发现距离/可点亮程度。UI“×2”和热度图外/内圈倍率也不对 |
| 建筑 `Cover` | `2.0`（`BUILDING_COVER`、`e.inBuilding ? 2`） | **`BuildingCover = 3.5`** | **已确认不同。** 驻楼目标隐蔽乘数 2→3.5；沙盘可能把楼内敌军算得更容易被点亮 |
| 开火闪光上限 | `firing ? 1.5` 且 `mult` 下限 `1/1.5`；另有 `MAX_ANTI_VISIBLE=1.5` | **`MaxFlashValue = 2.2`** | **字段覆盖已确认，语义映射高概率。** FA 允许更大的闪光信号；沙盘固定 1.5 很可能低估开火暴露。精确公式需用引擎 `flash` 值标定 |
| 已点亮惩罚（普通） | **未实现**；每帧无状态重算 | **`SpottedPenalty = 2.2`** | **已确认不同/缺失。** 引擎目标 FOG 有 `spotted` 值，FA 明确调整其参数；沙盘既没有该数值也没有持续状态 |
| 已点亮/闪光在建筑中的惩罚 | **未实现** | **`SpottedPenaltyBuildings = 2.2`** | 同上；FA 单独调整建筑内目标的状态参数，沙盘仅用固定 `cover=2` 代替全过程 |
| 林地阻光 `Opacity` | `-15.0`（`FOREST_OPACITY`） | **`ForestOpacity = -7000000.0`** | **已确认不同。** FA 直接改写林地采样成本公式的两个输入 |
| 林地阻光 `Multiplier` | `0.75`（`FOREST_MULTIPLAY`） | **`ForestMultiplier = 100000.0`** | 同上；影响不是几个百分点，而是分段形态改变（见 §3.3） |
| 最远强行发现 / 隔林射击阈值 | `MIN_DETECT_DIST=45`、`MAX_SHOOTABLE_FOREST=45`、`MAX_ANTI_VISIBLE=1.5` | 当前 `DetectionConfig` 未覆盖这些字段 | **未发现 FA 直接修改的证据**；仍需确认是否有其他补丁/数据间接改变。不要误把 `MaxFlashValue=2.2` 当成 `MAX_SHOOTABLE_FOREST` |
| 烟幕阻光 `Opacity/Multiplier/Height` | `1.0 / 3.0 / 20 m`；成本 `m(m+1)1.5+m` | 当前 `DetectionConfig` 只写林地与建筑字段，未见烟幕覆盖；FA 运行时诊断也没有烟幕 opaque hook | **未发现直接改公式**。但弹药 `SmokeDuration` 等数据有变，且仍应以实测确认烟幕穿透高度/成本是否保持原版 |

### 3.3 林地阻光：同样的累加模型，代入 FA 参数后形态完全不同

沙盘注释称其 `forestTotalCost(m)` 等价于原版 `FilterCore` 的逐米累加：

```text
forestCost(m) = Σ[n=1..m] max(1, Opacity + Multiplier × n)
```

原版参数 `(-15, 0.75)` 时，前 21 m 每米成本 1，之后成本逐渐升高；这是当前代码的精确公式。FA 直接把这组输入改成 `(-7_000_000, 100_000)`。若引擎仍用同一累加式，则阈值从约 21 m 移到约 70 m：

| 视线在 15 m 林冠内的累计穿林厚度 | 原版参数下的 `forestCost` | FA 参数代入同一式的推断值（E 级） |
| ---: | ---: | ---: |
| 10 m | 10 | 10 |
| 21 m | 21 | 21 |
| 30 m | 61.5 | 30 |
| 45 m | 264 | 45 |
| 70 m | 976.5 | 70 |
| 71 m | 1014.75 | **100070** |
| 80 m | 1392.75 | **5500070** |

含义（待受控回放确认）：

- 若推断成立，FA 在约 **70 m 以内**的穿林路径几乎只计几何距离，阻光反而比沙盘当前算法的中段更弱；沙盘会在 22–70 m 范围错误增加额外成本，可能把实际可见目标判为被树林挡住。
- 超过约 **70 m** 后每多穿 1 m 成本增加约 `100000` 级别，近似一道硬阈值；沙盘原版渐进式成本会严重低估长距离穿林后的遮挡，可能把不可见目标算成可见。
- 表值是**模型代入推断**，不是实机测得；原生 `FilterCore` 是否对超大浮点数有截断/不同遍历需要实验确认。但其量级与断点足以证明：**不能继续用原版 `-15/0.75` 计算 FA 视野**。

### 3.4 观瞄上限：FA 新增了一层原版沙盘没有的后处理

反编译当前安装的 `FreedomArrow.SpottingCap`：

- 在 `FogOfWarUnit.CreateFilterTaskForTarget` 的 `maxDistance` 参数前注入 `CapBefore`。
- 从观察者的 `FogOfWarComponent` 读取原始地面观瞄 `opticsGround`，查 `spotting-caps.json → OpticsGroundCaps`。
- 若 `maxDistance > cap` 且目标是地面目标，就把传给原生过滤任务的 `maxDistance` 截为 `cap`；目标带直升机、固定翼或引信组件时视为空中/引信目标，**不截断**。
- 这张表只处理地面发现上限。空中目标的低/高空观瞄使用原值；卡片只把地面档显示为截断后的值。

本机 0.9.15 的有效表：

| 观察者原始地面观瞄 | 地面目标的距离上限（引擎原始值，界面显示约 ×2） |
| ---: | ---: |
| 0 | 0 |
| 50 | 50 |
| 550 | 1075 |
| 800 | 1075 |
| 1050 | 1075 |
| 1375 | 1075 |
| 1950 | 1075 |
| 2500 | 1300 |
| 4650 | 2000 |
| 5250 | 2250 |
| 6400 | 2750 |

说明表中并非所有键都“向下截”：例如原始 `550 → 1075`、`800 → 1075` 比原值大，而只有当原生 `maxDistance > cap` 时才截；因此这是“最终范围的天花板”，不是把观瞄统一改写成 cap。正确顺序应是先在原生公式中得到 `maxDistance`（可能包含观瞄、雷达、目标状态等），再仅对地面目标应用上限。沙盘当前直接 `maxR = max(45, optics / mult)`，既没有后处理，也没有原生中间量。

对本项目 FA 数据包的静态对照：

- `public/fa/units.json` 的可见记录中，有 **92 个地面观察者**（47 个车辆、45 个步兵/班组）的原始 `vision[0]` 高于本表同键的 cap：其中原始 `1950→1075` **64 个**、`1375→1075` **25 个**、`2500→1300` **3 个**。沙盘的 `computeTeamSpotted()` 对非直升机/非固定翼观察者正是直接使用 `vision[0]` 作为范围预算，因此会把这批观察者对地面目标的距离算得过远；对空中目标则不能套此 cap。固定翼/直升机在沙盘里另走低/高空档，未计入这 92 个地面观察者。
- 典型地面观察者：ZTZ-100 `1375→1075`；Lynx Recon、大量解放军侦察组/前观组/狙击组、Type 100 CSV 等 `1950→1075`；Humvee LRAS3、Stryker RV、M981 FISTV 三个 `2500→1300`。数据包中还有观瞄更高的固定翼平台（如 WZ-7、RQ-4 的 `6400→2750`），但它们不在这 92 个地面观察者内，不能把固定翼的地面档直接套进地面公式（原版/FA 的空中观察路径上限是否也不同，需单独实验）。
- 这只是静态光学档位。引擎在运行时可能再乘雷达、干扰、目标状态等，最终应以 `SpotRange` 诊断的真实 `maxDistance` 为准。

### 3.5 补给堆不是“无隐蔽目标”

FA 上游 `SupplyStealth.cs` 及当前安装运行时说明：

- 原版补给缓存没有单位行可填隐蔽；FA 在 `LateUpdate` 中把活跃 `SupplySystem._activeSupplies` 的 `FogOfWarComponent.AntiVisible` 写成 **`0.4`**（界面隐蔽约 `2.5`）。
- 本机 0.9.15 运行时诊断实际记录：`supply_bound { "mode": "LateUpdate; no native spawn hooks", "antiVisible": 0.4 }`。
- 沙盘 [replay.ts:2301-2319](../src/replay.ts) 对补给只判断 `maxR = max(45, f.vGround)` 和地形/烟幕通视，**没有乘目标隐蔽**。因此会把补给堆的点亮范围算得过大，最坏可差到约 `1 / 0.4 = 2.5` 倍，且同样没有状态/建筑惩罚。当前 `supply_bound` 诊断只证明安装值，具体如何进入原生发现式仍属于应从 `spot_range` 验证的部分（补给可能不在该日志过滤范围）。

### 3.6 雷达、逐武器闪光与动态修正

这些不是“公式常量”，但会改变引擎实际使用的 `optics`、`flash` 或目标 `antiVisible`，沙盘的静态重算同样没有读取：

- **雷达低空观瞄/武器距离修正**：FA 生效表中原版已有行 `AbilitiesJson` 的 `RadarLowAltOpticsModifier` 4 项、`RadarLowAltWeaponRangeModifier` 3 项被改。例如 `Radar SHORAD` 由 `1.25→1.5`，`Radar LongRange Static` 由 `1.0→2.0`。沙盘 `computeTeamSpotted` 只读取 `def.vision[]` 的静态三档，不检查雷达能力是否开启，也不应用这些倍率。对低空飞机/直升机的发现结论风险高。
- **开火闪光不是统一倍率**：原版已有 `WeaponsJson` 中 `FlashPerShot` 3 行改变：AC-130 Bushmaster2 `0.3→0.75`，R-37 与 AIM-260 `1.0→2.2`。沙盘完全忽略武器差异，只对任何 `WeaponShot` 设同一 `firing` 布尔并乘 `1.5`。对不同武器/连续射击的实际暴露，沙盘至多是粗代理。
- **ECM/诱饵/APS/压制不是可见性的静态属性**：FA 改了 11 项 `DecoyAccuracyMultiplier`（如 `0.85→0.9`）、8 项 `DecoyQuantity`（如直升机 `10→15`）、6 项 `APSQuantity`（如 `4→2`）、10 项 `APSCooldown`（如 `6→10 s`）等。这些主要影响交火结果；回放应直接信任实录的导弹脱靶/命中/热诱/故障/HP，而不是按原版概率解释。如果 UI 显示“还剩几发干扰/APS 为什么没拦截”，需要 FA 能力表与状态，不可沿用原版推算。

### 3.7 一个必须先排除的既有方向问题：原始隐蔽值在沙盘里被反向使用

这是审计中发现的**代码内部不一致**，比参数微调更基础，必须先实验确认，不能直接把它归咎于 FA：

1. 单位表里的 `Stealth` 是原始 `AntiVisible` 量级，不是界面直接显示的“隐蔽倍率”。原版步兵约 `0.571`（UI 隐蔽约 `1.75`），FA 改为 `0.5`（UI 约 `2.0`）；FA 合同写明车辆 raw `1.0`、步兵 `0.5`、狙击 raw `0.333`；FA `SupplyStealth` 设补给 raw `0.4`，注释明确为 UI stealth `2.5`。即 **raw 越小越难被发现**。
2. 仓库自己的 [overlay.ts:44-48,1005-1011](../src/overlay.ts) 视野预设使用 UI 隐蔽倍率作为 `outerMul`：开阔步兵 `1.75`、林/楼步兵 `1.75×2=3.5`、林/楼狙击 `3×2=6`，而 `heightfield.viewshed()` 算 `outerBudget = optics / outerMul`。方向是隐蔽倍率越大，可发现半径越小。
3. 但 `computeTeamSpotted()` 把 raw `baseStealth` 当作乘数后仍除以它：`maxR = optics / ((raw × cover) / reveal)`。以开阔步兵、`optics=900`、`reveal=1` 为例：原版 raw `0.571` → 沙盘得到约 `1576`；FA raw `0.5` → 沙盘得到 `1800`。这意味着沙盘认为 **FA 更隐蔽的步兵反而比原版更容易被看见、发现距离更远**，与 raw 语义及同一仓库的预设方向相反。若正确形式应类似 `optics × raw × reveal / cover`，当前公式相当于把 raw 的效应反了一次，误差随 `1/raw²` 放大（步兵约 3–4 倍量级，具体以引擎为准）。
4. 已有 `tests/vision.test.mjs` 的虚构单位全部设 `stealth: 1`，因此没有覆盖这个问题；它不一定是“原版反编译本来如此”，也可能是既有实现缺陷。LoS 物理阻光部分与这个代数方向问题彼此独立。

**处理建议：** 不修改原版行为前先做受控实测：用同一观察者、同一开阔目标，只改变目标类型（raw 隐蔽不同）测首次点亮距离。若证实引擎按 raw 越小范围越小，则修正应作为独立机制修复，并明确它是否会改变原版回放既有结果；FA 档案绝不能继续沿用错误方向。这个发现也说明为什么不能在没有标定的情况下把 `computeTeamSpotted()` 的结论当作确定事实。

## 4. FA 回执与有效表中的其他改动

以下数字来自把 0.9.15 回执回放到本机解密原版表后的**现有行字段差异**；FA 追加的新单位/新改装/新弹药行不计入“已有行被改”数量。它们是已确认的数据差异，不等于沙盘目前在重算所有这些系统。

### 4.1 与发现直接相关的数据

| 表 / 字段 | 原版已有行中发生变化的数量 | 例子 | 当前 FA 包/沙盘状态 |
| --- | ---: | --- | --- |
| `Units.Stealth` 与 `CurrentStealth` | 各 **152** 行 | 130 个步兵/班组 `0.571→0.5`；Su-57 `0.8→0.666`；M1A2 SEP v2 TUA `0.8→1.0`；另有 `0.8→0.666` 9行、`0.8→1.0` 5行、`0.666→0.8` 4行；B-2 `0.571→0.444` 等 | 原版单位也被重写；`public/fa/units.json` 已用最终 `Stealth`，静态基值在 FA 模式下是最终值。缺少动态修正；并且 §3.7 表明沙盘现有方向可能把“更隐蔽”算成“更容易被发现” |
| `SensorsJson.OpticsGround` | **33 / 36** 行 | Good Optics `875→1375`；Medium `600→800`；Very Good `1000→1950`；Exceptional `1200→2500`；Arleigh Solo `1200→800` | `build_units.py` 已编译进每单位 `vision[0]`；但这是原始观瞄，不是 §3.4 截断后的有效地面发现上限 |
| `SensorsJson.OpticsLowAltitude` | **3** 行 | 3 个 SAM 高空传感器 `2000→2200` | 已进 `vision[1]` |
| `SensorsJson.OpticsHighAltitude` | **4** 行 | 空优机载雷达 `6000→7250`；3 个 SAM 传感器 `2000→2925` | 已进 `vision[2]`；雷达倍率仍未算 |
| `SensorUnitsJson.SensorId` | **49** 行重指向 | 原版单位被改挂到新传感器行 | 编译后的三档一般已反映，但仍需专门断言默认选项/改装全组合 |
| `AbilitiesJson` 的雷达修正 | 光学 4 行、武器距离 3 行 | 见 §3.6 | FA 包不生成“动态观瞄”模型，沙盘未使用 |

### 4.2 烟幕、弹道与武器数据

| 表 / 字段 | 变化 | 说明 |
| --- | --- | --- |
| `AmmunitionsJson.SmokeDuration` | 已有 **8** 行，`30/40 s → 60 s` | FA 包 `artillerySmoke` 中 24 种炮弹全部 `60000 ms`、半径 22 种 `50` 与 2 种 `30`；沙盘炮兵烟幕已使用 FA 包值 |
| 自身烟幕（技能事件） | 沙盘写死 `30 s`、步兵 `30 m`/载具 `35 m` | 未从 FA 表读取；是否被 FA 修改需以游戏技能/实测确认 |
| 炮兵烟幕落地时刻 | 沙盘按发射仰角/弹速估算 | 不是实录烟云生成时刻；FA 弹速、弹道改变会改变误差 |
| `IgnoreCover` | 已有 **184** 行 | 例如弹药 `2: 0.2→0`、`4:0.15→0.3`、`6:0.12→0.0`、`7:0.1→0`；与森林减伤/掩体效果相关，沙盘不回放伤害计算 |
| `OverpressureRadius` | 已有 **111** 行 | 如 `4:5→30`、`6:3.5→20`、`15:6→45`；影响爆炸超压伤害，不是可见性 |
| `Damage` / `Penetration*` / 射程等 | 已有上百行改值；FA 还追加大量弹药行 | 记录结果已发生；单位卡/射程圈若展示 FA 值应取 FA 包，不能重演原版毁伤公式判断实录死亡是否“应该发生” |
| `WeaponsJson` 射击节奏/瞄准 | `AimTimeMin/Max` 各62行、多种连发/装填字段变化；`FlashPerShot` 3行 | 沙盘飞行/射速推演只覆盖原先逆向的一小类；不能据此还原所有 FA 武器时序 |
| `AmmunitionsJson.TrajectoryType` | 已有2行 `30→20`；还有制导/点火等小改 | `flight.ts` 只覆盖若干轨迹类型与线性假设；FA 新增/改变的高级弹道需专门支持，规划时标“估算” |
| `MobilityJson` | 6行；如 Stryker Armored 公路 `100→90`、越野 `50→40`；F-15EX `810→900` | FA 包更新了单位速度；只影响规划/计时，不影响实录轨迹 |
| `ArmorsJson.MaxHealthPoints` | 已有34行 | 例 LAV25A2/Bradley BUSK `16→14`、HMMWV Uparmored `12→10` 等；实录当前 HP 与 FA 包静态值应一致，不做击杀重算 |

### 4.3 战斗结果相关：FA 改了引擎代码，而不仅是数据

以下为当前安装 0.9.15 二进制/配置与运行时可确认的补丁；沙盘目前**不**模拟这些过程，因此不妨碍播放已录轨迹。但若想解释“为什么这一发未命中/没拦截/为什么驻林活下来”，不能套原版规则：

- **导弹命中率被重写（`FreedomArrow.MissileHitChance`，当前 DLL 已反编译核对）**：补丁替换 `BattleSystemHelpers.CalculateMissileHitChance` 并拦截 `SeekerSystem.CalculateMissileDivertion`。0.6 上游注释称原版为 `准确度 × ECM × 闪光弹复合项 × 压制`，每次新热诱再掷一次；FA 改为平坦叠加公式，并让重掷不复合。当前 0.9.15 反编译还可见对部分导引头（`Seeker` 10/50）忽略压制项等分支。沙盘不预测命中概率，故只影响任何“本应命中”的推断，不影响已录导弹轨迹。
- **林地步兵减伤（`FreedomArrow.CoverDamage` + `CoverDamagePolicy`，当前 DLL 已反编译）**：FA 在 `BattleSystemHelpers.CalculateHitDamage` 的原版结果上，对位于 `TerrainType.Forest` 的步兵再乘 `1 − (1 − ForestDamageTaken) × (1 − IgnoreCover)`；`game-config.json` 给 `ForestDamageTaken=0.55`。上游 0.6 注释原版步兵伤害没有地形因子。这与 184 行 `IgnoreCover` 数据改动相互配套。回放 HP 仍是实录，所以不能拿原版伤害去质疑实录掉血。
- **导弹/弹药可被拦截且更耐打**：运行时诊断 `projectile_health_installed {"health":5}`；上游注释原版为1。这会改变拦截结果，沙盘不重算。
- **压制/移动/建筑/运输伤亡等全局设置**：当前 `DetectionConfig` 写 `BuffConfig.MinorMobilityMultiplier=0.4`、`Shocked/Panicked MovementSpeedMultiplier=0.7/0.4`（上游0.6注释原版约0.6/0.2）、`StressRecoveryMultiplier=0.33`、`InfantryDmgModFloor=1`、`PerSoldier=0`、`MAX_FLARES_COUNT_MISSILE_REROLL=4`（上游注释原版1）。运输工具阵亡时地面/低空直升机货物致死率设为100%（当前代码日志注明原版30/50/100/100）。这些都会影响游戏过程，但回放中的轨迹/HP/压力/热诱余量是结果；沙盘目前不预测这些，不应据原版公式给出“合理/不合理”的结论。
- **其他战斗编排补丁**：0.9.15 运行时诊断还记录 `same_unit_claim_installed`（63 种武器、0.5s 占用、发射器制导）、`missile_deconflict_installed`、`sead_overkill_installed`、`sead_retarget_installed`、`intercept_lead_installed`（直接瞄准高炮/高射机炮前置修正）、`aa_cooldown_installed`、`dazzler_installed`（904/948/1083/1275/1446 等）、`spaag_weapons_installed`、`nlos_laser_hold_installed`。这些是 FA 对战果的真实改写，也说明“按原版弹道/概率重新解释实录事件”会有系统性偏差。它们不在当前沙盘重算路径中，优先级低于可见性，但新增任何战果预测前必须先建模。

## 5. 风险分级与玩家可能看到的错误结论

| 优先级 | 差异 | 沙盘当前可能给出的错误结论 | 建议的立即措施 |
| --- | --- | --- | --- |
| **P0 · 既有实现** | raw `AntiVisible` 被放在除数侧，与仓库预设及 FA 数据语义相反（§3.7） | 越隐蔽的步兵/狙击/飞机反而被算得越容易被发现；FA 把步兵 raw 再调低会扩大偏差 | 单独做受控实验；FA 档案绝不沿用未验证方向；是否修原版需独立 bugfix 与回归决策 |
| **P0** | 林地阻光参数 `-15/0.75 → -7e6/1e5` | “隔着这片林本来只能看到一点/应该完全看不见”与实际相反；视野热度图形状失真 | FA 回放暂停使用该公式决定隐藏/可见；列入第一号标定实验 |
| **P0** | 发现距离直接取原始观瞄，无地面 cap | 高观瞄观察者被算成能看到远超 FA 实际上限的坦克/步兵；如6400档最坏超过2倍 | FA 档案读取 caps 表，仅在原生范围结果后对地面目标截断 |
| **P0** | 无 `spotted/flash` 状态；开火代理过简 | 持续对射时把已暴露目标当作重新隐蔽；或把一次射击后长时间保持“开火中” | 从 `spot_range`/受控实验还原状态机前，不自动隐藏敌军 |
| **P0** | 补给 `AntiVisible=0.4` 未计 | 误以为敌方能看到远处补给/补给暴露范围过大 | 标定后加入补给隐蔽；之前不要用迷雾断定补给安全 |
| **P1** | 林/楼 Cover `2/2 → 3/3.5` 与已点亮建筑惩罚 | 林中/楼内目标更容易被沙盘判为点亮；卡面“×2”与 FA 不符 | 参数化 cover；UI提示从档案读取；加入状态验证 |
| **P1** | 雷达低空倍率、动态能力、逐武器闪光 | 低空目标被静态视野误判；连续射击/高闪光武器暴露程度错误 | 增加动态修正层；未支持能力在 UI 标注而非静默忽略 |
| **P1** | 烟幕落点/持续推断、自身烟写死 | 烟墙出现时刻、覆盖区、可见性结论偏差 | 实录能取则取；至少由 FA 数据包驱动已知半径/时长，标“估算时刻” |
| **P2** | `squadAliveMen` 由HP比例折算 | “剩几兵”可能与真实存活人数略有差异 | 标为近似；如协议有逐兵状态再实录 |
| **P2** | 飞行/巡航/路线规划用原版公式 | 规划预计飞行时间/射程与实际有差，但不影响已录轨迹回放 | 保持“估算”措辞；逐类验证 FA 高级弹道；不要包装成实录结论 |
| **非问题** | 轨迹、射击、HP/压力/故障/弹药、终场阵亡 | 这些是实录，不应因 FA 改伤害/命中/拦截公式而“修正”或重算 | 固定为 ground truth；ArrowReplay 无 `UnitDeaths` 就明确不显示 K/D |

## 6. 建议的解决架构与标定方法

### 6.1 机制档案，而不是继续加 `if (isFA)`

建议把“事实来源”和“规则解释”分离：

```text
ReplayFacts（服务端实录：轨迹、事件、状态）
        │
        ├── 直接展示：轨迹/射击/HP/压力/故障/弹药/终场阵亡
        │
        └── 解释器使用 MechanicsProfile
                ├── vanilla：现有原版常量与公式，原样保留做回归
                └── fa-0.9.15：独立档案
                        ├── 静态有效数据（单位、传感器、烟幕…）
                        ├── 检测参数（cover/flash/penalty/阻光/caps/supply）
                        └── 状态机与动态修正（flash/spotted/雷达…）
```

- 原版回放永远默认 `vanilla`，不加载 FA 档案、不改变任何结果。
- FA 回放识别后同时启用 FA 数据包与 FA 机制档案；UI 显示实际采用的档案与版本。
- 机制包应包含来源哈希、覆盖矩阵与验证级别；当前安装 `runtime-receipt` 与若干 JSON 足以生成静态部分，但不能自动代表所有原生代码行为。
- `computeTeamSpotted`、`heightfield`、plate 徽记与视图热力图都从当前档案取参数，不再各自写死 `1.5/2/3.5`。

### 6.2 立即可做的安全降级

在没有完成标定前，FA 回放中：

1. 保留 FA 数据、实录轨迹、实录 HP/状态、卡组与来源标签。
2. **不要默认用当前 `computeTeamSpotted` 的未点亮结果隐藏敌军**；也不要展示“林中隐蔽 ×2”等确定性结论。可以显示所有实录单位并附“FA 点亮/视野推算尚未验证”，或完全隐藏“真实视野/阵营迷雾”按钮并说明原因。
3. 若保留估算视图，显著标“推算（原版公式，不代表 FA 0.9.15）”，默认不据此下结论。不要把未验证的推算与实录事实混在同一视觉层。
4. 不要把 ArrowReplay 缺失的 K/D 用终场汇总或推算补齐。

### 6.3 用引擎自己的诊断做标定（现成入口）

本机 0.9.15 的 `SpottingCap.SpotLog` 已经内置诊断：当目标带有 FOG 组件且 `spotted` 值超过阈值时，以每观察者—目标对最多每2秒写一条 `spot_range`（每次会话上限1500条）到 `UserData/FreedomArrow/diagnostics/runtime-*.jsonl`。字段包括：

```json
{
  "observer": "…", "target": "…",
  "opticsGround": 1375, "antiVisible": 0.5, "flash": 1.0, "spotted": 2.2,
  "maxDistance": 1375, "cap": 1075, "applied": 1075,
  "distance": 900, "beyond": false
}
```

注意：上面是**字段格式示意，数值不是本机实测样本**；本次审计的本地诊断会话没有进入战斗。它的价值是：

- `maxDistance` 是原生过滤任务算出的范围，`applied` 显示再经 FA cap 后的结果，可用于反推隐藏的 stealth/flash/spotted/雷达乘数组合。
- `opticsGround/antiVisible/flash/spotted` 是引擎内部值，可作为公式拟合与回归的真值，而不是靠字段名猜。
- 先录制受控对局：同一观察者/目标在开阔、林地、建筑、开火与不开火、连续开火、被点亮前后、施放烟幕、低空飞行、雷达开关；再对照 `spot_range` 与沙盘推算输出。
- 还应单独验证补给堆与空袭/直升机目标；`SpotLog` 明确跳过空中目标，若补给也不在被记录范围，需要另设小型诊断或受控画面观察。

### 6.4 分阶段实现顺序

| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| **0 · 现在** | 文档化范围；FA 回放停用危险的“自动隐藏未点亮”，保留实录 | 原版与 FA 不再共用未经证实的可见性结论；玩家不会因伪精确迷雾误判 |
| **1 · 静态检测档案** | 从安装配置生成 `mechanics.json`：cover、flash/penalty 参数、林地 opacity/multiplier、optics caps、supply antiVisible；vanilla 常量抽为默认档案但输出完全不变 | 原版全部现有视野/回放测试逐值不变；FA 单元测试验证参数与边界；标定前 UI 仍标明“推算” |
| **2 · 行为标定** | 实现 ground cap 后处理、补给隐蔽、flash/spotted 状态、雷达到低空修正；用 `spot_range` 和受控 FA 录制做差分回归 | FA 回放观察者范围、点亮/丢失点亮时刻与引擎记录在定义误差内一致；未覆盖能力明确降级 |
| **3 · 其他重算** | 烟幕真实时刻/自身烟数据化；任何命中率、伤害、压制、拦截预测分别建档案；飞行/路线保持规划估算 | 每一类交付“实录/数据精确/公式推算/不支持”标签，不把规划当历史事实 |

## 7. 对当前 PR 的定位建议

- **已经可靠的部分**：FA 数据按需加载、阵营/专精/卡组显示、真实图标、实录轨迹与状态、原版路径隔离、归属修正、K/D 缺失明确。`public/fa/units.json` 已包含上述许多静态最终值，可作为未来机制档案的输入。
- **尚不可靠的部分**：FA 回放下的 `computeTeamSpotted` 隐藏逻辑、林/楼隐蔽提示、内圈倍率3与实际烟幕落地推断。它们不是“图标问题”，不应随数据/图标 PR 一并宣称已兼容。
- **最小后续补丁**：先做安全降级与文档范围声明；然后以 `MechanicsProfile` 落地静态检测参数与 cap，再根据 `spot_range` 标定状态机。不要在未验证前悄悄把 FA 参数塞进原版函数后继续隐藏单位——那同样会制造新的错误结论。

## 8. 可复核的原始证据索引

| 证据 | 本机 / 上游位置 |
| --- | --- |
| FA 0.9.15 检测生效配置 | `<游戏根>/UserData/FreedomArrow/detection-config.json` |
| 地面观瞄上限表 | `<游戏根>/UserData/FreedomArrow/spotting-caps.json` |
| 压制/建筑/森林伤害/热诱等全局设置 | `<游戏根>/UserData/FreedomArrow/game-config.json` |
| 检测配置写入、恢复与游戏配置补丁 | `Mods/FreedomArrow.Runtime.dll` → `FreedomArrow.DetectionConfig`（0.9.15 反编译） |
| 地面观瞄截断、空中豁免、`spot_range` 诊断 | 同一 DLL → `FreedomArrow.SpottingCap`（0.9.15 反编译） |
| 补给 `AntiVisible=0.4` | `diagnostics/runtime-20261225-1602327897876-20404.jsonl` 的 `supply_bound`；`FreedomArrow.SupplyStealth` |
| 导弹命中率、林地减伤 | 同一 DLL → `FreedomArrow.MissileHitChance`、`FreedomArrow.CoverDamage/CoverDamagePolicy`（0.9.15 反编译）；上游 0.6 注释用于对照原版 |
| 其他已安装战斗补丁 | 上述运行时诊断的 `*_installed` 记录；`Mods/FreedomArrow.Runtime.dll` 字符串/类型 |
| 回执最终数据 | `<游戏根>/UserData/FreedomArrow/runtime-receipt.json`，`package=freedomarrow.gameplay`、`version=0.9.15`；原版快照与回放后的表逐行比较 |
| FA 可用单位/观瞄/隐蔽/烟幕值 | [public/fa/units.json](../public/fa/units.json)，SHA-256 `1EA76FB2D71B0BEC…` |
| 原版兼容回放算法 | [src/replay.ts](../src/replay.ts)、[src/replay-view.ts](../src/replay-view.ts)、[src/heightfield.ts](../src/heightfield.ts)、[src/plate-hud.ts](../src/plate-hud.ts)、[src/flight.ts](../src/flight.ts)、[src/cruise.ts](../src/cruise.ts) |
| 上游公开研究源码（旧版快照） | `Cole-Graham/freedom-arrow@be49cdd…`：`releases/0.6/source/runtime-qa/DetectionConfig.cs`、`SpottingCap.cs`、`MissileHitChance.cs`、`CoverDamage.cs`、`SupplyStealth.cs` 及 `releases/0.6/*contract*.json` |

> 版本限制：本审计的确定性数值针对本机 Freedom Arrow 0.9.15。FA 后续版本可能改变参数或补丁目标；机制档案必须随版本生成并标明来源。ArrowReplay 的 `aaVersion` 是录制器版本，不自动等于 FA 模组版本，选择机制档案时还需额外确认模组版本。
