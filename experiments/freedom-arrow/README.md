# Freedom Arrow 0.9.15 本地规划实验

将自己已有的匹配单位表作为第二个参数传入。命令使用本机文件，无需运行站点。

```sh
node --experimental-strip-types experiments/compare-profile.mjs experiments/freedom-arrow/profile.json /path/to/units.json
```

清单对应 [zanzhz1101 提交 0427876 的数据](https://github.com/zanzhz1101/ba-sandbox/blob/04278766317bf541bcacbfbf6d88f12ec01730f5/public/fa/units.json)。包内游戏构建为 1.5.0.2。单位和专精来自传入文件，按原始字节校验。清单只转录了 mechanics.detection 中现有公式能表达的六项参数，forestMultiplier 映射到 forestMultiplay。其他参数和几何计算沿用当前沙盘。隐藏实体全部排除，包括隐蔽为零的 472 号脚本实体。

示例用固定平地、林格和相同部署检查目录切换与撤销隔离。数值只代表这组假设。原生观瞄上限、雷达、各弹种闪光、历史点亮、额外事件流、占点结算、改装迁移和战斗卡均未接入。没有用真实 Mod 录像验证。该样本不能解释复盘、申领房间或提供战斗推演。

站点构建没有导入这个目录，不分发外部单位文件。删除本目录即可撤下该样本。

## 变更与撤回验证

| 场景 | 验证方式 |
| --- | --- |
| 更换单位表或林地系数 | 审核并更新数据摘要或参数，重新运行离线比较。更换系数会改变环境标识，原规划保留自己的结果。 |
| 增加雷达算法或事件流 | 静态清单拒绝未知字段。测试用未实现的雷达和事件声明检查拒绝路径。占点计分也不属于静态规划能力。 |
| 撤下实验 | 从构建输入排除本目录，再运行普通构建和测试。原版仍须拒绝已声明扩展的录像，并保留历史单位表缺失提示。 |

首次接入扩展时，`src/units.ts` 允许其他阵营标识，`src/catalog-validation.ts` 用声明中的白名单校验，站点默认仍限美俄。`src/planning-profile.ts` 负责核对来源并绑定静态参数。`src/environment.ts` 防止从普通旧表入口绕过。`src/replay-raw.ts` 保留录像显式声明的扩展身份，`src/replay-binding.ts` 和 `src/replay.ts` 在选图和直接绑定时拒绝不支持的身份。共享代码没有注册本样本，也不会从无声明的录像猜测 Mod。
