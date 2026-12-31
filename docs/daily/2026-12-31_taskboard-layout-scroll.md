# 2026-12-31 taskboard-layout-scroll

- **Trellis 任务**：`.trellis/tasks/12-31-taskboard-layout-scroll/`
- **日期**：2026-12-31
- **类型**：style / layout（任务板布局与滚动条）

## 做了什么

- `apps/desktop/src-renderer/App.tsx`：`ScenarioTaskBoard` 在提示条/空态之后增加 `.task-board-track`，把全部场景分组包进同一个横向滚动容器；场景分组、任务卡均横向追加。
- `apps/desktop/src-renderer/styles.css`：
  - `.task-board` 改为纵向 flex 容器，`.task-board-track` 作为唯一的横向滚动区（`overflow-x:auto`，`align-items:stretch`）；
  - `.task-cards` / `.task-card` 改为拉伸布局，任务卡默认 `height:100%` 撑满任务板内容区高度，SQL 预览 `flex:1` 占用剩余高度并在卡内竖向滚动；内容超长时卡内滚动；
  - 全局深色滚动条（WebKit + Firefox）：轨道 `#0b0f14`、滑块 `#2a3648`、悬停 `#3b82f6`，与现有暗色面板配色一致。
- `.trellis/spec/frontend/component-guidelines.md`、`quality-guidelines.md`：同步任务板横向轨道、卡片自适应高度与全局滚动条契约。

## 为什么这么做

原任务板按场景纵向堆叠，每个场景内再横向排卡，多场景时整板变高、需要上下翻找；任务卡高度随内容固定 220px SQL 区，窗口拉高后下方留大片空白。改为单一横向轨道 + 卡片拉伸后，多场景和卡内 SQL 都在同一内容区内滚动。

## 验证

```text
npm run typecheck   # 通过
npm run lint        # 通过
npm test -- --run   # 55 文件 / 943 项全绿
npm run build       # 通过
```

无头浏览器 smoke（Vite dev + Chrome，1440×900）：6 个场景分组同一 y 坐标（363）、x 依次递增（304 → 1482 → …），`.task-board-track` scrollWidth 6662 / clientWidth 1124；任务卡高度 459 与内容区对齐，SQL 预览高度随卡片剩余空间自适应（333 / 289 等）。
