// P1-1 PostgreSQL 视图 / 函数 / 过程 diff（A → B）。
// - 仅 A 有：创建（把 CREATE OR REPLACE 归一为 CREATE，让 classify 判为新增）；
// - 仅 B 有：DROP <KIND> "name";；
// - 双方都有：输出 A 的定义（CREATE OR REPLACE ...），classify 判为修改。
// 说明：P1 约定只按对象名匹配（重载函数同名多签名会落在同一键；DROP 语句不带参数签名），
// 真实 PostgreSQL 重载场景需人工确认 —— 记录在 verification.md。

import { quotePgIdent } from './sql';

export type PgRoutineKind = 'VIEW' | 'FUNCTION' | 'PROCEDURE';

function normalizeDef(ddl: string | null | undefined): string {
  return String(ddl ?? '')
    .trim()
    .replace(/;+\s*$/, '')
    .trim();
}

export function diffPgRoutine(
  name: string,
  aDdl: string | null | undefined,
  bDdl: string | null | undefined,
  kind: PgRoutineKind,
): string | null {
  const a = normalizeDef(aDdl);
  const b = normalizeDef(bDdl);
  if (a === b) return null;

  if (a && !b) {
    const create = a.replace(/^CREATE\s+OR\s+REPLACE\b/i, 'CREATE');
    return `${create};\n`;
  }
  if (!a && b) {
    return `DROP ${kind} ${quotePgIdent(name)};\n`;
  }
  // 双方都有：视图/函数/过程均可 CREATE OR REPLACE（签名不变时），签名变化由人工处理。
  const replace = /^CREATE\s+OR\s+REPLACE\b/i.test(a) ? a : a.replace(/^CREATE\b/i, 'CREATE OR REPLACE');
  return `${replace};\n`;
}
