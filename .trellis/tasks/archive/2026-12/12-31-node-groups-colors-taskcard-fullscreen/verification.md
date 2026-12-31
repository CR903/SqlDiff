# 验证记录

日期：2026-12-31
环境：macOS，Node 22，`apps/desktop`，无头 Google Chrome（Playwright，1500×950）

## 自动化门禁

```text
npm run typecheck   # 通过
npm run lint        # 通过
npm test            # 57 文件 / 975 项全绿（新增 node-groups 16 项 + store-node-groups 11 项）
npm run build       # 通过（tsc --noEmit + vite build + tsc -p tsconfig.main.json）
```

## 无头浏览器交互 smoke

方式：`npm run dev -- --host 127.0.0.1 --port 5189` + Playwright 驱动系统 Chrome；控制台 0 error（仅忽略无关 favicon 404）。截图见 `screenshots/`。

实际断言与结果：

1. 初始种子节点按图片结构分区：分组头包含旋转箭头 + 文件夹图标 + 名称 + `1/1` 计数；节点为紧凑行 `.node-row`，左边框计算色 `rgb(239, 68, 68)`。
2. 打开「节点分组管理」→ 新增「测试分组」并选 `#22c55e` → 保存后列表出现；`localStorage['sqldiff.nodeGroups.v1']` 写入。
3. 重命名「生产」→「生产环境」→ 列表更新，节点行悬停 Popover 中分组同步为「生产环境」（预览模式本地节点同步）。
4. 导出分组：下载 `sqldiff_node_groups_*.json`，`kind === 'sqldiff-node-groups'` 且包含新名称与颜色；导入合法 JSON 后出现「导入分组」；导入 `kind:'other'` 文件显示「导入分组失败：分组文件类型不匹配…」，原配置未被污染。
5. 删除「测试分组」成功（默认分组删按钮禁用）。
6. 编辑节点弹窗分组下拉选项包含：`默认分组 / 生产环境 / 预发 / 本地 / 导入分组`。
7. 选中 `prod-主库` 与 `staging-验证库` 放入 A/B 槽：槽徽标为 `生产环境`、`预发`，A 槽边框 `rgb(239, 68, 68)`。
8. 点击对比（无 IPC demo 结果）生成任务卡：方向提示 `A · 生产环境 → B · 预发`，分色条与徽标渲染。
9. 点击任务卡右上角全屏按钮：弹窗 `role=dialog`，尺寸 1400×874（96vw×92vh 上限内），包含 `.task-card.expanded`、SQL 预览与 `复制 / 导出 .sql / 审查 / ⚠ 风险 / Preflight` 全部操作按钮；Esc 关闭成功；遮罩点击关闭成功。
10. 页面控制台错误：空数组。
11. 分组折叠 smoke：点击「生产」分组头（`aria-label="折叠分组 生产"`），节点卡从 3 张变为 2 张、`aria-expanded=false`，写入 `sqldiff.collapsedNodeGroups.v1`；刷新页面后保持折叠（仍 2 张、`aria-expanded=false`）；再次点击展开恢复 3 张。截图 `screenshots/04-group-collapsed.png`。
12. 修复记录：首次 smoke 发现预览模式首次启动时 `sqldiff.nodeGroups.v1` 未落盘，分组 id 刷新后重新生成导致折叠记忆失效；已在 store 初始化时写回归一化分组，复测通过。
13. 图片式节点库布局 smoke（`screenshots/05-node-library-layout-hover.png`）：
    - 3 个分组头均有文件夹图标、旋转箭头、`1/1` 计数；3 条紧凑节点行；
    - hover 节点行显示操作按钮 `[取消收藏, 测试连接, 编辑节点, 删除节点]`（opacity=1），同时弹出 `.node-info-popover`，包含 名称/URL/主机/Port/用户名/数据库/类型 MySQL/分组/SSH/连接测试/标签/使用次数，无 password/secret 字段；
    - hover 操作可用：编辑打开节点弹窗且分组下拉包含默认分组/生产；测试触发预览模式提示 toast；收藏切换成功；
    - 折叠后行数 3→2、文件夹图标保留、`aria-expanded=false`；刷新后仍 2 行且折叠保持；展开恢复 3 行；
    - 点击节点行仍可放入 A/B 槽，槽徽标显示 生产/预发。
14. 悬停边框渐进描边 smoke（`screenshots/06-node-hover-border.png`）：
    - 节点行左侧常驻分组色边框 `border-left-color = rgb(239, 68, 68)`；
    - 初始 SVG 矩形 `stroke = rgb(239, 68, 68)`（生产分组色）、`pathLength=100`、`stroke-dashoffset=100px`（隐藏），顺时针路径从上边框→右边框→下边框→左边框，最终与常驻左边框在左下角对接闭合；
    - hover 后 180ms 处于中间态（如 `14.38px`），650ms 后 `stroke-dashoffset=0px` 完全闭合；覆盖层与节点行边框盒对齐（244×38，SVG 243×38，差 ≤1px）；
    - 移出节点行后恢复 `stroke-dashoffset=100px`。
15. 图标库 smoke（`screenshots/07-icons-group-modal.png`、`screenshots/08-icons-page.png`）：
    - 页面初始渲染 41 个 `svg.lucide` 图标，覆盖品牌、历史、标签页、搜索、分组文件夹/箭头、数据库、收藏/测试/编辑/删除等；
    - 分组管理弹窗包含文件夹设置、新增、导出、导入、编辑、删除图标；节点弹窗包含编辑、测试、保存图标；
    - 对比后任务卡包含全屏、复制、导出、审查、风险、Preflight 图标；对比区包含交换与对比图标；0 页面错误。

## 已知未覆盖

- 无真实 MySQL / Electron 主进程环境，未做 IPC 节点重命名/删除的真实主进程端到端点击；该路径由 `tests/renderer/store-node-groups.test.ts` 的 fake IPC 断言覆盖。
- 全屏 SQL 超过 30 条时的滚动加载复用原 `TaskCard` 同一分页逻辑，未构造 31+ 条真实数据做浏览器滚动验证；既有分页逻辑与单测未改动。
