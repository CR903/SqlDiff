# 2026-12-31 topbar-settings-drawer

- **Trellis 任务**：`.trellis/tasks/12-31-topbar-settings-drawer/`
- **日期**：2026-12-31
- **类型**：feature（父任务 `12-31-theme-statusbar` 子任务 S2）

## 做了什么

- 新增 `src-renderer/topbar.tsx`：顶部栏左侧常用操作组（分组 / 新增 / 导入▾（节点 JSON、连接串）/ 导出▾（节点 JSON、DBeaver、DataGrip）），右侧系统入口组（检查更新 / 主题三选菜单 / GitHub / Preflight 历史 / 设置）；下拉菜单为通用 `MenuButton`（`role=menu`/`menuitem`/`menuitemradio`、`aria-expanded`、外点/Esc/键盘关闭、禁用项、焦点回还）；隐藏文件选择器上移至 Topbar；窄窗口 1180px 断点隐藏按钮文字只留图标（保留 aria-label/title）。
- 新增 `src-renderer/settings-drawer.tsx`：右侧滑出层（遮罩、Esc/遮罩/关闭按钮、body 滚动锁定、滑入动画与 reduced-motion），左侧 5 分类导航；主题页三选与顶部菜单共用 store；配色页 6 预设 + 自定义取色/hex 校验/恢复默认 + 「节点分组颜色」入口（先关抽屉再开分组管理）；关于页版本（`app.version` 容错 `-`）、GitHub/Issues 外链、7 项许可、版权；配置同步/更新管理先保留 `syncPanel`/`updatePanel` 占位插槽供 S3/S4 注入。
- `App.tsx` 接入顶部栏与 `SettingsDrawer`（本地 `settingsOpen`/`settingsSection`），移除 `NodeLibrary` 中重复的 `.pane-head-actions`/`.lib-tools`/隐藏 input 及 7 个旧回调 props，保留节点库其余交互；移除 S1 临时 `.theme-quick` 主题选择控件。
- 新增主进程 `src-main/external-link.ts`（`isAllowedExternalUrl` / `openAllowedExternal`）与 `app.openExternal` IPC（仅 https + `github.com` + `/CR903/SqlDiff` 路径，拒绝裸 IP/端口/userinfo/相似域名/空白与控制字符，非法不调用 `shell.openExternal`），`preload.ts` 暴露 `api.app.openExternal`。
- 更新前端/后端 spec（component-guidelines、directory-structure、hook-guidelines、state-management、backend/index、backend/directory-structure）并记录验证（12 张两主题截图 + 无头 smoke 87 项断言）。

## 为什么这么做

常用入口原先分散在左侧节点库里，与顶部品牌栏割裂且空间紧张；把入口按参考图的信息层级收敛到顶部栏（左操作/右系统、图标+文字、中间留白），节点库保留搜索/分组/节点本体，避免双入口。设置项增加后需要承载页面与插槽，采用右侧滑出层而非弹窗，便于 S3/S4 后续注入配置同步与更新管理面板。外链一律经主进程白名单，避免 renderer 任意打开 URL。

## 改了哪些文件

| 文件 | 改动 |
|---|---|
| `apps/desktop/src-renderer/topbar.tsx` | 新建：Topbar、MenuButton、导入/导出/主题菜单与隐藏 file input |
| `apps/desktop/src-renderer/settings-drawer.tsx` | 新建：SettingsDrawer、主题/配色/关于面板与同步/更新占位 |
| `apps/desktop/src-main/external-link.ts` | 新建：外链白名单校验与打开封装 |
| `apps/desktop/tests/main/external-link.test.ts` | 新建：白名单放行/拒绝矩阵 + 注入 opener 10 项测试 |
| `apps/desktop/src-main/main.ts` / `preload.ts` | 修改：注册 `app.open-external`，暴露 `app.openExternal` |
| `apps/desktop/src-renderer/App.tsx` | 修改：顶部栏替换、设置抽屉状态与接线、NodeLibrary 去重（本任务提交仅含这些改动） |
| `apps/desktop/src-renderer/styles.css` | 修改：顶部栏/菜单/设置抽屉/配色/关于样式，全量 token，1180 断点与 reduced-motion（本任务提交仅含这些改动） |
| `.trellis/spec/frontend/*.md`、`.trellis/spec/backend/*.md` | 修改：Topbar/SettingsDrawer 契约、目录、hook、状态、openExternal 白名单 |
| `.trellis/tasks/12-31-topbar-settings-drawer/` | 任务验证记录与 12 张截图 |

## 踩到的坑

- **坑位**：`new URL()` 会静默剥离 `\t`/`\n`，若只校验解析后的 URL 再把原始字符串交给 `shell.openExternal`，校验与实际打开的参数不一致。
  **根因**：WHATWG URL 解析器对 ASCII 制表/换行做清理，解析成功不代表原始字符串干净。
  **通用解法**：在白名单校验入口先拒绝含空白/控制字符（码点 ≤ 0x20 或 0x7f）的原始字符串，再解析并校验协议/主机/路径；单测同时覆盖原始串与解除 opener 调用。已写入 `backend/index.md` 契约与 `tests/main/external-link.test.ts`。
- **坑位**：已安装的 `lucide-react` 版本没有 `Github` 品牌图标。
  **根因**：lucide 后续版本移除品牌类图标。
  **通用解法**：保证可访问名称（`aria-label="GitHub"` + title）不依赖图标名，选用语义接近的通用图标（`GitFork`），不要为单一图标引入新图标库。

## 可沉淀知识

- [x] 已写入 `.trellis/spec/frontend/component-guidelines.md`、`directory-structure.md`、`hook-guidelines.md`、`state-management.md` 与 `.trellis/spec/backend/index.md`、`directory-structure.md`（Topbar/SettingsDrawer 契约、外链白名单安全边界、隐藏文件选择器位置），不另建知识文件

## 遗留 / 后续

- [ ] 配置同步面板由 S3（`12-31-config-sync-gist`）替换占位；更新管理面板与顶部「检查更新」真实逻辑由 S4（`12-31-update-management`）替换占位 toast。
- [ ] `app.openExternal` 真实 Electron 点击、关于页真实版本号在预览模式显示 `-`：当前由单测与容错覆盖，可在 S4 的 Electron 冒烟时顺带验证。
- [ ] 导出 DBeaver/DataGrip 在 0 节点/加载中禁用态由代码条件约束，可在后续 E2E 补断言。
- [ ] 工作树中并行指令的节点拖拽排序（`node-groups.ts`/`store.ts`/`App.tsx`/`styles.css`/测试）与任务卡「导出」文案改动未包含在本任务提交中，保持原样。

## 验证

```text
cd apps/desktop
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 60 文件 / 1013 项全绿（S2 新增 external-link 10 项；并行拖拽单测另计）
npm run build       # 通过
```

无头 Chrome（Playwright + Vite dev）87 项断言通过：顶部栏左右入口与菜单开合、导入 JSON/连接串、导出 DBeaver/DataGrip 弹窗、主题菜单与设置抽屉同步、配色页预设/自定义/非法 hex/恢复默认/分组入口、关于页版本与 7 项许可、Esc/遮罩/关闭、节点库去重与搜索/Tab/折叠/hover 回归、demo 状态栏 `本地示例 ·`、1100 宽度无溢出并隐藏按钮文字；控制台 0 error；12 张深浅两主题截图见任务 `screenshots/`，详见 `verification.md`。

S2 独立提交（不含并行改动）在临时 clean worktree 复跑通过：typecheck / lint / 1005 项测试 / build。

复核（trellis-check）：可提交；自查补充外链内嵌空白/控制字符拒绝与用例（测试 1013 项），未发现其他阻断问题。
