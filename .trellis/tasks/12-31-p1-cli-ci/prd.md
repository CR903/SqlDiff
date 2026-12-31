# P1-3 CLI 与 CI：schema drift 门禁

父任务：`12-31-p1-engineering-suite` · 批次：v0.3 · 依赖：P1-2 快照格式、P1-1 引擎适配（CLI 可先支持 MySQL/MariaDB/PostgreSQL 已实现部分）。

## Goal

提供不依赖 Electron GUI 的 headless CLI：生成 Schema 快照、对比快照/实时库、输出 JSON/Markdown/SQL/HTML 报告并按规则返回退出码；提供 GitHub Actions 示例实现 PR 级 schema drift 门禁（报告 artifact / 可选 PR 评论），凭据不落日志与产物。

## Requirements

### 构建与运行边界
- 新增 `src-cli/` 与 `tsconfig.cli.json`，编译输出 `dist-cli/`（`npm run build:cli`）；CLI 可 `node dist-cli/main.js` 运行，**不 import Electron**（不依赖 `electron`、`BrowserWindow`），复用 `src-core` 与 `src-main` 中无 GUI 依赖的 adapter/采集/快照/对比模块。
- 渲染层/主进程既有打包不因 CLI 抽取回归；`npm run build` 仍通过，`npm run build:cli` 单独可跑；可增加 `bin`/`sqldiff` 包装脚本（可选）。

### 命令
- `sqldiff snapshot`：从实时数据库采集并写出快照文件（复用 P1-2 `SchemaSnapshot` v1 格式）；参数至少含引擎/连接（见下）、快照名称、输出路径；表过滤可选；不写秘密。
- `sqldiff compare`：对比两个来源，来源可为快照文件或实时数据库（DSN）；输出格式 `json | markdown | sql | html`（默认 markdown）；`--out <file>`（否则 stdout）；`--fail-on <none|drop|warn|block>`（默认 none，语义见 design）；退出码约定：0 成功且未触发门禁 / 2 成功但触发门禁 / 1 参数/连接/对比失败；错误信息可读且脱敏。
- 输入来源识别：路径存在且为 `.json` 快照 → 快照；`mysql://`、`mariadb://`、`postgres://`/`postgresql://` DSN → 实时库；`env:VAR` / `${VAR}` 读取环境变量中的 DSN（推荐 CI 用法，避免命令行暴露密码）；跨引擎拒绝（复用 `crossEngineMessage`）。
- 结构对比范围：表/列/索引/视图/过程/函数（通过现有 compare 管线）；P1-3 以结构为主，数据对比不在 CLI 范围（标注后续 P1-5/P1-10）。
- 输出：
  - `json`：含 schema 版本、生成时间、A/B 来源标签（脱敏）、统计、覆盖/授权范围、差异条目（动作/对象/风险/SQL），无秘密；
  - `markdown`：摘要 + 覆盖/授权提示 + 按对象/动作的差异列表 + SQL（复用现有 manifest/报告纯函数或等价输出）；
  - `sql`：合并的差异 SQL（方向 A→B，带注释头）；
  - `html`：自包含基础 HTML（无外链、内容转义；与 P1-6 报告共享渲染器，P1-6 完成后自动增强）。
- 报告/错误/日志均不得包含 DSN 密码、节点密码/私钥/连接串原文；对输出做脱敏断言测试。

### CI 示例
- 提供 GitHub Actions 工作流示例（放 `ci/` 或 `.github/workflows` 模板，避免在无 secrets 时破坏仓库 CI）：PR/手动触发，读取 `SQLDIFF_A_URL`/`SQLDIFF_B_URL`（或基线快照文件）→ 运行 `sqldiff compare --fail-on ... --format markdown/html/json` → 上传报告 artifact → 可选 `gh pr comment`/step summary；失败不泄露 secrets。
- `docs/cli.md` 记录命令、退出码、fail-on 语义、CI 示例复制方式、凭据环境变量、与桌面端快照互通说明。
- 提供本地 e2e 示例/测试：用两份 fixture 快照跑 CLI（不依赖真实数据库），验证格式/退出码/脱敏；真实 MySQL/PG 可选 smoke。

## 约束

- 不执行生成 SQL；CLI 只读查询（engine adapter 只读）。
- 不新增重型 CLI 框架依赖（可用 Node 内置 `util.parseArgs`）；如新增依赖需说明并更新 lock。
- 不修改桌面端既有 `compare.run`/导出契约语义；快照格式与 P1-2 完全一致（两处生成可互读）。
- 渲染层不受影响；spec 更新（`backend/cli.md` 新契约 + 索引）。

## 验收标准

- [ ] `npm run build`、`npm run build:cli`、`npm run typecheck`、`npm run lint`、`npm test` 全部通过；CLI 产物不引用 Electron。
- [ ] `snapshot` 命令可从实时库（或注入 fake adapter 单测）生成合法 P1-2 快照；`compare` 支持快照↔快照与快照↔实时（fake/可选真实 smoke）；跨引擎/无效来源/损坏快照给出可读错误与非 0 退出码。
- [ ] 四种输出格式（json/markdown/sql/html）均生成且结构/转义/脱敏测试通过；`--out` 写文件；stdout 模式正常。
- [ ] `--fail-on none/drop/warn/block` 对夹具差异返回正确退出码（0/2/1 区分），单测覆盖无差异/有删除/有中高风险/触发门禁。
- [ ] 凭据脱敏：DSN 密码、`env:VAR` 值不出现在 stdout/stderr/报告/日志；测试断言。
- [ ] CI 示例 YAML 可解析并在 `docs/cli.md` 说明（PR 评论可选、artifact 上传），不引入必失败的默认工作流。
- [ ] spec 新增 `backend/cli.md` 并登记；开发日志 + 索引完成。
