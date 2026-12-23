# I18nHook

从 JVM JAR 解出字符串翻译工程，在本地网页工作台按类填表，再将外置语言包接入经过 ASM 改写的程序。

```text
原始 JAR ── extract ── JSON 工程 ── 工作台 / Paratranz ── MessagePack v2
    └────── instrument ── 植入 lookupSite 的 JAR ── runtime 发布站点快照
```

| 目录 | 用途 |
| --- | --- |
| `tools` | Java 17、ASM、picocli；解出、身份计算、字节码改写，含库 API |
| `runtime` | Java 17 小型运行库；重定位打包 msgpack-core，无 ASM 或 JSON 依赖 |
| `translator/packages/data` | 共享 TypeScript 数据契约、状态、迁移、Paratranz、打包 |
| `translator/packages/cli` | Node 数据 CLI，供自动化工作流使用 |
| `translator/apps/workbench` | Node 本地服务、React、MDUI 2；本地目录翻译工作台 |
| `benchmarks` | JMH 查找/装载基准、HashMap 对照、JOL 内存测量 |
| `contracts` | 从共享 Zod 定义生成的 JSON Schema |
| `examples/demo` | 可执行的宿主接入示例 |

主指纹只依赖有序字符串及其逐 key 序号。类名、成员名、指令位置、调试信息、输入摘要和结构摘要不进入主指纹。碰撞消歧字段单独保存；版本迁移先按主指纹分组，避免最终标识后缀变化破坏可复用的匹配。完整编码规范及回归向量见 [数据契约](docs/contracts.md)。

## 使用

工作台和数据 CLI 需要 Node 22.12 或更高版本。Java 解出与改写工具需要 Java 17；使用工作台本身不需要 Java。

从源码启动工作台，在仓库根目录执行：

```powershell
cd translator
npm ci
npm run dev
```

命令启动本地服务并打开浏览器，地址为 `http://127.0.0.1:1420`。点击“打开本地工程”，粘贴包含 `project.json` 的文件夹路径。开发模式提供热更新，工程文件由同一进程中的 Node 接口读写。按 Ctrl+C 停止服务。

日常使用也可在 `translator` 中运行 
pm start`，自动构建并启动本地网站。使用发布 ZIP 时，解压后在发布目录执行 
pm start`，无需安装 npm 依赖。

```powershell
java -jar tools/build/libs/i18nhook-tools-0.1.0-SNAPSHOT.jar extract `
  --input original.jar --project catalog-v1 --namespace stable.product
```

在网页工作台打开 `catalog-v1` 的完整目录路径，选择语言并填写译文。默认译文作用于该类的相同原文；展开使用点可以设置逐序号覆盖。“空译文”“保留原文”“清除”分别表示有效空字符串、明确保留、未填写。原始／修改／完成由自动覆盖率辅助判断，译者可手动管理并恢复自动状态。

```powershell
# 使用数据 CLI 生成语言包；工作台也提供同一功能
node translator/packages/cli/dist/main.js pack `
  --project catalog-v1 --locale zh-CN --output zh-CN.msgpack

# 必须使用同一份原始输入和解出工程
java -jar tools/build/libs/i18nhook-tools-0.1.0-SNAPSHOT.jar instrument `
  --input original.jar --project catalog-v1 --output hooked.jar
```

将 `i18nhook-runtime-0.1.0-SNAPSHOT.jar` 加入宿主类路径：

```java
try (var stream = Files.newInputStream(Path.of("zh-CN.msgpack"))) {
    I18nHook.load(stream);
}
```

运行期间可再次 `load` 替换整表，或 `reset()` 恢复原文。调用方负责关闭输入流；加载失败保留旧表。宿主如缓存了已经生成的界面文本，需要自行处理刷新。

Runtime 查找契约：

```java
public static String lookup(String classFingerprint, String key, int ordinal);
public static String lookupSite(long packedSite, String original);
public static void load(InputStream languagePack) throws IOException;
public static void reset();
```

新插桩调用 `lookupSite`。`packedSite` 的高 32 位是站点布局标签，低 32 位是工程内的密集站点编号。布局标签不匹配时返回调用点传入的原文。这样语言包来自其他工程时不会把译文错位应用到调用点。

类或原文未命中时返回 key。序号未命中时使用默认译文，默认未填时返回 key。每次查找读取一次不可变表快照。类按哈希分桶并校验完整标识，原文使用开放寻址。只有默认译文的词条直接存字符串，密集覆盖按序号访问，稀疏覆盖用排序数组二分查找。新调用点查找只读取站点数组，保留调用方传入的原文 String。实测见[运行时性能记录](docs/performance.md)。

## Paratranz 与迁移

```powershell
node translator/packages/cli/dist/main.js paratranz-export `
  --project catalog-v1 --locale zh-CN --output terms.json

node translator/packages/cli/dist/main.js paratranz-import `
  --project catalog-v1 --locale zh-CN --input returned.zip

node translator/packages/cli/dist/main.js migrate `
  --from catalog-v1 --project catalog-v2 --locale zh-CN
```

Paratranz 使用标准 JSON 数组或导出 ZIP，本地保存交换键映射及导出快照。默认译文、序号覆盖各自拥有交换键。导入执行三方合并，冲突和未知词条保存在工程报告中；有冲突/拒绝项时 CLI 返回 `2`。指定其他导出批次时使用 `--snapshot`。工作台可以逐项处理冲突。

迁移只有唯一精确对应才自动生效。变化或歧义类最多提供五个候选，确认前不写入候选译文。CLI 使用 `--decisions choices.json` 确认或拒绝，文件格式为 `{"新类标识":"旧候选类标识"}` 或 `{"新类标识":null}`。变化类的序号覆盖需要上下文唯一对应，不能直接照搬旧序号。

工作台操作、保存冲突与交换流程见 [译者指南](docs/translator.md)；宿主类加载、签名 JAR、幂等改写与接入边界见 [集成说明](docs/integration.md)。

## 从源码构建

工作台构建需要 Node 22.12+；构建 Java 模块还需要 JDK 17。

Node 工作区位于 `translator`，依赖安装只在该目录执行。Java 模块由根目录 Gradle 管理。npm 缓存和脚本临时文件落在 `translator/.npm-cache`、`translator/.tmp`：

```powershell
Push-Location translator
npm ci
npm run build
node scripts/cross-pack.mjs
Pop-Location

.\gradlew.bat --gradle-user-home .gradle-user-home build `
  "-PcrossLanguagePack=$PWD/artifacts/cross-language.msgpack"

# 汇总 Java JAR、本地网页工作台、独立 Node CLI、共享包和文档
Push-Location translator
npm run test:integration
npm run release
npm run test:release
Pop-Location
```

前端产物位于 `translator/apps/workbench/dist/client`，独立 Node 服务位于同目录的 `server.mjs`。开发和发布使用相同的文件接口，服务只监听本机回环地址；文件保存采用摘要检查及同目录原子替换。

调试服务端代码时，修改 `server/` 后 Vite 会重新加载配置；服务重启后重新打开工程即可。发布服务默认使用端口 `1420`，可通过 `PORT` 环境变量调整。


pm run release` 把正式产物写到根目录 `dist/I18nHook-<version>/` 并生成同名 ZIP：包含可直接 
pm start` 的网页工作台、Java JAR、独立 Node CLI、共享数据包、文档和摘要清单。网页工作台和 CLI 的运行依赖已打入产物。

## 验证

```powershell
Push-Location translator
npm test
npm run test:ui
npm run test:integration
npm run schemas
Pop-Location
```

界面测试默认使用本机 Chrome，CI 使用 `PLAYWRIGHT_CHANNEL=chromium`。测试覆盖示例编辑，以及真实工程目录的打开、保存、重开、外部冲突、Paratranz 文件往返、版本迁移和语言切换。`test:release` 还会在 npm 工作区之外启动发布版服务，验证网页资源、本地读写和保存冲突。

`test:integration` 使用真实 Java CLI、TypeScript 数据 CLI 和独立 JVM 完成解出、填表、Paratranz 往返、打包、改写与加载，并验证 JVM 字节码、幂等性及输出可复现。JMH 测量方法与本机实测记录见 [性能报告](docs/performance.md)，性能验证与日常功能测试分开运行。

## 当前边界

本版改写方法中的字符串 LDC 及 `StringConcatFactory.makeConcatWithConstants` 固定文本。字段常量和注解只读，列入能力报告且不计完成度；其他自定义 bootstrap、加密字符串和宿主已内联的字段值没有额外专用处理。

现代拼接保留 StringConcatFactory，原参数先暂存再按 recipe 顺序加载，保留求值次数和顺序。同一方法的多个拼接位置共用临时局部变量槽。超出 JVM 方法体、局部变量或拼接参数槽限制时，工具报错并定位使用点。插桩器根据完整工程的类标识、原文排序和使用点序号生成稳定站点编号。

NanoFormRuntime 通过工作区转换完成改写和 Runtime 源码注入。NanoForge 的 userdev 可以携带工具坐标、源码坐标和提取基线，供 SDG 自动安装。平台消费方使用注入后的 Runtime 和原始 MessagePack，独立宿主使用 shaded runtime。同一游戏工作区只安装一份 Runtime。详见 [宿主接入](docs/integration.md)。

## Maven 与 JitPack

Java 工件可以独立构建和发布，无需安装 Node 依赖或运行工作台：

```powershell
.\gradlew.bat :tools:build :runtime:build publishToMavenLocal
```

Preview 的 Maven 坐标为 `io.github.nanoforged:i18nhook-tools:0.1.0-SNAPSHOT` 和 `io.github.nanoforged:i18nhook-runtime:0.1.0-SNAPSHOT`。默认工件均为 shaded JAR，另附原始 `sources`，POM 不传递未重定位依赖。

JitPack 的多模块坐标为 `com.github.NanoForged.I18nHook:tools:<actual-ref>`、`com.github.NanoForged.I18nHook:runtime:<actual-ref>`。源码注入使用后者的 `:sources` classifier；源码导入的是原始 `org.msgpack`，调用方因此应提供 `org.msgpack:msgpack-core:0.9.12`。直接安装 runtime 主工件时不需要该外部库，它已在 JAR 内重定位。

`jitpack.yml` 使用 JDK 17，只构建两个 Java 模块。Java 测试自带由 TypeScript 生成的固定 MessagePack 向量，仍可通过 `crossLanguagePack` 属性验证新生成的跨语言产物。自建仓库的版本分流与发布任务见[发布指南](../SectorDevGradle/docs/publishing.md)。


