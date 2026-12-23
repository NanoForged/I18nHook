# Runtime 表布局实验

此脚本复现 2026 年 11 月的旧版表布局。先按[热冷拆分实验](../hot-cold/README.md)用 `--legacy-source` 准备包含 `Entry` 的旧版源码，作为此处的 `--reference`。当前 Runtime 与旧版的直接对照可以在热冷拆分脚本中用 `--baseline` 完成。

这轮在热冷拆分实验之外比较数据表示，保持公开查询签名、MessagePack v1 格式和不可变快照发布语义。生产 Runtime 不受实验脚本修改。

| 变体 | 改动 |
| --- | --- |
| `baseline` | 当前 Runtime 快照 |
| `plain-classes` | 仅将两个 record 改成具有相同字段的普通 final class，作为对照 |
| `compact-defaults` | 无序号覆盖时，索引值直接保存 fallback String 或 null；有覆盖时保存 Entry |
| `flat-table` | 每类词条表直接持有 keys、fallbacks、ordinals、translations 四个并行数组，取消 ClassTable 到 Index 的包装和所有 Entry 对象，融合词条查找与取值 |

`compact-defaults` 与 `flat-table` 都不为零覆盖词条分配序号数组和译文数组。后者需要为哈希表未用槽位保留四组数组位置，因此减少对象数量不保证总字节数或查询耗时更优。变体修改了多处相关表示，不能把所有差异归因到其中一条 Java 语句。

输入复用热冷实验的真实类身份和原文语料、查询生成器及 JMH 方法；增加 `fullDefaultOnly`，将全部词条的覆盖数设为零。原有 `fullDefault` 是只查询默认译文的负载，表中仍含其他带覆盖词条，二者应分开解释。

确认负载在运行前选定：小包类未命中、完整无覆盖包、完整合成混合、大覆盖、原文键未命中。每个变体和负载运行三个独立 JVM，按轮移动变体顺序；每次预热 3 × 1 秒、测量 5 × 1 秒。沿用 JDK 17、JMH 1.37、单线程、512 MiB 固定堆和 GC profiler。诊断探针及构建必须在计时之外运行。

`TableLayoutProbe` 逐一验证十一种负载和 reset，额外用 ThreadMXBean 检查两个完整包各一百万次查询的分配。加载分配为预热二十次后十次完整加载的当前线程分配均值，包含解码和构造，不是加载耗时。可达表内存使用 javaagent 的 `Instrumentation.getObjectSize` 遍历对象身份去重后的完整对象图，包含 String 与其存储数组，排除 wire buffer、框架和静态字段。此值为该 VM 返回的浅大小之和，不是进程 RSS。

在工作区根目录串行执行：

```powershell
$runner = 'I18nHook/benchmarks/experiments/table-layout/run-experiment.py'
$output = 'I18nHook/benchmarks/build/table-layout-experiment'
python $runner prepare --output $output --reference '上一轮热冷实验输出目录'
python $runner validate --output $output
python $runner probe --output $output
python $runner analyze --output $output
python $runner confirm --output $output
```

`validate` 复用原有六个 Runtime JUnit 测试，包括失败加载、重复项、并发发布和预热无分配。`probe` 复用独立 JFR/JIT 探针，验证 reload/reset。`confirm` 使用独立计时进程，不启用 JFR 或编译日志。源码快照、构建日志、命令和哈希保留在输出目录，运行前检查生产源码未改变。

游戏检查使用 `export-launch.init.gradle` 的 `exportHookExperimentLaunch` 任务导出已有游戏工程的启动配置，再由 `game-check.py --experiment <输出目录> --seconds 90` 运行两个独立 JAR 副本。导出文件位于实验输出的 `game-check/launch.json`，通过 `-PhookExperimentLaunchOutput=<新文件绝对路径>` 指定，导出任务不会运行合成或游戏任务。

脚本根据当前游戏字节码检测 MessagePack 是否已重定位，再用同一 classpath 编译 Runtime；仅替换副本中的 `I18nHook*.class`，并核对其他条目内容完全一致。每次录制停止后关闭该脚本拥有的游戏进程。自动 agent 不改变字节码，记录实际游戏 ClassLoader 定义的 Runtime 哈希，并核对三条菜单译文。日志中基线和候选的 ERROR 消息必须一致，不能把两者共有的资源表错误归因于候选。

游戏启动/JIT 检查只用三词条小包，每种实现一个进程，不作 FPS 结论。完成后使用 `summarize-game-check.py --experiment <输出目录> --destination <验证资料目录>` 解析并归档小型证据；JFR 与 HotSpot XML 留在 build 下。
