# 实施计划：P1-4 迁移与建模格式导出

前置：P1-1 引擎/方言（可先 MySQL/MariaDB 规范）；建模格式可复用 P1-2 快照 schema。

## 执行清单

1. **纯逻辑基础**：`src-core/rollback.ts` + 测试；`src-core/schema-model.ts` + 测试（MySQL 规范 CREATE TABLE 解析；PG 规范由 P1-1 adapter 输出）；`src-core/exporters/types.ts` / `formats.ts`（元数据表）与 `sanitizeFilePart`、SQL/头注释工具。
2. **迁移格式 exporter**：`liquibase.ts`（XML/YAML）、`flyway.ts`、`golang-migrate.ts`、`dbmate.ts`、`plain.ts`、`json-manifest.ts`；`tests/core/exporters*.test.ts` golden + 转义（XML/YAML/注释注入）+ 文件名清洗/确定性。
3. **建模格式 exporter**：`dbml.ts`、`mermaid.ts`、`prisma.ts`（类型映射/标识符转义/去重/不可映射注释）+ golden；模型来源 helpers。
4. **模型获取**：按设计在导出时获取目标 schema model（优先复用 P1-1 adapter 采集或 P1-2 快照；必要时新增轻量 IPC）；失败/无模型返回可读错误，不伪造输出。
5. **UI**：`ExportFormatsModal`（格式/范围/选项/预览/导出）+ 顶部栏导出菜单入口；store/helper（格式列表、默认文件名、范围 items 组装、下载走 `file.save`）；样式 token；两主题。
6. **验证**：`npm run typecheck && npm run lint && npm test && npm run build`；无头 smoke（打开导出弹窗、各格式预览/生成内容断言、无模型提示、下载保存 stub）与截图；`verification.md`。
7. **spec/收尾**：新增 `backend/export-formats.md` + 登记；更新相关 spec；写 `docs/daily/YYYY-MM-DD_p1-export-formats.md` + 索引；归档。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 回滚点

- 纯函数 exporters/rollback/schema-model 与 UI 入口分离；若 UI/下载通道回归，可先隐藏入口保留纯函数与测试；不修改既有任务卡导出 `.sql` 与审查 manifest 契约。
