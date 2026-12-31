# 设计：P1-3 CLI 与 CI schema drift 门禁

父设计见 `.trellis/tasks/12-31-p1-engineering-suite/design.md` §2.3。

## 1. CLI 结构

```text
apps/desktop/
  src-cli/
    main.ts                # 入口：parseArgs → 子命令分发 → 退出码
    args.ts                # 纯参数解析/校验（--a/--b/--format/--out/--fail-on/--name/--engine…）
    source.ts              # 来源识别：snapshot 文件 / DSN / env:VAR → CompareSource 描述
    commands/snapshot.ts   # 调 src-main/snapshots 或 adapter 采集 → SchemaSnapshot JSON 写出
    commands/compare.ts    # 解析来源 → capture/resolve → compare → 报告写出 → 退出码
    outputs.ts             # json/markdown/sql/html 报告生成（复用 src-core 纯函数）
    redact.ts              # DSN/凭据脱敏（纯函数）
  tsconfig.cli.json        # outDir dist-cli，include src-cli + 需要的主进程/核心模块
  tests/cli/*.test.ts      # 参数/来源/退出码/报告/脱敏纯逻辑 + 可选子进程 e2e
```

- `parseArgs`（`node:util`）：不接受未知 flag；`--help`/`--version` 输出用法/版本（读 package.json version 或传入）；错误打印到 stderr + exit 1。
- 不 import `electron`：`src-cli` 只 import `src-core/*`、`src-main/engines/*`、`src-main/snapshots-store`（拆出不含 Electron 的存储逻辑，若现有 `snapshots.ts` 引用 app 路径则 CLI 直接传目录/文件路径）、`src-main/connection`/`metadata`/`compare-run` 的纯逻辑部分。若 `compare-run.ts` 间接引入 Electron 依赖（检查后若不纯），抽出 `compare-sources.ts`/`headless-compare.ts` 供 main 与 CLI 共用。
- 构建：`: `tsconfig.cli.json` extends `tsconfig.json`，`module: commonjs`（与 main 一致，便于 Node 直接运行），outDir `dist-cli`，paths 复用；`package.json` scripts：`"build:cli": "tsc -p tsconfig.cli.json"`、`"cli": "node dist-cli/src-cli/main.js"`（或输出结构 `dist-cli/main.js` 按 tsconfig rootDir 调整）。`npm run build` 可追加 `build:cli` 但须保证不改变 Electron 构建产物；建议 `build` 包含 CLI 编译（或单独脚本，在 implement 验证时二者都过）。

## 2. 命令与参数

### `snapshot`

```text
sqldiff snapshot --url <dsn|env:VAR|${VAR}> --engine <mysql|mariadb|postgres> --name <name> --out <file> [--table-filter <kw>]
```

- 使用 P1-1 engine adapter 建池/采集 `fetchMetadata`（+ `assessVisibility` 可选，失败则 visibility 缺失/保守记录）；构造 P1-2 `SchemaSnapshot`（engine 来自 `--engine`，source 仅 alias=`name`/database/主机端口可脱敏；不保存连接串/用户密码）；`parseSnapshot` 自检后写 `--out`（UTF-8 JSON，原子写可选）。
- 失败（连接/认证/无效 engine/写盘）：stderr 可读中文（脱敏）+ exit 1。

### `compare`

```text
sqldiff compare --a <source> --b <source> [--format md|markdown|json|sql|html] [--out <file>] [--fail-on none|drop|warn|block] [--title <text>]
```

- `<source>`：文件路径（存在且为快照 JSON）或 DSN（`mysql://`、`mariadb://`、`postgres://`、`postgresql://`）或 `env:VAR` / `${VAR}`（从进程环境取 DSN；若值为文件路径亦按文件识别）；不允许同时裸密码参数；DSN 解析用 URL。
- 对比：结构全对象（tables/views/procedures/functions）走引擎 adapter + `compare-run` 的 headless 入口（实时源需采集 metadata/visibility；快照源走 P1-2 parse）；跨引擎 `crossEngineMessage` 报错 exit 1；数据对比不在 P1-3（若 `--scopes` 不提供/不超范围，保持结构）。
- 结果摘要：`stats`、`items`、`coverage`、`visibility`；脱敏来源标签（不输出 DSN 密码）。
- 输出格式：
  - `json`：`{ schemaVersion:1, generatedAt, title?, a:{label,engine,kind}, b:{label,engine,kind}, stats, coverage, visibility, items:[{id, changeType, objectType, name, aspects?, action?, risk, riskNotes?, sql}] }`（字段对齐现有 `DiffItem`/`CompareResult` 精简，确保无秘密）。
  - `markdown`：标题、来源/时间、统计、覆盖/授权提示（复用现有规则措辞）、按对象类型的差异条目与 SQL 代码块；确定性输出（不含毫秒随机）。
  - `sql`：头注释（A→B、时间、风险提示）+ 全量差异 SQL（复用 `toExportSql`/`buildExportText` 排序）。
  - `html`：自包含基础模板（内联 CSS、HTML 转义所有动态内容、无外链/无脚本依赖；P1-6 落地后由共享 HTML 报告模块替换或增强，接口 `renderHtmlReport(result, meta)` 保持兼容）。
- 退出码 / fail-on 语义：

| fail-on | 触发退出码 2 的条件 |
|---|---|
| `none`（默认） | 从不（成功 compare 即 0） |
| `drop` | 任一 DiffItem 为 DROP/DELETE 类破坏性变更（`changeType === 'DROP'` 或 item SQL 含 `DROP TABLE/COLUMN/INDEX/VIEW/FUNCTION/PROCEDURE`/`TRUNCATE`） |
| `warn` | 任一 item `riskLevel` 为 medium 或 high（按现有 risk 级别；含删除/改列等） |
| `block` | 任一 item `riskLevel === 'high'`；若 CLI 未来支持 Preflight（非 P1-3），Preflight BLOCK 等价 high |
| 错误（参数/来源/连接/解析） | 恒为退出码 1，不写半成品报告（或写错误到 stderr） |
| 成功且未触发门禁 | 退出码 0 |

- 退出码汇总打印到 stderr/（不污染 `--out` 文件；stdout 为报告时摘要走 stderr 或仅在非 stdout 场景）。常量化：`EXIT_OK=0/EXIT_ERROR=1/EXIT_GATE=2`。

## 3. 来源解析与脱敏（`src-cli/source.ts`、`redact.ts`）

```ts
type CliSource =
  | { kind: 'snapshot'; path: string; label: string }
  | { kind: 'dsn'; dsn: ParsedDsn; label: string; rawSecretFree: string };
interface ParsedDsn { engine: Engine; host: string; port: number; database: string; user: string; password: string; ssl?: boolean }
export function parseCliSource(raw: string, opts: { env: NodeJS.ProcessEnv; fsExists: (p: string) => boolean }): CliSource;
export function redactDsn(raw: string): string;       // user:***@host...
export function redactText(text: string, secrets: string[]): string; // 已知秘密替换为 ***
```

- `env:NAME` / `${NAME}`：从 env 读取，缺失报错「环境变量 NAME 未设置」；解析后密码仅存内存用于连接，不进入标签/报告/日志；错误信息经 `redactText` 清洗（同时清洗 DSN 原文与密码）。
- DSN 引擎映射：`mysql:`/`mariadb:` → mysql/mariadb；`postgres:`/`postgresql:` → postgres；端口缺省用 `engineDefaultPort`。
- 实时源采集：使用 P1-1 adapter（mysql/mariadb/postgres）；SSH 隧道不在 CLI P1-3（DSN 直连；若后续需要可加 `--ssh` 或节点 JSON）。

## 4. CI 模板（`ci/schema-drift.yml` 或 `.github/workflows/schema-drift.example.yml`）

- 示例（文档化，不默认启用）：`pull_request`/`workflow_dispatch`；`actions/checkout` + Node 20；`npm ci` + `npm run build:cli`（工作目录 `apps/desktop`）；step 运行：
  ```yaml
  node dist-cli/main.js compare \
    --a env:SQLDIFF_A_URL --b env:SQLDIFF_B_URL \
    --format markdown --out drift-report.md --fail-on warn
  env:
    SQLDIFF_A_URL: ${{ secrets.SQLDIFF_A_URL }}
    SQLDIFF_B_URL: ${{ secrets.SQLDIFF_B_URL }}
  ```
  生成 `drift-report.md`/`.json`/`.html`，`actions/upload-artifact@v4` 上传；可选 `GITHUB_STEP_SUMMARY` 写入 Markdown；PR 评论可用 `gh pr comment`（仅同仓库 PR、`GITHUB_TOKEN` 有 `pull-requests: write`），默认放可选 step（失败/无权限不影响门禁结果）。
- 基线快照模式：`--a baseline.snapshot.json --b env:SQLDIFF_B_URL`（快照对比实时）用于无生产库凭据的 PR 检查。
- YAML 用 python/node yaml 校验解析；`docs/cli.md` 给出复制步骤与权限说明。仓库自身不添加无条件触发的 drift 工作流，避免无 secrets 时红灯。

## 5. 测试与验证

- `tests/cli/args.test.ts`：parseArgs 合法/缺参/未知 flag/默认值。
- `tests/cli/source.test.ts`：快照路径/DSN 引擎识别/`env:VAR`/`${VAR}`/缺失变量/非法 DSN/跨引擎错误/`redactDsn`/`redactText`。
- `tests/cli/outputs.test.ts`：json/markdown/sql/html 输出 golden/结构断言；HTML 无 `<script>` 外链、动态内容转义（`<`/`&`/引号）；来源标签无密码；`--fail-on` 矩阵（none/drop/warn/block × 无差异/删除/中危/高危）退出码函数。
- `tests/cli/commands.test.ts`：用两份 fixture 快照（P1-2 格式）跑 compare 命令纯函数/注入 deps，验证报告与退出码；snapshot 命令用 fake adapter。
- 子进程 e2e（可选/无 DB）：构建后 `node dist-cli/main.js compare --a fixtureA.json --b fixtureB.json --format json --fail-on warn` 验证真实退出码与脱敏 stdout；不依赖真实数据库。
- 真实库可选 smoke：`--a mysql://... --b snapshot`（若环境可用；写入 `verification.md`）。
- spec：新增 `backend/cli.md`（命令/参数/fail-on/退出码/来源/脱敏/CI 模板/测试），在 `backend/index.md`、`directory-structure.md` 登记；更新 `backend/snapshot.md` 互通说明。

## 6. 回滚

CLI 独立目录/脚本/tsconfig；若构建或打包冲突，可将 `build:cli` 从 `build` 解耦仅保留独立脚本；桌面端主流程不受影响。
