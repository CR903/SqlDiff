# P1-4 迁移与建模格式导出生态

父任务：`12-31-p1-engineering-suite` · 批次：v0.3 · 依赖：P1-1 方言（可先兼容 MySQL/MariaDB；PostgreSQL 按 P1-1 落地）；建模格式的完整 schema 模型可复用 P1-2 快照/元数据；回滚配对与 P1-6 共用。

## Goal

把当前对比结果导出为工程流可直接使用的产物：迁移格式（Liquibase XML/YAML、Flyway、golang-migrate、dbmate、通用 up/down SQL）、建模/文档格式（DBML、Mermaid erDiagram、Prisma schema、JSON 清单），并在不执行 SQL 的前提下提供逆向回滚脚本；全部纯函数生成 + golden 单测。

## Requirements

### 导出入口与范围
- 导出范围基于当前任务板差异（`effectiveItems`/选中场景任务卡或全量当前结果）：提供「迁移/建模格式导出」入口（顶部栏导出菜单新增项或任务板工具，复用现有 modal 样式）；可选择导出格式、包含范围（全部差异 / 按场景任务卡）、是否包含回滚脚本（适用格式）、文件名/时间戳（默认确定性/可指定）。
- 所有格式输出均附方向说明（A → B）、生成时间、工具/版本、风险提示（若有高风险/Preflight 结论可摘要）、以及「仅生成不执行」声明；不包含任何节点密码/连接串/秘密。
- 输出通过现有 `file.save`（单文件或多文件 bundle）落盘；预览/文件名在 `verification.md` 记录。

### 迁移格式
- **Liquibase changelog**（XML 与 YAML 两种）：每个差异条目一个 `changeSet`（id 稳定可读、author 可配置默认 `sqldiff`），change 使用 `<sql>`/`sql` 类型携带差异 SQL（按方言语句）；正确 XML 转义（`& < > " '`）；YAML 字符串正确引用/转义（含 `: # -` 与换行）；changelog 头合法（`xmlns` / `databaseChangeLog`）。
- **Flyway**：`V<timestamp>__<description>.sql`（up）+ 可选 `U<timestamp>__<description>.sql`（undo）；SQL 头部注释（方向/生成时间/提示）；文件名/描述可自定义且非法字符归一。
- **golang-migrate**：`<timestamp>_<description>.up.sql` 与 `<timestamp>_<description>.down.sql`。
- **dbmate**：单 SQL 文件含 `-- migrate:up` 与 `-- migrate:down` 段。
- **通用 up/down**：`up.sql`（正向差异 SQL）与 `down.sql`（逆向 SQL；不可逆变更以注释标注并说明需人工处理）。
- 回滚/逆向：`src-core/rollback.ts` 从 DiffItem 配对逆操作（CREATE TABLE→DROP TABLE；ADD COLUMN→DROP COLUMN；DROP COLUMN→无法恢复原数据/结构仅注释提示；MODIFY/ALTER→反向定义或注释；DROP INDEX→CREATE INDEX；CREATE INDEX→DROP INDEX；视图/例程创建/修改/删除配对；数据 DML 逆操作若存在）；无法安全逆向的条目在 down 脚本以 `-- 不可逆（需人工处理）：...` 显式标注，不伪造 SQL。

### 建模/文档格式
- **DBML**：`Table "name" { column type [pk, not null, unique, default...] Note: ... }` + `Ref` 外键关系（可从规范化 schema model 取得时）；
- **Mermaid**：`erDiagram` 表实体 + 列/类型 + 关系（有 FK 时）；
- **Prisma schema**：`model Name { field Type @id @default(...) ... @@map(...) }`（只读结构映射；MySQL/PG 类型映射表；无法映射类型以注释/降级 `String` 并标注）；
- **JSON 清单**：结构化差异列表（同当前结果字段精简 {schemaVersion, generatedAt, direction, items, stats, risks}）。
- 建模格式需要完整 schema 模型：来源优先级 = 当前选择的基线与目标 schema（实时节点元数据或 P1-2 快照元数据）；无法取得完整模型时给出明确提示（禁用/报错），不输出半截伪造模型。schema 模型转换纯函数放 `src-core/schema-model.ts`（可先复用现有 DDL 解析；P1-1 后按方言适配）。

### 约束
- 纯函数导出模块 `src-core/exporters/`（不依赖 DOM/Node 文件系统，返回 `{fileName, content}[]`）；主进程仅做 `file.save` 落盘（可新增 `export.formats` IPC 返回文件内容，renderer 调用现有保存通道）。
- 不引入重型模板/序列化依赖；XML/YAML/HTML 转义自己实现并测试（或复用已有安全工具）；如需 `xlsx` 等留 P1-5。
- 不执行生成 SQL；不改动既有任务卡复制/导出 `.sql` 行为；既有审查 manifest 契约保持不变（可复用其结构生成 JSON 清单，但 JSON 清单 schema 独立 `kind`）。
- 深浅主题 UI 复用 token。

## 验收标准

- [ ] `src-core/exporters/` 各格式纯函数 + `tests/core/exporters*.test.ts` golden：Liquibase XML/YAML、Flyway up/undo、golang-migrate up/down、dbmate、plain up/down、DBML、Mermaid、Prisma、JSON 清单；转义（引号/XML/YAML 特殊字符/换行/`--` 注释注入）与方向/时间头测试。
- [ ] `rollback.ts` 逆向配对单测：可逆项正确反向、不可逆项显式注释且不生成危险伪 SQL；与飞行/普通 down 共用。
- [ ] 对同一组 DiffItems，各格式文件命名正确、内容确定性（固定入参/时间时 golden 稳定）、不含秘密；导出方向/风险提示存在。
- [ ] 建模格式：从固定 schema model/metadata 生成 DBML/Mermaid/Prisma 并 golden；无法取得模型时明确错误/禁用；类型映射单测。
- [ ] UI 入口可用：选择格式与范围、预览/下载（bundle 多文件走 `file.save`），覆盖真实差异/demo 结果；两主题截图；无头 smoke 记录。
- [ ] `npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 全通过；spec 新增 `backend/export-formats.md` 并登记；日志/索引完成。
