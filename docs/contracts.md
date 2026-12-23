# 数据契约与跨版本身份

本轮格式版本为 `1`。JSON 格式版本、主指纹算法 `ordered-text-v1`、结构算法 `shape-v1` 分别记录。改变指纹编码时必须发布新的算法名，不能在旧算法名下改变规则。`contracts/*.schema.json` 由共享 TypeScript 定义生成。

工程目录：

```text
project.json
sources/<sha256(classId)>.json
summaries/<sha256(classId)>.json
translations/<locale>/<sha256(classId)>.json
exchange/<locale>/snapshot.json
exchange/<locale>/import-report.json
migration/<locale>/session.json
```

`sources` 保存原文、所有使用点和只读参考；`summaries` 只保存原文与出现次数，供工作台计算分类，不提前载入指令上下文。译文文件中的 `entries` 按原文关联，避免使用 JSON 对象的属性名承载任意原文。

```json
{
  "schemaVersion": 1,
  "classId": "namespace:primary[:structure[:name]]",
  "locale": "zh-CN",
  "manualStatus": null,
  "entries": [{
    "key": "Accept",
    "default": { "kind": "text", "text": "接受" },
    "overrides": {
      "1": { "kind": "text", "text": "" },
      "2": { "kind": "keep" }
    },
    "stages": { "default": 3, "1": 1 }
  }]
}
```

`default: null` 表示未填；`text: ""` 表示有效空译文；`keep` 表示显式保留原文。未出现的序号继承默认译文。`manualStatus` 为 `original`、`modified`、`complete` 或 `null`；空值恢复自动判断。工作状态不参与语言包编译。

## 主指纹

主指纹只取可改写文本，按 class 文件的方法顺序、有效指令顺序、recipe 文本片段顺序扫描。原文不修剪、不合并大小写、不规范化 Unicode。相同 key 在类内独立从 0 编号。普通空字符串 LDC 是有效文本；recipe 中没有文本的空片段不计入。

编码使用大端整数、UTF-16 **码元**，完整保留 JVM String（包括未配对代理项）：

1. 写入算法名：`int32` 码元数，随后每个码元 `uint16`。
2. 写入 `int32` 使用点数量。
3. 每个使用点依次写入：原文码元数、原文码元、该 key 的 `int32` 序号。
4. 计算 SHA-256，使用小写十六进制。

固定回归向量：`["Hello", "", "Hello", "中文🙂"]` 的主指纹为
`bd94975e4114dd32764080f603300834204e10d1241968dd06caf70b8bc6e8b2`。

命名空间、输入 JAR 摘要、class 摘要、类名、成员名、方法描述符、行号和字节码位置均不进入主指纹。方法从 LDC 改成拼接时，若有序文本特征仍相同，主指纹也相同。

同一命名空间内主指纹重复，最终类标识追加结构摘要；结构也重复时再追加原始 class 条目名摘要。摘要字段始终分别保存，不能只保留拼接后的标识。class 条目名还区分多版本 JAR 中路径不同的变体。

结构摘要忽略类名、成员名、调试节点，保留访问形状、成员描述符形状、实际指令、控制流目标和非文本常量；引用类型名称统一为 `L;`。它用于消歧和候选推荐，**不是主指纹匹配的必要条件**。

## 迁移

迁移要求命名空间和算法版本一致。先按主指纹建组，两边对应组均唯一时直接匹配，不要求结构摘要或最终类标识相同。主指纹重复时，只对两边结构摘要均唯一的对应类自动匹配。仍有歧义时进入候选流程，不能用模糊最高分直接激活译文。

因此：

| 变化 | 结果 |
|---|---|
| 类/方法改名、调试信息变化 | 主指纹不变 |
| 非文本指令变化 | 主指纹不变；唯一对应类仍可自动迁移 |
| 冲突组成员增减，后缀发生变化 | 仍按主指纹与结构分组查找 |
| 插入其他原文 | 既有 key 的序号不变，整类主指纹改变，进入候选流程 |
| 相同 key 的使用点增减或调序 | 可能改变序号；变化类的覆盖不能按旧序号直接复制 |
| 完全相同文本和结构的多个类 | 保持歧义，由译者确认 |

128 项 MinHash 的输入是原文**集合**。每个原文先按单元素 `ordered-text-v1` 编码哈希；这不会包含其真实使用位置或出现次数。取 SHA-256 的前两个大端 `int32` 为 `a`、`b`，将 `b` 置奇数；第 `i` 项从 `a + b*(i+1) + 0x6d2b79f5` 开始，经 `0x7feb352d` / `0x846ca68b` 的 32 位混合取无符号最小值。空集合使用 `0xffffffff`。候选分数为 MinHash 相似度 75%、方法形状集合 15%、邻近指令上下文集合 10%，最多五项。

确认变化类后，只迁移相同原文的默认译文；序号覆盖还要求方法形状和邻近指令上下文在两边各自唯一。定位失败的覆盖保持未填。已有本地填写优先，不被迁移覆盖。

SHA-256 不能证明两个语义相同的使用点一定仍处于相同语境；同文同结构类的真实身份也无法仅靠文本推断。人工候选流程保留这些信息边界。

## 发布格式

兼容旧 Runtime 的 v1 根记录为固定四项数组：

```text
["I18nHook", 1, locale, [
  [classId, [
    [key, defaultText | nil, [[ordinal, text], ...]]
  ]]
]]
```

类和 key 固定排序，序号按数值升序。默认值和覆盖都不存在的条目不发布，空类不发布。编辑状态、上下文、stage 和迁移数据不进入语言包。每包只对应一个语言。

Runtime 校验完整记录、重复类、重复 key、严格递增的非负序号、版本及尾部数据。最多 400 万条类/原文/覆盖/站点记录，单字符串 UTF-8 最多 16 MiB；失败不发布新表。MessagePack 字符串要求合法 UTF-8。原始 JVM 文本中未配对的 UTF-16 代理项仍能被提取并保存在源码工程中。v2 插桩和语言包发布会拒绝这类文本，避免 Java 与 TypeScript 的站点布局标签产生不一致。

### v2 调用点预绑定

新版插桩器使用 v2 根记录：

```text
["I18nHook", 2, locale, classRecords, sites, layoutTag]
```

`classRecords` 保持 v1 的类/原文/默认译文/序号覆盖记录，用于旧调用或动态查询。`sites` 是按工程布局生成的连续数组，长度等于所有类的所有原文使用点总数。数组元素是已解析的译文字符串或 `nil`。`nil` 表示调用点继续使用插桩时保存的原文，空字符串是有效译文。

布局按类身份升序、类内原文键升序排列。每个原文键占用其使用点数量的连续区间，区间内按原始 occurrence ordinal 排列。站点编号是区间起点加 ordinal。新版插桩调用携带一个 64 位 token，高 32 位是 `layoutTag`，低 32 位是站点编号。

`layoutTag` 是以下长度分帧数据的 SHA-256 前 4 字节，按有符号 Java `int` 写入 MessagePack：

```text
frame("site-layout-v1")
for classId in sorted class IDs:
  frame(classId)
  for key in sorted keys of class:
    frame(key)
    int32 occurrenceCount
```

`frame` 先写 UTF-8 字节数，再写 UTF-8 字节。布局摘要不包含译文内容，因此更换语言包不会改变插桩后的站点编号。Runtime 收到 token 后先比较布局标签，标签不匹配时返回调用方原文。加载、reset 和失败保留仍然以一次不可变快照发布。
