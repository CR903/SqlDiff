// 元数据快照的纯类型（无任何 Node/驱动依赖）：
// 主进程 metadata.ts 与 core/renderer 共享同一结构定义，避免 core 反向引用 src-main。
// metadata.ts 仍重导出这些类型，既有 import 路径保持兼容。

import type { CoverageSkip } from './types';

/** M4 diff 的输入快照：name → CREATE/DDL 语句（拉取失败/无权限时为 null，M4 跳过）。 */
export interface DatabaseMetadata {
  tables: Record<string, string | null>;
  views: Record<string, string | null>;
  procedures: Record<string, string | null>;
  functions: Record<string, string | null>;
}

/**
 * fetchMetadata 的并列返回：结构快照 + 未取到 CREATE 的对象明细。
 * `meta` 形状不变（null 跳过不变量，database-guidelines.md），
 * `skipped` 只是把原本静默的跳过显式化，不改变 diff 结果。
 */
export interface MetadataSnapshot {
  meta: DatabaseMetadata;
  skipped: CoverageSkip[];
}
