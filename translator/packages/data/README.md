# @i18nhook/data

I18nHook 工作台与 Node CLI 共用的数据实现，提供版本化 Zod 契约、填写状态、撤销记录、跨版本迁移、Paratranz 三方合并及确定性 MessagePack 打包。

```typescript
import { pack, migrate, paratranzExport, paratranzImport } from '@i18nhook/data';
```

所有转换显式接收工程数据，不直接访问文件系统。迁移候选需通过 `confirmMigration` 确认；导入冲突通过 `resolveImport` 解决。原文、未填写、空译文和显式保留使用不同的数据表示。详细格式见 I18nHook 仓库的 `docs/contracts.md`。
