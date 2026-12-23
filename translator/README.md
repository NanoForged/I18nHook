# 翻译工作区

本目录是独立 npm workspace，包含共享数据包 `packages/data`、数据 CLI `packages/cli` 和本地网页工作台 `apps/workbench`。Java runtime、解出工具及基准位于仓库根目录的独立 Gradle 模块。

需要 Node 22.12+。在本目录安装依赖并启动开发服务：

```powershell
npm ci
npm run dev
```

服务会打开 `http://127.0.0.1:1420`，支持前端热更新。点击“打开本地工程”并粘贴包含 `project.json` 的目录路径，即可编辑和自动保存本地文件。修改 `apps/workbench/server/` 后服务会重新加载，重新打开工程即可继续。

`npm start` 自动构建并启动本地网站。单独构建或测试可执行：

```powershell
npm run build
npm test
npm run test:ui
```

网页和文件 API 共用本机地址，Node 服务只监听 `127.0.0.1`。译文、迁移记录和交换快照保存到所打开的工程；导入使用浏览器文件选择器，导出使用浏览器下载。

`npm run schemas` 更新根目录的共享 JSON Schema；`npm run test:integration` 调用已构建的 Java 工具执行完整样例；`npm run release` 将正式产物汇总到根目录 `dist/`。发布 ZIP 内的网页服务和 CLI 已打包运行依赖，解压后在发布目录执行 `npm start` 即可使用工作台。

`node_modules`、缓存和 `dist` 均为可重建内容，不提交到版本控制。工程数据格式、译者操作和宿主接入说明位于根目录 `docs/`。
