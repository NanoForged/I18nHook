# 热冷拆分实验

## 当前 Runtime 对照

`prepare` 默认编译当前 Runtime。加上 `--baseline <旧版 I18nHook.java>` 可同时编译旧版，两个版本使用同一份查询和同一组 JMH 依赖。准备阶段会查找项目 Gradle 缓存、`GRADLE_USER_HOME` 或用户默认缓存。先用仓库的 Gradle wrapper 执行 `:benchmarks:installDist`。

在 Windows 的 I18nHook 根目录运行以下命令。游戏提取工程应包含 `com/fs/starfarer/title/MainMenuWidget` 及至少三个菜单原文。可用 `--java-home` 指定 JDK 17。

```powershell
$runner = 'benchmarks/experiments/hot-cold/run-experiment.py'
$output = 'benchmarks/build/runtime-comparison'
python $runner prepare --output $output --project '游戏提取目录' --baseline '旧版 I18nHook.java'
python $runner probe --output $output
python $runner confirm --output $output
```

`probe` 输出每种实现的正确性结果、JFR 和 HotSpot 编译日志。`confirm` 每版每个负载使用三个独立进程，各预热三次、测量五次，每次 700 ms。八种负载覆盖小包未命中、小包混合、纯默认、完整混合、大覆盖、原文未命中、空表和同哈希碰撞。逐轮结果在 `confirm/round*.json`，JMH 计时和诊断分开运行。

## 复现 2026 年 11 月的四种变体

历史脚本使用当时的 `Entry` 表结构生成补丁。复现时在准备命令中指定 `--legacy-source <当时的 I18nHook.java>`。`summarize-experiment.py` 针对这四种历史变体。

实验编译当前 Runtime 的独立快照，保持同一类名、公开签名、加载器实现和数据结构。原始 Runtime 源码不会被修改。所有变体使用 JDK 17，以独立 JVM 测量。

| 变体 | 改动 |
| --- | --- |
| `baseline` | 当前源码快照 |
| `split-hit` | 入口查类，命中后进入 `lookupTranslated` |
| `split-hit-overrides` | 在前者基础上，默认译文直接返回，序号覆盖进入 `lookupOverride` |
| `split-hit-noinline` | 与 `split-hit` 字节码相同；只在实验 JVM 中禁止 `lookupTranslated` 内联 |

最后一项用于检查 C2 重新合并辅助方法的影响，带有特定 HotSpot 指令，不是默认产品方案。普通变体不修改内联参数。

输入读取一个已提取的游戏工程，使用真实 class ID 和原文键的长度与分布。序号覆盖数按 0、2、8 合成，默认译文添加 `translated:` 前缀，不能将它描述为真实完整译文包。每种负载提前生成 4,096 条查询，按固定种子打乱。字符串哈希预热，查询字符串与包内解码字符串分别分配。测量方法每次执行一次查询，没有手写批量查找循环，也没有逐次分配。

首轮覆盖十种负载：小包类未命中、小包约 99% 类未命中、完整包默认命中、完整包混合、小覆盖、大覆盖、序号未命中、原文键未命中、相同字符串哈希的碰撞混合查询、reset 空表。完整包混合比例按查询位置模 100 分配为 70% 默认命中、10% 小覆盖、10% 大覆盖、5% 键未命中、5% 类未命中，最后不足一百项造成少量取整偏差。

确认轮预先选定六种主要负载：小包类未命中、小包混合、完整包默认、完整包混合、小覆盖和大覆盖。每个变体、每种负载使用三个独立进程，每个进程预热 3 × 1 秒、测量 5 × 1 秒。各轮循环移动变体执行顺序；四个变体、三轮的顺序并非完整拉丁方。首轮为单进程预热 2 × 1 秒、测量 3 × 1 秒，只用于初步观察。

JMH 1.37，AverageTime，ns/op，单线程，512 MiB 固定堆，`-Xverify:all`，GC profiler。没有强制内联。`querySelectionControl` 另测取查询与返回原文的公共开销，不从测量值中直接相减。

运行前先通过工程 Gradle 构建一次 benchmarks，确保 JMH 与 MessagePack 依赖已缓存。脚本查找工程本地和用户 Gradle 缓存，不自动下载依赖：

```powershell
$runner = 'benchmarks/experiments/hot-cold/run-experiment.py'
$output = 'benchmarks/build/hot-cold-experiment'
python $runner prepare --output $output --project '已提取的游戏工程目录' --legacy-source '旧版 I18nHook.java'
python $runner probe --output $output
python $runner screen --output $output
python $runner confirm --output $output
python $runner control --output $output
```

在 `I18nHook` 根目录运行。`--java-home` 可指定 JDK 17。prepare 拒绝覆盖已有 manifest，运行阶段也会检查生产源码是否与快照一致。应串行执行各阶段，测量期间避免其他构建或诊断解析。

`HotColdJitProbe` 单独录制 JFR 和 LogCompilation，先执行小包未命中，再加载完整合成表，最后调用常量参数包装方法。它验证重载、reset 和预热查询零分配；探针中的循环只用于触发 JIT 和检查正确性，不用于报告耗时。

复用原有 Runtime 测试时，用 `variant-validation.init.gradle` 指向变体源码与独立 build 目录：

```powershell
gradle -I benchmarks/experiments/hot-cold/variant-validation.init.gradle `
  -PhookVariantSource='变体绝对路径/src' `
  -PhookVariantBuild='变体绝对路径/gradle-runtime' `
  :runtime:test
```

`split-hit-noinline` 再传 `-PhookHelperDontInline=true`，使测试 JVM 使用相同的辅助方法内联限制。

原始 JMH JSON、日志、命令、源码快照和摘要保存在指定输出目录。报告应区分 JMH 迭代波动与独立进程间波动；不能把额外迭代当成额外独立 JVM，也不能把探针内联次数换算为调用内联率或游戏 FPS。
