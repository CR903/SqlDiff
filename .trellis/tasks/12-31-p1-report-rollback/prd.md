# P1-6 审查报告增强与回滚脚本

父任务：`12-31-p1-engineering-suite` · 批次：v0.4 · 依赖：P1-4 回滚配对（共享 `src-core/rollback.ts`）、现有审查 manifest 契约。

## Goal

将审查报告从 JSON+Markdown 提升为可交付/归档的**自包含 HTML 报告**与可选 PDF，支持模板变量/自定义标题，并基于 P1-4 逆向配对生成回滚 SQL（不可逆项显式标注）；保持现有 manifest/JSON/Markdown 契约兼容与安全转义。

## Requirements

- **HTML 报告**：自包含单文件（内联 CSS，零外部请求、无外链资源；可无脚本或仅内联安全脚本），包含概览、统计、覆盖/授权范围提示、按对象/场景差异明细、风险说明、Preflight 结论/建议（如有）、SQL 片段、方向（A→B）、生成时间/版本；支持深/浅主题切换（可选，用内联 CSS 变量）；默认转义所有动态文本，SQL 仅以文本/安全高亮呈现，禁止注入（含 `</script>`/HTML 特殊字符/恶意表名测试）。输出可离线直接打开。
- **PDF 导出**：通过主进程 `webContents.printToPDF`（隐藏窗口/离屏加载自包含 HTML，等待加载完成，页边距/纸张默认 A4，超时与失败清理），保存走 `file.save`；中文正常渲染；无网络请求；失败提示可读且不崩溃。
- **模板变量/标题**：报告标题、项目名、环境、作者、时间等可配置字段（默认值合理）；写入报告头部与文件名/元数据；不写秘密；模板配置可本地保存（renderer localStorage）。
- **回滚脚本**：基于正向 DiffItems 生成逆向回滚 SQL（复用 P1-4 `rollback.ts`），可单卡片/全量导出 `rollback.sql`；DROP TABLE/DROP COLUMN 等不可逆项显式注释标注并汇总；与正向 SQL 配对可测试；不执行。
- **UI**：审查报告预览/导出弹层增强（HTML/PDF/回滚入口、标题/项目/环境/作者字段、预览区）；任务卡或全局均可导出；既有 JSON+Markdown 导出保持可用；两主题 token 样式。
- **约束**：HTML/PDF 生成在纯逻辑/主进程边界清晰（HTML 模板为主进程或 src-core 纯函数；renderer 不直接访问文件系统）；报告不含密码/私钥/连接串；不改变现有 manifest schema（除非新增可选字段并保持兼容）；不引入前端框架/组件库。

## 验收标准

- [ ] HTML 生成纯函数单测/golden：结构完整、无外部 URL 资源标签（`http(s)://` 仅作为文本显示）、所有动态字段转义（含 `<script>`/引号/恶意表名/SQL 片段）；离线浏览器打开验证并在 `verification.md` 记录。
- [ ] PDF 主进程导出实现与单测/注入 fake 测试（printToPDF 调用/临时窗口清理/失败路径）；本地至少一次真实导出成功（中文可见），记录文件大小/路径（不入库秘密）。
- [ ] 模板字段/标题正确写入报告与文件名；默认值/空值处理；配置持久化/恢复默认。
- [ ] 回滚 SQL 单测（可逆/不可逆/汇总注释/与正向配对）及导出流程；不执行 SQL。
- [ ] JSON+Markdown 既有导出回归；UI smoke（报告弹层/字段/预览/下载/PDF/回滚）与两主题截图。
- [ ] `npm run typecheck`、`lint`、`test`、`build` 全通过；spec 更新（新增 `backend/report.md` 或扩展 `manifest-export.md`）；日志与索引完成。
