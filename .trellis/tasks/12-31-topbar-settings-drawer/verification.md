# 验证记录：顶部栏与设置滑出层

日期：2026-12-31
环境：macOS，Node 24，`apps/desktop`，无头 Google Chrome（Playwright，1440×900 与 1100×800）

## 自动化门禁

```text
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 60 文件 / 1013 项全绿（本任务新增 tests/main/external-link.test.ts 10 项）
npm run build       # 通过（tsc --noEmit + vite build + tsc -p tsconfig.main.json）
```

> 注：工作树中同时存在另一条并行任务的未提交改动（任务卡按钮文案「导出」、`GripVertical` 拖拽手柄等），本任务未覆盖这些改动；门禁在包含这些改动的当前工作树上运行通过。

## 无头浏览器交互 smoke

方式：`npm run dev -- --host 127.0.0.1 --port 5191` + Playwright 驱动系统 Chrome；共 87 项断言全部通过；控制台 0 error（仅忽略无关 favicon 404）。截图见 `screenshots/`。

实际断言与结果：

1. **顶部栏入口**：左侧「分组 / 新增 / 导入 / 导出」与右侧「检查更新 / 主题 / GitHub / Preflight 历史 / 设置」各 1 个按钮，可访问名称（`aria-label`）正确；旧「深色智能化」文案与临时 `.theme-quick` 控件已移除；隐藏 `<input type="file" accept="application/json,.json">` 位于 Topbar 内。
2. **节点库去重与回归**：`.pane-left` 中无 `.pane-head-actions`、无 `.lib-tools`、无隐藏 file input；4 个 Tab 保留；搜索无匹配显示空态；历史 Tab 可用；分组折叠/展开 `aria-expanded` 切换正常；hover 节点行显示操作按钮（`opacity=1`）。
3. **导入菜单**：点击「导入」打开 `role=menu`（`aria-expanded=true`），2 项`导入节点 JSON / 导入连接串`；点击「导入节点 JSON」触发文件选择（Playwright `filechooser` 事件）；Esc 与外点均可关闭；点击「导入连接串」打开既有连接串导入弹窗，遮罩可关闭。
4. **导出菜单**：3 项`导出节点 JSON / 导出到 DBeaver / 导出到 DataGrip`；有节点时 DBeaver/DataGrip 未禁用；预览模式下导出节点 JSON 走既有「需在 Electron 中运行」提示；DBeaver / DataGrip 菜单项分别打开对应 ExportModal 且遮罩可关闭。
5. **主题菜单**：3 个 `menuitemradio`（深色/浅色/跟随系统），初始「跟随系统」`aria-checked=true`；选择「深色」后 `documentElement.dataset.theme=dark`，触发按钮图标切换为 Moon；Esc 关闭。
6. **设置抽屉**：`role=dialog` + `aria-modal=true`；5 个分类`主题/配色/配置同步/更新管理/关于我们`；默认主题分类；打开时 `body.style.overflow=hidden`，关闭后恢复。
   - 主题页：三选单选可用，选浅色后 `data-theme=light`、当前生效说明更新为浅色；关闭抽屉后顶部主题菜单「浅色」选中态同步。
   - 配色页：6 个预设色块、默认蓝 `aria-pressed=true`；选紫色后 `--accent-base=#8b5cf6` 且选中态更新；非法 hex `#zzz` 显示错误且不改值；合法 `#10b981` 立即生效并清除错误；「恢复默认蓝」回到 `#3b82f6`；`sqldiff.appearance.v1` 已持久化；「打开节点分组管理」关闭抽屉并打开既有分组管理弹窗。
   - 配置同步 / 更新管理：未注入面板时显示「将在后续版本接入」占位说明。
   - 关于我们：应用名、`版本 v-`（预览模式无 IPC 容错显示 `-`）、7 个开源依赖许可行、`© 2026 SqlDiff`；GitHub 仓库/问题反馈按钮可点，预览模式走「当前为预览模式」提示（无 IPC 时不打开浏览器）。
   - 关闭方式：Esc、遮罩点击、关闭按钮均关闭抽屉。
7. **其他入口**：顶部「检查更新」给出占位 toast「更新检查将在后续版本接入」；顶部 GitHub 在预览模式给出明确提示；「Preflight 历史」打开既有历史弹窗并可关闭。
8. **底部状态栏回归**：通过节点行放入 A/B 并点击「对比」（demo 结果），状态栏显示 `本地示例 · prod-主库 → staging-验证库 · 本地示例数据`；状态栏结构与 `skippedCount`/`visShow` 代码未改。
9. **窄窗口 1100 不溢出**：`minWidth=1100`（`createWindow`），该宽度下 `.topbar` `scrollWidth=clientWidth=1100`、按钮高度 30px 不换行、`.topbar-btn-label` 全部 `display:none`，按钮仍保留 `aria-label` 可访问。
10. **控制台**：0 error。

## 截图索引（`screenshots/`）

- `01-topbar-dark.png` — 深色主题顶部栏
- `01-topbar-dark-or-system.png` — 初始/跟随系统顶部栏
- `02-export-menu.png` — 导出下拉菜单（3 项）
- `03-theme-menu.png` — 主题菜单（三选，选中态）
- `04-settings-theme-dark.png` — 设置抽屉·主题（深色）
- `05-settings-color.png` — 设置抽屉·配色（预设色块/自定义/恢复默认/分组入口）
- `06-settings-sync.png` — 设置抽屉·配置同步占位
- `07-settings-update.png` — 设置抽屉·更新管理占位
- `08-settings-about.png` — 设置抽屉·关于我们
- `09-topbar-light.png` — 浅色主题顶部栏
- `10-settings-theme-light.png` — 设置抽屉·主题（浅色）
- `11-topbar-narrow-1100.png` — 1100 最小宽度顶部栏（只留图标不溢出）

## 未覆盖 / 待后续

- **配置同步 / 更新管理**：按 S2 范围仅提供占位与 `syncPanel`/`updatePanel` 注入接口，待 S3/S4 接入真实面板；顶部「检查更新」当前为占位 toast，S4 替换为更新检测。
- **Electron/CDP 真机**：无头 smoke 运行在 Vite 预览模式（无 preload IPC），因此 `app.openExternal` 的真实主进程调用未在 Electron 内点击验证；白名单与「仅合法 URL 触发 opener」由 `tests/main/external-link.test.ts`（10 项，含注入 opener 测试）覆盖。关于页版本号在预览模式显示 `-`，真实的 `api.app.version()` 取值未在 Electron 内验证。
- **导出 DBeaver/DataGrip 在 0 节点/加载中的禁用态**：逻辑为 `nodesLoading || nodes.length === 0`，smoke 只验证了有节点时可用；禁用态由代码约束，未构造空节点列表进行浏览器断言。
- 节点库既有交互（拖拽放入 A/B 槽、节点测试/编辑/删除、悬停 Popover）未被本任务改动，smoke 覆盖了搜索/Tab/折叠/hover 操作；其余路径依赖既有回归测试与上轮任务验证。

## check 阶段复核补充（2026-12-31）

- `src-main/external-link.ts` 增加「拒绝内嵌空白/控制字符」校验（`new URL()` 会静默剥离 `\t`/`\n`，但 `shell.openExternal` 收到的是原始字符串，故在解析前直接拒绝 `code <= 0x20` 或 `0x7f`）；`tests/main/external-link.test.ts` 补 1 组用例（现共 10 项）。其余 S2 产物未改动。
- 复核后门禁重跑通过：`typecheck` / `lint` / `test`（60 文件 1013 项）/ `build` 全部通过。
