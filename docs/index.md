# 开发日志索引

唯一索引。每篇 `docs/daily/*.md` 在此占一行，按年月分表格，最近在前。

用法说明见 [`README.md`](./README.md)，日志模板见 [`template.md`](./template.md)。

## 2027-01

| 日期 | 任务 | 一句话 |
|---|---|---|
| 2027-01-01 | [p1-schema-snapshot](./daily/2027-01-01_p1-schema-snapshot.md) | P1-2 离线 Schema 快照与对比：快照 v1 格式/严格校验（拒敏感字段）/userData 存储与 snapshots.* IPC（capture/list/rename/remove/import）、CompareRequest 来源扩展（快照↔库/快照↔快照、跨引擎与数据作用域拒绝、缺 visibility 保守收窄、Preflight 门控）、快照管理弹窗与 A/B 来源切换；新增 62 项（86 文件/1391 项全绿）+ 无头 smoke；真实 DB 未实测已记录 |
| 2027-01-01 | [p1-multi-engine](./daily/2027-01-01_p1-multi-engine.md) | P1-1 多引擎第一步：新增 engine 注册表与 NodeMeta.engine 全链路、主进程 mysql/mariadb 与 PostgreSQL（pg + SSH 隧道 + pg_catalog 规范 DDL）适配层、PG 方言结构 diff/数据 SQL/导出适配、跨引擎双重拒绝与 PG Preflight 拒绝；新增 109 项（81 文件/1329 项全绿）+ 无头 smoke；真实 DB 未实测已记录 |

## 2026-12

| 日期 | 任务 | 一句话 |
|---|---|---|
| 2026-12-31 | [theme-statusbar](./daily/2026-12-31_theme-statusbar.md) | 父任务集成：双主题/强调色 + 顶部栏与设置抽屉 + Gist 配置同步 + 更新管理 4 子任务全部落地并入路线图（`docs/roadmap.md`）；clean worktree 1186 项全绿 + 集成无头冒烟 + 逐条验收；修复 store-sync 假时钟偶发失败 |
| 2026-12-31 | [update-management](./daily/2026-12-31_update-management.md) | 检查更新与更新管理：版本/Release/资产/下载白名单纯逻辑、update-manager 模式分流（electron-updater / 未签名 mac 下载 dmg 降级）、api.update IPC、更新弹窗与设置页、electron-updater 依赖 + publish/artifactName + Release workflow；1195 项全绿 + 本地打包核验 |
| 2026-12-31 | [config-sync-gist](./daily/2026-12-31_config-sync-gist.md) | GitHub Gist 私有配置同步：同步文档 schema/按 updatedAt 合并/tombstone、加密配置存储、PBKDF2+AES-GCM 秘密加密、Gist 客户端与 sync-manager、api.sync IPC、自动防抖同步与设置面板；新增 101 项单测 + 并修 4 处同步边界，1115 项全绿 |
| 2026-12-31 | [topbar-settings-drawer](./daily/2026-12-31_topbar-settings-drawer.md) | 顶部栏重构（左 分组/新增/导入▾/导出▾；右 检查更新/主题菜单/GitHub/Preflight 历史/设置）+ 节点库去重；右侧设置滑出层 5 分类（主题/配色/关于可用，同步/更新占位）；app.openExternal 白名单 IPC 加固；1013 项全绿 + 87 项无头 smoke |
| 2026-12-31 | [theme-color-system](./daily/2026-12-31_theme-color-system.md) | 深/浅/跟随系统主题与强调色系统：styles.css 全量颜色 token 化（深色基线零回归 + 浅灰白浅色）、src-core/renderer appearance（localStorage+首帧防闪+对比色）、Zustand 外观状态、+20 项单测与 77 项无头 smoke |
| 2026-12-31 | [node-groups-colors-taskcard-fullscreen](./daily/2026-12-31_node-groups-colors-taskcard-fullscreen.md) | 节点库支持图片式分组/颜色（文件夹图标、折叠记忆、左边框常驻分组色 + hover 顺时针渐进描边对接左边框 + lucide 图标体系、操作与连接信息 Popover）与分组独立导入导出（随节点 JSON 携带）；A-B 槽/任务卡显示分组提醒；任务卡右上角全屏查看复用同一卡片；975 项全绿 + 无头 Chrome smoke |
| 2026-12-31 | [taskboard-layout-scroll](./daily/2026-12-31_taskboard-layout-scroll.md) | 任务板改单一横向轨道：多场景不再上下堆叠而是横向追加任务卡；任务卡撑满内容区高度、SQL 预览自适应；统一深色滚动条样式；943 项全绿 + 无头布局 smoke |
| 2026-12-31 | [scenario-taskboard](./daily/2026-12-31_scenario-taskboard.md) | 结构筛选重构为可配置场景任务板：场景驱动对比范围，每规则一卡横向滚动，按卡复制/导出/审查/Preflight；移除右栏与旧差异表，修复左栏横向溢出；941 项全绿 + 浏览器/Electron smoke |

## 2026-10

| 日期 | 任务 | 一句话 |
|---|---|---|
| 2026-10-06 | [generated-ddl-escape](./daily/2026-10-06_generated-ddl-escape.md) | 结构 DDL 转义硬化：diff.ts 11 处 escapeDataIdent，常规输出 byte-stable；907 项全绿 |
| 2026-10-06 | [guard-tighten-comment-fix](./daily/2026-10-06_guard-tighten-comment-fix.md) | 守卫收紧：port 对齐写侧 1–65535、id 非空、diffCount 有限数；899 项全绿 |
| 2026-10-05 | [contract-test-landing](./daily/2026-10-05_contract-test-landing.md) | 父任务集成复核：748 → 887 项（+139），产品代码零改动；规划期抓 5 处 spec 漂移，记录 generated DDL 未转义边界 |
| 2026-10-05 | [export-e2e-landing](./daily/2026-10-05_export-e2e-landing.md) | 补齐 §11.1 保密硬边界断言（Preflight 四产物 + Manifest，全仓首次）+ 导出按钮真机 UI E2E；终审发现 Playwright trace 不掩码密码，已默认关 trace |
| 2026-10-05 | [unit-test-gap-landing](./daily/2026-10-05_unit-test-gap-landing.md) | 补齐 9 个零直测导出（+122 项，748→870）：`escapeDataIdent` 注入防线、两个反序列化守卫判别矩阵；产品代码零改动。顺带发现生成的 ALTER 语句未转义（已知边界，不从不执行） |
| 2026-10-05 | [e2e-env-readiness](./daily/2026-10-05_e2e-env-readiness.md) | preflight 真机 E2E 环境就绪：5.7 建 `sqldiff@%` 远程账号、dotenv 自动加载 `.env.e2e`、spec 去写死 IP、8.x 单机化；真机 5.7.44 + 8.0.46 四项全过 |
| 2026-10-05 | [docs-spec-drift-cleanup](./daily/2026-10-05_docs-spec-drift-cleanup.md) | 清理 spec 里 9 处不存在的 `mysqldiff/` 引用；`docs/` 移出 `.gitignore`，建立四件套让 AGENTS.md 门禁可执行 |

## 2026-09

暂无（此前任务只记 `.trellis/workspace/*/journal-*.md`，按 R9 不追溯补写）

## 其他文档

| 文件 | 内容 |
|---|---|
| [plan.md](./plan.md) | 产品规划 |
| [roadmap.md](./roadmap.md) | 功能开发清单（P0–P3 路线图，含竞品调研摘要） |
| [README.md](./README.md) | docs 使用指南与门禁说明 |
| [template.md](./template.md) | 任务日志模板 |
| [knowledge/index.md](./knowledge/index.md) | 可复用知识沉淀 |
