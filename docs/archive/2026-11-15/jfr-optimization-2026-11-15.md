# I18nHook 的 JFR 分析与优化方向

> 历史归档，2026-11-15 整理。原位置：`I18nHook/docs/jfr-optimization-2026-11-15.md`。正文记录当时状态；当前架构见[工具链说明](../../../../docs/README.md)。原始字节及移动清单见[归档索引](../../../../docs/archive/2026-11-15/README.md)。

后续已完成[热冷拆分](hot-cold-experiment-2026-11-15.md)与[表布局](table-layout-experiment-2026-11-15.md)实测。单纯拆分没有显示稳定的全面收益；展平词条表在本机完整混合微基准中均值改善约 9.6%，但未改善类未命中，也未消除大方法内联拒绝。以下保留原录制的分析与当时提出的假设，采样比例不能代替后续对照结果。

2026 年 11 月 15 日。建议先验证“类未命中快速返回、命中后进入译文处理”的热冷拆分；如果第一层查表仍占主要成本，再比较带版本的类绑定与未命中缓存。插桩范围也值得审查：当前战斗和渲染方法中的技术字符串会经过 Hook。现有证据不足以优先调整序号二分搜索、替换哈希算法或增加全局内联阈值。

本次补充分析只读取录制、编译日志、提取清单和既有基准结果，没有修改 Runtime、插桩器或游戏启动配置。

## 录制范围

输入为 `E:/Project/NanoForged/archives/2026-11-15/artifacts/SectorDevGradle/build/hook-game-2026-11-15/jfr-192453/game.jfr`，SHA-256：

```text
0783801835cf290638198eef61279f336db0fb7dc7eb9890f540b495cc67c53f
```

事件覆盖北京时间 **19:26:46.782–19:29:17.104**，约 150 秒。环境为 Starsector 0.98a-RC8、NanoForge、Temurin 17.0.20.1，使用默认内联阈值。负载包含启动、主菜单和背景战斗，没有受控战役场景。

语言包只含一个类、三个菜单词条。录制早于后续完整复制模板 JVM 参数和映射修复，不能代表修复后游戏使用模板参数的性能。当前游戏 JAR 中 Runtime 主类的 SHA-256 仍与录制元数据一致：

```text
16f564844ea17a68329bde250f5f2f5ac7d098d7934ac99b65d5208f695e42b3
```

Java 执行采样周期为 10 ms，Native 采样为 20 ms，分配采样限流为 300/s。`CompilerInlining` 与 `LogCompilation` 均已启用；本次不报告 FPS、帧时间或单次调用耗时。

## 查询开销落在哪里

| 观察项 | 结果 |
| --- | ---: |
| `jdk.ExecutionSample` | 3,516 |
| 主线程 Java 样本 | 2,000 |
| 包含 Hook 的 Java 样本 | 19 |
| 包含 `lookup` 的样本 | 18 |
| 包含 `load` 的样本 | 1 |
| 叶帧为 `Index.get` 的查询样本 | 17 |
| 叶帧为 `StringLatin1.hashCode` 的查询样本 | 1 |
| 处于第一层类索引调用的查询样本 | 18 |

18 条查询栈里的 `lookup` 均停在 **BCI 6**，即 `snapshot.get(classFingerprint)`；没有采到第二层原文查找、序号覆盖遍历或二分搜索。17 条 `Index.get` 叶帧映射到探测循环的 BCI 68。这些 BCI 是采样归属，不能据此计算碰撞率、循环次数或每条指令的耗时。

18/3,516 约为 Java 样本的 0.51%，18/2,000 为主线程 Java 样本的 0.9%。**两者都不是 Hook 的精确 CPU 开销或 FPS 损失。** 样本少、存在采样和栈归属偏差，也没有无 Hook 对照。Native 样本另外统计，其中大量落在 AWT 事件循环，不能与 Java 样本直接相加后解释为有效 CPU 时间。

按距首事件的时间分段，查询样本也并非全部来自启动：

| 时间段，秒 | Java 样本 | 查询样本 | 加载样本 |
| --- | ---: | ---: | ---: |
| 0–30 | 2,067 | 5 | 1 |
| 30–60 | 124 | 1 | 0 |
| 60–90 | 257 | 4 | 0 |
| 90–120 | 357 | 5 | 0 |
| 120–150 | 705 | 3 | 0 |
| 最后约 0.32 秒 | 6 | 0 | 0 |

这轮语言包只覆盖菜单类，上述查询调用方均为其他类，因此首先需要关注类未命中的路径。完整语言包中的默认译文命中可能成为热路径，不能沿用本轮的分支比例。

## 插桩范围带来的工作

对应提取清单包含 1,444 个类，其中 1,443 个有可执行文本位置；类内原文键累计 15,079 个，可执行文本片段位置累计 20,972 个。提取器收集所有字符串 LDC 和字符串拼接文本片段，插桩独立于当前语言包是否提供翻译。

采样调用方与同一方法中的原文候选包括：

| 方法 | 查询样本 | 同方法中的原文例子 |
| --- | ---: | --- |
| `BitmapFontRenderer.drawTextWrapped` | 4 | 空字符串、括号和标点集合、`...` |
| `ShipStats.method_3475` | 2 | `fixed_range`，该方法唯一原文键 |
| `FighterAI.advance` | 1 | `FighterAI.advance()`、`target_escort_target` |
| `Person.isDefault` | 1 | `misc`、`default_portrait` |
| `BeamWeapon.method_3573` | 1 | `Advancing beam weapon`，该方法唯一原文键 |
| `ThreatEvalAI.method_2042` | 1 | `ThreatEvaluationAndResponse`，该方法唯一原文键 |

完整调用方清单见 [sampled-caller-literals.json](../../verification/jfr-optimization-2026-11-15/sampled-caller-literals.json)。这张表关联的是方法内的候选原文；多个键的方法尚未把重编译后的 BCI 精确映射到单个键。`Ship.method_3066` 还包含真实可见的战斗提示，不能整类排除。

可以增加可审查的插桩策略，对确定用于逻辑标识、资源定位或诊断标签的具体位置保留原始常量。应结合调用目标或显式规则确认，不能仅按下划线、英文外形、空字符串或标点自动排除；字体中的字符规则也需要实际语义审查。

策略应在完整提取、分配身份和序号之后决定哪些位置插桩，保留既有 fingerprint、键和 ordinal。**不能因为当前包没有某个类就跳过插桩**，否则后来加载的语言包无法补充该类。排除位置需要进入策略记录和构建输入，保证语言覆盖范围与缓存失效行为可检查。

## 内联限制的具体含义

`lookup` 有 154 字节字节码，`Index.get` 有 71 字节。C1MaxInlineSize 为 35。本轮对 `lookup` 的决策如下：

| 决策 | 次数 |
| --- | ---: |
| C1：`callee is too large` | 2,930 |
| C2：成功 `inline (hot)` | 59 |
| C2：`already compiled into a big method` | 1,204 |
| C2：`already compiled into a medium method` | 445 |
| C2：`size > DesiredMethodLimit` | 215 |
| C2：`NodeCountInliningCutoff` | 1 |
| 未关联 Compilation 的大小预算拒绝 | 1 |

这些是编译决策，包含重编译和重试，不能作为调用次数或运行期内联率。

时间顺序提供了更有用的线索：

1. `lookup` 首次 C2 编译 ID 为 4420。
2. **19:27:07.586**，首次进入菜单类时，`Index.get` 的 BCI 49 发生两条 `unstable_if` 去优化事件，分别关联独立的 `Index.get` 编译和内联它的 `lookup` 编译。
3. `lookup` 随后完成 C2 重编译 ID 9310，编译事件于 **19:27:07.656** 结束。
4. 59 次成功内联全部发生在这次重编译之前。之后记录到 1,204 次 big 和 414 次 medium 拒绝，没有新增成功内联决策。

初始未命中较多、菜单首次进入类命中分支，与去优化位置和时间相符。这是对配置和事件的解释；它不是全量分支频率测量。之后没有再次观察到 Hook 去优化，现有证据不支持“持续去优化风暴”。

| `lookup` 的 C2 版本 | 4420，首次编译 | 9310，菜单命中后 |
| --- | ---: | ---: |
| 字节码 | 154 B | 154 B |
| JFR `codeSize` | 2,432 B | 3,928 B |
| XML 中整个 nmethod 大小 | 2,944 B | 4,488 B |
| XML 中指令段大小 | 1,568 B | 2,560 B |

最后一行按 `stub_offset - insts_offset` 计算。HotSpot C2 的 big 检查使用 `ciMethod.instructions_size()`，具体为已安装 C2 方法的 `insts_end - verified_entry_point`，并非 nmethod 总大小，也不是 JFR 的 `codeSize`。XML 的整个指令段与这个指标还存在 verified entry 偏移的区别；实际拒绝消息确认 C2 的大小检查已触发。

本机 `InlineSmallCode=2500`。big 拒绝约束的是**被调用方法已有的机器码体积**；medium 拒绝还取决于调用点是否足够热，使用 `InlineSmallCode / 4` 的检查。`DesiredMethodLimit` 和节点预算则另外限制调用方的内联规模。这些限制需要分别处理。

`lookup` 重编译后仍内联了第一层 `Index.get` 及其中的 `hash`、`String.hashCode` 和 `String.equals`；第二层 `get` 在 BCI 27 的内联决策为 `too big`。因此，只把序号搜索搬出入口，未必能消除第一层查找展开后的体积问题。C2 可能也会把新辅助方法重新内联回来。

## 热冷拆分应怎样验证

值得优先尝试下面的最小候选。它保留公开签名、每次一次 volatile 快照读取，以及原文回退语义；命中处理沿用完整的原文查找、覆盖和 fallback 逻辑：

```java
// 方案示意，尚未应用到 Runtime。
public static String lookup(String classId, String key, int ordinal) {
    ClassTable table = current.get(classId);
    if (table == null) return key;
    return lookupTranslated(table, key, ordinal);
}
```

目标是使未命中入口的字节码足够小，让 C1 和 C2 有机会将它放入游戏调用方，并把较大的命中处理留在独立方法。需通过实际合成游戏中的 `javap` 和编译日志验证体积，不能只看 Java 源码行数。即使入口小于 35 B，71 B 的 `Index.get` 仍可能保留方法调用；是否减少总成本要靠测量。

完整译文命中的路径还可以比较“无序号覆盖就返回默认译文”与“有覆盖才进入搜索”的拆分。但当前空数组循环已自然跳过循环体，增加显式分支也可能只有成本。本轮没有足够的覆盖命中样本，不能先认定这部分是冷路径。

已有缩短入口的探索结果必须一并考虑：

| Runtime 场景，ops/µs | 拆分前探索 | 拆分探索 |
| --- | ---: | ---: |
| 默认译文命中 | 71.46 ± 9.15 | 59.18 ± 14.70 |
| 类未命中 | 571.62 ± 146.55 | 558.12 ± 124.22 |
| 序号未命中并回退 | 76.39 ± 5.26 | 50.96 ± 19.26 |

误差为 JMH 的 99.9% 置信区间半宽，来自既有独立 fork。该探索已撤回，未显示稳定改善；它也不能代替上面这个具体候选的对照实验。需要同时检查未命中与命中性能，防止把调用成本转移给完整语言包的常见路径。

## 减少查找次数的后续方案

如果热冷拆分仍留下第一层查找成本，可以比较**按类绑定的句柄，以及带版本的未命中缓存**：

- 插桩位置持有对应类的句柄，稳定的 class fingerprint 继续作为语言包身份。
- 每次调用读取当前不可变快照；句柄中的缓存若对应这个版本，直接取得 `ClassTable` 或“该版本未命中”的结果。
- 版本不符时进入重新绑定路径，查询类表后发布新的完整缓存记录。
- 类命中后仍按原文键和 ordinal 查询，先避免扩大到整个语言包 ABI 的重写。

这可以减少同一类反复执行字符串哈希、比较和探测循环的工作，直接针对本轮采到的第一层路径。它会增加句柄读取、版本检查和初始化成本；极小表中未必比当前查找更快，需要与简单拆分比较。

版本与表必须作为一个不可变缓存记录发布，不能用两个独立可变字段拼接结果。load/reset 之后，旧的“未命中”也必须失效。并发调用应始终按一次选定的快照完成查询，还需要检查 ClassLoader 生命周期、旧表持有和源注入重编译后的行为。热路径应保持无分配。

进一步预绑定原文或调用位置编号，有机会消除第二层字符串索引，但会增加插桩状态、句柄数量和语言包对接成本。应在完整包证实第二层查找值得优化后再考虑。

## 当前不优先处理的项目

分配采样共 11,461 条，未观察到包含 `lookup` 的分配样本。含 `load` 的两条样本分别来自类加载转换器和 JAR manifest 处理，权重合计 1,041,080 B。权重描述估计分配压力，不能说成“加载三个词条分配了精确 1 MiB”，更不能按这两条样本定位 Runtime 表的每个对象。

既有 `ThreadMXBean` 测试支持预热查询零分配；本轮未重新运行该测试。没有查询分配样本本身也不能证明绝对零分配。本轮 138 条 GC 事件缺少 Hook 因果归属，不应据此更换收集器或重写查找表。

完整合成包的既有基准显示，加载约 39.21 ms、累计分配约 87.39 MiB、表可达对象约 28.39 MiB。这些是启动或重载方向的证据，适用条件见 [性能记录](../../performance.md)。真实包若普遍没有序号覆盖，共享空数组等改动值得测量；目前没有证据表明它比查询路径更紧迫。

`String.hashCode()` 缓存计算结果。不能把每次调用 `hashCode()` 说成每次完整扫描 class fingerprint；本轮只有一条查询样本落在实际字符哈希计算中。序号搜索阈值、全局 `InlineSmallCode` 调大、强制内联，也都缺少对应收益证据。Hook 自身没有记录到编译失败；调用方的编译重试缺少无 Hook 对照，不能直接归因为 Hook。

## 下一轮对照

使用相同的修复后游戏、映射、JDK 和启动参数，对比当前实现与最小拆分候选；必要时再加入按类绑定候选。每个候选至少覆盖：

| 语言包条件 | 目的 |
| --- | --- |
| 未装 Hook 的同链路产物 | 宿主基线 |
| 装 Hook，空表/reset | 无语言包时的调用成本 |
| 本轮三词条小包 | 大量类未命中 |
| 完整原文回填包，译文等于原文 | 测命中成本，减少文本变化对渲染的干扰 |
| 实际译文包及序号覆盖 | 验证真实使用中的命中、字体和更新行为 |

分别记录启动、预热后背景战斗、固定战役负载，重复独立进程。帧时间应来自帧计时或专用 JFR 事件，不能由 ExecutionSample 推算。收集帧时间分布、启动耗时、编译体积和分配；诊断内联日志单独录制，避免把额外编译日志成本混入帧时间比较。

微基准补充混合命中/未命中、多个类与键、不同覆盖数量、哈希碰撞和重载后的场景。验收同时要求空译文、原文回退、序号、并发 load/reset、身份与序号稳定、预热查询无分配保持正确；内联决策增加只是解释指标。

## 复核与复现

[结构化摘要](../../verification/jfr-optimization-2026-11-15/summary.json) 包含时间线、内联分段、代码体积、来源摘要和一致性断言结果。新解析结果位于同目录；内联原始 TSV 与 HotSpot XML 保留在原始录制目录。

独立解析器只依赖 JDK 17 的 `jdk.jfr.consumer`，在工作区根目录运行：

```powershell
& 'C:/Program Files/Eclipse Adoptium/jdk-17.0.20.101-hotspot/bin/java.exe' `
  I18nHook/tools/analysis/AnalyzeHookProfile.java `
  E:/Project/NanoForged/archives/2026-11-15/artifacts/SectorDevGradle/build/hook-game-2026-11-15/jfr-192453/game.jfr `
  E:/Project/NanoForged/archives/2026-11-15/artifacts/SectorDevGradle/build/hook-game-2026-11-15/jfr-192453/optimization-analysis
```

新解析器的所有事件计数已与原解析器核对一致；18 条查询均处于第一层类索引、所有 big 拒绝都在重编译后、所有成功内联都在其前，也通过了断言检查。GC 的 TICKS 字段通过 `getDuration(field).toNanos()` 转为纳秒。

用于解释 JIT 和事件含义的 OpenJDK jdk17u 源码保存于 `ref/openjdk17u-hook-jfr-analysis/`，固定 revision 为 `14a8c6288c963d6d61f12227375398d8abafc709`，下载地址和 SHA-256 见其中的 `manifest.json`。重点位置为：

- `opto/bytecodeInfo.cpp`：big、medium、调用方字节码预算检查。
- `ci/ciMethod.cpp`：`instructions_size()` 使用 verified entry 之后的 C2 指令。
- `c1/c1_GraphBuilder.cpp`：C1 的字节码大小限制。
- `jfr/metadata/metadata.xml`：采样和分配权重定义。
- `java/lang/String.java`：哈希结果缓存。

该源码快照用于核对决策机制；实际发生的拒绝、参数和产物大小以录制及其 JVM 日志为准。
