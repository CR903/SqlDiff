# 实施计划：P1-3 CLI 与 CI

前置：P1-2 快照格式（SchemaSnapshot/parse）与 P1-1 engine adapter（至少 MySQL/MariaDB；PG 按 P1-1 实际）。

## 执行清单

1. **CLI 骨架**：`src-cli/main.ts`、`args.ts`、`source.ts`、`redact.ts`；`tsconfig.cli.json`、`package.json` `build:cli`/`cli` 脚本；确认 CLI 编译产物不 import Electron（grep dist-cli）。
2. **纯逻辑与命令**：`outputs.ts`（json/markdown/sql/html 渲染）+ `fail-on` 判定；`commands/compare.ts`（解析来源 → 快照/实时采集 → compare → 输出 → 退出码）；`commands/snapshot.ts`（adapter 采集 → SchemaSnapshot 写文件）；复用 P1-2 `parseSnapshot` 与 P1-1 adapters；必要时抽出 headless compare 入口（避免 Electron 依赖）。
3. **脱敏**：DSN/密码/环境变量值在所有 stderr/日志/报告/HTML 中替换为 `***`；测试断言。
4. **CI 模板与文档**：`ci/schema-drift.yml` 模板（artifact + step summary + 可选 PR 评论）+ `docs/cli.md`（命令/退出码/fail-on/环境变量/复制说明）；YAML 校验。
5. **测试**：`tests/cli/*.test.ts` 覆盖 args/source/outputs/fail-on/commands/redact；构建后子进程 e2e 用 fixture 快照验证真实退出码与输出（含 `--out`）；真实库 smoke 可选记录。
6. **验证**：`npm run typecheck && npm run lint && npm test && npm run build && npm run build:cli`；`verification.md` 记录构建产物无 Electron、退出码矩阵、脱敏断言、未实测项。
7. **spec/收尾**：新增 `backend/cli.md` + 登记；更新 `docs/cli.md` 链接/`docs/index.md`（如作为文档）；写 `docs/daily/YYYY-MM-DD_p1-cli-ci.md` + 索引；归档。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build && npm run build:cli
node dist-cli/main.js compare --a tests/cli/fixtures/a.snapshot.json --b tests/cli/fixtures/b.snapshot.json --format json --fail-on warn
```

## 回滚点

- CLI 独立目录/脚本；如 `build` 集成 CLI 出问题，把 `build:cli` 拆为独立命令并保留桌面 build 不变。
- 如共享 `compare-run`/adapter 抽取影响桌面端，改为 CLI 侧适配层调用既有函数，不改主进程既有路径。
