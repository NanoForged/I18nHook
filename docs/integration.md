# 宿主接入

解出工具与改写工具需要 Java 17。Runtime 也以 Java 17 为最低版本。译者工作台和数据 CLI 不调用 Java。

```powershell
java -jar tools/build/libs/i18nhook-tools-0.1.0-SNAPSHOT.jar extract `
  --input vanilla.jar --project catalog --namespace example.product

java -jar tools/build/libs/i18nhook-tools-0.1.0-SNAPSHOT.jar instrument `
  --input vanilla.jar --project catalog --output hooked.jar

node translator/packages/cli/dist/main.js pack `
  --project catalog --locale zh-CN --output zh-CN.msgpack
```

命名空间应当是稳定的产品身份，版本号放在工程所在目录名中。始终保留原始 JAR，并对同一原始输入执行解出和改写。工程中的摘要用于拒绝错误的补丁基线。

宿主必须在定义改写后的类之前，让这些类使用的 classloader 能解析 `io.github.nanoforged.i18nhook.I18nHook`。将 shaded runtime JAR 加到该 classloader 可见的 classpath 即可；只需要一份可见的 runtime 实例。

```java
import io.github.nanoforged.i18nhook.I18nHook;

try (var input = java.nio.file.Files.newInputStream(languagePack)) {
    I18nHook.load(input);
}
// 接下来定义或调用经过改写的类。
```

`lookup(String classFingerprint, String key, int ordinal)` 可以直接由宿主调用；空表、缺类、缺 key 或缺默认译文时，按契约返回原文。`load` 完整构建不可变表后通过一次 volatile 写发布，宿主可在自己的后台线程调用它。传入流由宿主关闭。加载失败保留旧表。`reset()` 清空当前表。

新版工具链会把方法中的字符串使用点改写为 `lookupSite(long packedSite, String original)`。`packedSite` 的高 32 位是当前工程的 `layoutTag`，低 32 位是按类身份、原文键和使用点序号生成的连续站点编号。v2 MessagePack 同时携带与该编号布局匹配的 dense site 数组。Runtime 先校验布局标签，标签不匹配、站点越界或站点没有译文时直接返回 `original`。这个入口保留调用方的原文对象，并支持有效空译文。旧 JAR 和旧 v1 语言包继续使用三参数 `lookup`。

这会影响后续调用得到的字符串；宿主已缓存的界面文本或静态初始化结果不会自动刷新。

库 API：

```java
var manifest = new io.github.nanoforged.i18nhook.tools.Extractor()
    .extract(originalJar, projectDirectory, "example.product");
new io.github.nanoforged.i18nhook.tools.Instrumenter()
    .instrument(originalJar, projectDirectory, outputJar);
```

改写处理方法中的字符串 LDC 与 `StringConcatFactory.makeConcatWithConstants` 的固定文本。插桩调用使用 `lookupSite(long,String)`，站点编号和布局标签由提取工程确定。字段 ConstantValue 和注解只作为只读参考；它们不能直接承载方法调用。

现代拼接会先将原有参数反向存入新局部变量，再按原 recipe 顺序重载原参数与新增的翻译参数，保持 `StringConcatFactory`。方法体超过 65535 字节、局部变量槽溢出或工厂参数槽超过 200 时，工具定位到类、方法和指令并拒绝输出。

签名 JAR 默认拒绝改写。明确传入 `--strip-signatures` 时，删除失效的签名条目和 manifest 的条目摘要。重新签名由宿主自己的发布流程负责。

产物包含 `META-INF/i18nhook/instrumentation.json`，记录改写版本、工程身份、原输入摘要、参数、站点数量、布局标签和输出内容摘要。相同参数重复改写直接保留原字节；工程、参数、布局或已改写内容不一致时拒绝继续。JAR 条目排序、时间戳固定，适合作为可复现的补丁基线。

SDG 将 `instrument` 作为工作区转换交给 NanoFormRuntime。引擎在反编译前执行转换，反编译后注入 Runtime 原始源码，再执行配方补丁、AT 和重编译。提取使用配方的干净 `namedJar`，其规范化条目顺序与时间戳使输入摘要稳定。最终游戏 JAR 包含一份编译后的 Runtime，编译和运行 classpath 均需原始 `org.msgpack:msgpack-core:0.9.12`。

NanoForge 平台维护者可在 userdev 中锁定 tools、runtime sources 和提取基线。SDG 的 NanoForge 插件消费该包，Mod 选择平台版本。基线包含 `project.json` 和 `sources/`，译文独立分发。开发运行时可在 Gradle 中指定语言包，NanoForge 在 Launch 配置完成、Mod 发现之前通过游戏类加载器调用 `load`。

```groovy
starsector.runs.game.systemProperties.put(
    'nanoforge.i18n.languagePack', file('localization/zh-CN.msgpack').absolutePath)
```

维护者使用 `prepareStarsectorNamed` / `extractStarsectorI18n` 建立新的提取工程。提取拒绝覆盖已有工程；换游戏或映射基线应新建工程并迁移译文。工具、基线和注入源码参与合成缓存，译文与语言包不参与预处理缓存。

`examples/demo` 与 `translator/scripts/end-to-end.mjs` 是可以实际运行的完整样例，覆盖解出、填表、文件往返、打包、改写和 Java 加载；输入源码均为本项目的合成样例。

