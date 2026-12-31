# best-practices（common）

与语言 / 框架无关的通用工程实践。

| 文件 | 内容 |
|---|---|
| [daily-to-knowledge.md](./daily-to-knowledge.md) | 日志 → 知识沉淀判据：P2 三问 + PR Checklist + 拦截条件 |
| [e2e-env-config.md](./e2e-env-config.md) | E2E 环境配置三条坑：dotenv 加载优先级、动态目标机不给默认地址、lint ignore 与 .gitignore 同步 |
| [assertion-and-doc-fidelity.md](./assertion-and-doc-fidelity.md) | 断言与文档事实的保真：PRD 事实断言先读实现、安全断言的等价类别乱放宽、守卫测试打判别矩阵、按产物类型分层而非按标签猜 |
| [refactor-guardrails.md](./refactor-guardrails.md) | 重构改动的两条护栏：脚本化大段删除按符号边界切片 + typecheck 反推遗漏；改默认选中集与旧行为等价、高成本路径留给显式勾选 |
