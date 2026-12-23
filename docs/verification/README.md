# 本机验证记录

2026 年 11 月 15 日，工作台改为 npm 启动的本地网站。验证环境为 Windows x64、Temurin JDK 17.0.20.1 和 Node 24.14.0。开发和发布服务使用相同的 Node 文件接口。

| 检查 | 结果 |
| --- | --- |
| Java 构建、Runtime 测试、ASM 工具测试 | 14 项通过，0 跳过；包含 TypeScript 语言包加载 |
| TypeScript 数据、CLI 文件保存、Node 本地文件接口和工作台保存冲突 | 18 项通过；包括路径范围、原子替换、外部修改、并发保存及本地请求检查 |
| Playwright 浏览器界面 | 3 项通过；包括示例编辑和真实工程的读写、重开、外部冲突、Paratranz 往返、迁移及语言切换 |
| 合成样例的完整流程 | 通过；原文回退、有效空译文、Paratranz 往返、JVM 校验、改写幂等和产物可复现 |
| 本地网站发布包 | 通过；独立 Node 服务与预构建网页，发布目录通过 `npm start` 启动 |

`integration.json` 保存完整流程的输出断言，`java-runtime.xml` 和 `java-tools.xml` 保存 Java 测试结果。`workbench-*.png` 来自 Playwright，新增 `workbench-local-directory.png` 和 `workbench-local-project.png` 记录目录输入与真实工程界面。

构建发布包后，可在 `translator` 中执行 `npm run test:release`。该检查把网页服务复制到 npm 工作区外运行，检查资源加载、真实文件保存、重开和冲突；随后使用独立数据 CLI 和 shaded Java JAR 再次生成并加载样例语言包，同时核对文件摘要与 ZIP 中的全部条目。需要先运行完整流程样例。

发布验证报告写入仓库根目录 `artifacts/release-check.json`。本次 Java 构建使用本机已有的 Gradle 9.0.0，并通过 JVM 参数使用 Windows 证书库，未修改工程的仓库地址或证书配置。

JMH 原始结果及测量条件见同目录的数据文件与 [性能报告](../performance.md)。这些结果描述本机固定查询样例，不能保证所有宿主负载有相同吞吐。

`jfr-optimization-2026-11-15/` 保存真实游戏 JFR 的补充解析，包括按线程与时间段的采样、叶帧和包含帧、分配权重、内联分段及 `summary.json`。分析与复现命令见 [JFR 优化分析](../archive/2026-11-15/jfr-optimization-2026-11-15.md)。原始录制和编译日志保留在工作区 `E:/Project/NanoForged/archives/2026-11-15/artifacts/SectorDevGradle/build/hook-game-2026-11-15/jfr-192453/`；本轮只有三个菜单译文，未覆盖完整包与战役。

测试输入使用本项目合成源码。另一个本地原始 JAR 的类在独立 JVM 定义时也因非法成员名而失败，工具已拒绝该输入；这里没有把它记作改写成功的案例，也没有分发其数据。
