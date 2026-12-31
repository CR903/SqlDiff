# 实施计划：主题与配色系统

前置：无。任务开始前先确认工作树干净（上一任务已提交/归档）。

## 执行清单

1. **核心纯逻辑**：新增 `apps/desktop/src-core/appearance.ts` + `apps/desktop/tests/core/appearance.test.ts`；跑 `npm test -- appearance`。
2. **token 定义**：在 `styles.css` 顶部按父设计 §2.1 写 `:root`（深色=原值）与 `:root[data-theme="light"]`（浅色）；加 `--shadow-*`/`--gradient-*`/`--verdict-*`/`--tok-*`/`--scrollbar-*`；`html { color-scheme }` 改为随 `data-theme`。
3. **全量 token 替换**：逐段替换 `styles.css` 颜色字面量（布局不动）。先全局检索 `#|rgb(` 列出残留清单，对照父设计例外列表确认已全部处理（注释/品牌渐变/动态色/色板色块）。
4. **首帧防闪**：`apps/desktop/index.html` head 内联脚本读 `sqldiff.appearance.v1`，设置 `data-theme`、`--accent-base`、`--accent-contrast`、`color-scheme`；与 `resolveTheme`/`pickAccentContrast` 规则一致（内联实现需与 core 保持同算法，注释指明）。
5. **渲染层模块**：新增 `src-renderer/appearance.ts`（`APPEARANCE_KEY`、`loadAppearance`/`persistAppearance`/`applyAppearanceToDom`）；在 `store.ts` 接入 `appearance`、`systemPrefersDark`、`setThemeMode`/`setAccent`/`setAppearance`；`App.tsx` 注册 prefers-color-scheme 监听与启动应用（mount 时应用一次 + 清理监听）。
6. **临时切换入口**（S2 会替换为正式顶部栏菜单/设置页）：本任务先在 `App` 顶部栏放一个最小可用的主题三选按钮/select（带 `aria-label="主题"`）验证全流程；S2 会把入口移到顶部栏与设置抽屉并删除临时控件（在 implement 记录中写清楚，避免被当作最终 UI）。
7. **测试与验证**：
   - `npm run typecheck && npm run lint && npm test && npm run build`。
   - 深色基线：在改动前后（或通过还原 token 值）确认关键页面元素计算样式值等同。
   - 无头 smoke + 截图：`screenshots/dark-*.png`、`screenshots/light-*.png`（主界面、任务卡、分组管理、节点弹窗、Preflight 历史）；系统主题模拟（CDP `Emulation.setEmulatedMedia`）；强调色切换；刷新保持；损坏存储回退。
   - 写 `verification.md`：门禁结果、残留颜色清单（例外与理由）、smoke 断言、截图索引、未覆盖项。
8. **spec 更新**：`frontend/state-management.md`（`sqldiff.appearance.v1` + appearance 状态/动作）、`frontend/component-guidelines.md`（CSS 变量主题约定/例外）、`frontend/quality-guidelines.md`（深色零回归/浅色截图要求）。
9. **收尾**：写 `docs/daily/YYYY-MM-DD_theme-color-system.md` + `docs/index.md` 行；`task.py archive`。

## 验证命令

```bash
cd apps/desktop
npm run typecheck && npm run lint && npm test && npm run build
```

## 门槛与回滚

- 深色回归或浅色遗漏 > 0 项不归档。
- 若 token 替换出现难以定位的视觉问题，按 `styles.css` 段落分块小步提交，保持每步可 diff 对照原值。
