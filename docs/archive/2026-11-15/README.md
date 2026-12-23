# Hook 性能研究归档

本轮研究已经结束，候选没有合入生产 Runtime。原始录制与实验输出移到工作区的 `archives/`，小型结构化结果继续保存在原有 `docs/verification/` 日期目录。

| 报告 | 内容 |
| --- | --- |
| [JFR 分析](jfr-optimization-2026-11-15.md) | 原录制、调用路径、编译决策和后续实验假设 |
| [热冷拆分实测](hot-cold-experiment-2026-11-15.md) | 四种变体的独立 JVM、正确性与 JIT 对照 |
| [表布局实测](table-layout-experiment-2026-11-15.md) | record 对照、内存、查询成本和实际游戏检查 |

当前性能说明见 [performance.md](../../performance.md)。原始资料位置及逐文件摘要见[统一归档索引](../../../../docs/archive/2026-11-15/README.md)。
