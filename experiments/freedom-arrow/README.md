# Freedom Arrow 0.9.15 本地规划实验

将自己已有的匹配单位表作为第二个参数传入。命令使用本机文件，无需运行站点。

```sh
node --experimental-strip-types experiments/compare-profile.mjs experiments/freedom-arrow/profile.json /path/to/units.json
```

清单对应 [zanzhz1101 提交 0427876 的数据](https://github.com/zanzhz1101/ba-sandbox/blob/04278766317bf541bcacbfbf6d88f12ec01730f5/public/fa/units.json)。包内游戏构建为 1.5.0.2。单位和专精来自传入文件，按原始字节校验。清单只转录了 mechanics.detection 中现有公式能表达的六项参数，forestMultiplier 映射到 forestMultiplay。其他参数和几何计算沿用当前沙盘。隐藏实体全部排除，包括隐蔽为零的 472 号脚本实体。

示例用固定平地、林格和相同部署检查目录切换与撤销隔离。数值只代表这组假设。原生观瞄上限、雷达、各弹种闪光、历史点亮、额外事件流、占点结算、改装迁移和战斗卡均未接入。没有用真实 Mod 录像验证。该样本不能解释复盘、申领房间或提供战斗推演。

站点构建没有导入这个目录，不分发外部单位文件。删除本目录即可撤下该样本。
