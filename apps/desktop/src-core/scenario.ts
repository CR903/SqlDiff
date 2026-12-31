// 场景规则核心（纯函数，浏览器 / Node 双端安全，不依赖任何 Node API）。
//
// 场景 = 名称 + 多条规则；规则 = 对象（表/字段/索引/视图/过程/函数/数据）+ 动作（新增/修改/删除）。
// 差异项按「语句真实动作」归入唯一的 (对象, 动作)：例如 ALTER TABLE ADD COLUMN 是「新增字段」，
// 而不是现有 changeType 的 CHANGE。无法识别的语句回退 changeType，不丢项。

import type { ChangeType, DiffItem, ObjectType } from './types';

export type ScenarioObject =
  | 'table'
  | 'column'
  | 'index'
  | 'view'
  | 'procedure'
  | 'function'
  | 'data';

export type ScenarioAction = 'add' | 'modify' | 'drop';

export interface ScenarioRule {
  id: string;
  object: ScenarioObject;
  action: ScenarioAction;
}

export interface Scenario {
  id: string;
  name: string;
  /** 是否启用：停用后不出现在对比场景选择区，也不参与对比范围推导。 */
  enabled: boolean;
  rules: ScenarioRule[];
}

export interface ScenarioTaskCard {
  /** `${scenarioId}:${ruleId}`，稳定用于按卡 Preflight 结果映射。 */
  key: string;
  scenarioId: string;
  scenarioName: string;
  rule: ScenarioRule;
  items: DiffItem[];
}

export interface ScenarioGroup {
  scenario: Scenario;
  cards: ScenarioTaskCard[];
}

export interface ScenarioScopes {
  scopes: ObjectType[];
  includeData: boolean;
}

export const SCENARIO_OBJECTS: ReadonlyArray<{ value: ScenarioObject; label: string }> = [
  { value: 'table', label: '表' },
  { value: 'column', label: '字段' },
  { value: 'index', label: '索引' },
  { value: 'view', label: '视图' },
  { value: 'procedure', label: '过程' },
  { value: 'function', label: '函数' },
  { value: 'data', label: '数据' },
];

export const SCENARIO_ACTIONS: ReadonlyArray<{ value: ScenarioAction; label: string }> = [
  { value: 'add', label: '新增' },
  { value: 'modify', label: '修改' },
  { value: 'drop', label: '删除' },
];

const OBJECT_VALUES = new Set<string>(SCENARIO_OBJECTS.map((o) => o.value));
const ACTION_VALUES = new Set<string>(SCENARIO_ACTIONS.map((a) => a.value));

const OBJECT_LABEL: Record<ScenarioObject, string> = {
  table: '表',
  column: '字段',
  index: '索引',
  view: '视图',
  procedure: '过程',
  function: '函数',
  data: '数据',
};

const ACTION_LABEL: Record<ScenarioAction, string> = {
  add: '新增',
  modify: '修改',
  drop: '删除',
};

export function scenarioObjectLabel(object: ScenarioObject): string {
  return OBJECT_LABEL[object];
}

export function scenarioActionLabel(action: ScenarioAction): string {
  return ACTION_LABEL[action];
}

/** 卡片标题：动作 + 对象，如「新增字段」「删除索引」。 */
export function ruleLabel(rule: Pick<ScenarioRule, 'object' | 'action'>): string {
  return `${ACTION_LABEL[rule.action]}${OBJECT_LABEL[rule.object]}`;
}

/** 场景规则摘要（供场景多选区展示）。 */
export function scenarioSummary(scenario: Scenario): string {
  return scenario.rules.map((r) => ruleLabel(r)).join('、');
}

export function isScenarioObject(v: unknown): v is ScenarioObject {
  return typeof v === 'string' && OBJECT_VALUES.has(v);
}

export function isScenarioAction(v: unknown): v is ScenarioAction {
  return typeof v === 'string' && ACTION_VALUES.has(v);
}

// ---------------------------------------------------------------------------
// 默认场景（内置预设，用户可编辑 / 删除 / 恢复默认）
// ---------------------------------------------------------------------------

export const DEFAULT_SCENARIOS: ReadonlyArray<Scenario> = [
  {
    id: 'builtin-table',
    name: '表变更',
    enabled: true,
    rules: [
      { id: 'builtin-table-add', object: 'table', action: 'add' },
      { id: 'builtin-table-modify', object: 'table', action: 'modify' },
      { id: 'builtin-table-drop', object: 'table', action: 'drop' },
    ],
  },
  {
    id: 'builtin-column',
    name: '字段变更',
    enabled: true,
    rules: [
      { id: 'builtin-column-add', object: 'column', action: 'add' },
      { id: 'builtin-column-modify', object: 'column', action: 'modify' },
      { id: 'builtin-column-drop', object: 'column', action: 'drop' },
    ],
  },
  {
    id: 'builtin-index',
    name: '索引变更',
    enabled: true,
    rules: [
      { id: 'builtin-index-add', object: 'index', action: 'add' },
      { id: 'builtin-index-drop', object: 'index', action: 'drop' },
    ],
  },
  {
    id: 'builtin-view',
    name: '视图变更',
    enabled: true,
    rules: [
      { id: 'builtin-view-add', object: 'view', action: 'add' },
      { id: 'builtin-view-modify', object: 'view', action: 'modify' },
      { id: 'builtin-view-drop', object: 'view', action: 'drop' },
    ],
  },
  {
    id: 'builtin-procedure',
    name: '过程变更',
    enabled: true,
    rules: [
      { id: 'builtin-procedure-add', object: 'procedure', action: 'add' },
      { id: 'builtin-procedure-modify', object: 'procedure', action: 'modify' },
      { id: 'builtin-procedure-drop', object: 'procedure', action: 'drop' },
    ],
  },
  {
    id: 'builtin-function',
    name: '函数变更',
    enabled: true,
    rules: [
      { id: 'builtin-function-add', object: 'function', action: 'add' },
      { id: 'builtin-function-modify', object: 'function', action: 'modify' },
      { id: 'builtin-function-drop', object: 'function', action: 'drop' },
    ],
  },
  {
    id: 'builtin-data',
    name: '数据变更',
    enabled: true,
    rules: [
      { id: 'builtin-data-add', object: 'data', action: 'add' },
      { id: 'builtin-data-modify', object: 'data', action: 'modify' },
      { id: 'builtin-data-drop', object: 'data', action: 'drop' },
    ],
  },
];

/** 返回一份深拷贝的默认场景（避免调用方修改常量）。 */
export function defaultScenarios(): Scenario[] {
  return DEFAULT_SCENARIOS.map((s) => ({
    ...s,
    rules: s.rules.map((r) => ({ ...r })),
  }));
}

// ---------------------------------------------------------------------------
// DiffItem -> (逻辑对象, 动作)
// ---------------------------------------------------------------------------

function actionOfChangeType(changeType: ChangeType): ScenarioAction {
  if (changeType === 'CREATE') return 'add';
  if (changeType === 'DROP') return 'drop';
  return 'modify';
}

/**
 * 逻辑对象归类：
 * - data/view/procedure/function 按 objectType；
 * - table 按切面：column→字段；index/primary→索引（主键归索引）；其余→表。
 */
export function scenarioObjectOf(item: DiffItem): ScenarioObject {
  if (item.objectType === 'data') return 'data';
  if (item.objectType === 'view') return 'view';
  if (item.objectType === 'procedure') return 'procedure';
  if (item.objectType === 'function') return 'function';
  const aspects = item.aspects ?? [];
  if (aspects.includes('column')) return 'column';
  if (aspects.includes('index') || aspects.includes('primary')) return 'index';
  return 'table';
}

const RE_DROP_COLUMN = /\bDROP\s+COLUMN\b/i;
const RE_ADD_COLUMN = /\bADD\s+COLUMN\b/i;
const RE_MODIFY_COLUMN = /\b(CHANGE|MODIFY)\s+COLUMN\b|\bALTER\s+COLUMN\b/i;
const RE_DROP_INDEX = /\bDROP\s+(PRIMARY\s+KEY|INDEX|KEY)\b/i;
const RE_ADD_INDEX =
  /\bADD\s+(PRIMARY\s+KEY|(UNIQUE\s+|FULLTEXT\s+|SPATIAL\s+)?(INDEX|KEY))\b|\bCREATE\s+(?:UNIQUE\s+)?INDEX\b|\bADD\s+CONSTRAINT\b[\s\S]*?\b(?:PRIMARY\s+KEY|UNIQUE)\b/i;
const RE_CREATE_TABLE = /\bCREATE\s+TABLE\b/i;
const RE_DROP_TABLE = /\bDROP\s+TABLE\b/i;
// PostgreSQL 约束（CHECK / FOREIGN KEY）无独立对象枚举：归表级新增/删除。
const RE_ADD_CONSTRAINT = /\bADD\s+CONSTRAINT\b/i;
const RE_DROP_CONSTRAINT = /\bDROP\s+CONSTRAINT\b/i;

/**
 * 语句真实动作：
 * - 数据：dml 三态（INSERT→新增 / UPDATE→修改 / DELETE→删除），缺 dml 回退 changeType；
 * - 字段：DROP COLUMN→删除 / ADD COLUMN→新增 / CHANGE|MODIFY COLUMN→修改；
 * - 索引（含主键）：DROP INDEX|KEY|PRIMARY KEY→删除 / ADD INDEX|KEY|PRIMARY KEY→新增；
 * - 整表 / 视图 / 过程 / 函数：changeType 映射（CREATE→新增 / DROP→删除 / CHANGE→修改）。
 * 未识别的语句按 changeType 回退，保证不丢项。
 */
export function scenarioActionOf(item: DiffItem): ScenarioAction {
  if (item.objectType === 'data') {
    if (item.dml === 'INSERT') return 'add';
    if (item.dml === 'UPDATE') return 'modify';
    if (item.dml === 'DELETE') return 'drop';
    return actionOfChangeType(item.changeType);
  }
  if (item.objectType !== 'table') return actionOfChangeType(item.changeType);

  const sql = item.sql ?? '';
  const object = scenarioObjectOf(item);
  if (object === 'column') {
    if (RE_DROP_COLUMN.test(sql)) return 'drop';
    if (RE_ADD_COLUMN.test(sql)) return 'add';
    if (RE_MODIFY_COLUMN.test(sql)) return 'modify';
    return actionOfChangeType(item.changeType);
  }
  if (object === 'index') {
    if (RE_DROP_INDEX.test(sql)) return 'drop';
    if (RE_ADD_INDEX.test(sql)) return 'add';
    return actionOfChangeType(item.changeType);
  }
  if (RE_CREATE_TABLE.test(sql)) return 'add';
  if (RE_DROP_TABLE.test(sql)) return 'drop';
  if (RE_ADD_CONSTRAINT.test(sql)) return 'add';
  if (RE_DROP_CONSTRAINT.test(sql)) return 'drop';
  return actionOfChangeType(item.changeType);
}

export function ruleMatches(item: DiffItem, rule: Pick<ScenarioRule, 'object' | 'action'>): boolean {
  return scenarioObjectOf(item) === rule.object && scenarioActionOf(item) === rule.action;
}

/** 规则命中的差异项（同一 item 只属于一个对象×动作，规则之间天然不重叠）。 */
export function itemsForRule(items: readonly DiffItem[], rule: ScenarioRule): DiffItem[] {
  return items.filter((item) => ruleMatches(item, rule));
}

/** 按所选场景 / 规则配置顺序派生任务卡（保留空卡，供展示无命中空态）。 */
export function buildScenarioTaskCards(
  items: readonly DiffItem[],
  scenarios: readonly Scenario[],
  selectedIds: readonly string[],
): ScenarioGroup[] {
  const selected = new Set(selectedIds);
  return scenarios
    .filter((s) => s.enabled && selected.has(s.id))
    .map((scenario) => ({
      scenario,
      cards: scenario.rules.map((rule) => ({
        key: `${scenario.id}:${rule.id}`,
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        rule,
        items: itemsForRule(items, rule),
      })),
    }));
}

/**
 * 由所选场景规则推导 compare 范围：
 * - table/column/index → table；view/procedure/function → 同名；data → includeData=true。
 * 返回去重后的稳定顺序（table → view → procedure → function）。
 */
export function requiredScopesForScenarios(
  scenarios: readonly Scenario[],
  selectedIds: readonly string[],
): ScenarioScopes {
  const selected = new Set(selectedIds);
  const scopes = new Set<ObjectType>();
  let includeData = false;
  for (const scenario of scenarios) {
    if (!scenario.enabled || !selected.has(scenario.id)) continue;
    for (const rule of scenario.rules) {
      if (rule.object === 'data') {
        includeData = true;
      } else if (rule.object === 'table' || rule.object === 'column' || rule.object === 'index') {
        scopes.add('table');
      } else {
        scopes.add(rule.object);
      }
    }
  }
  const ordered: ObjectType[] = ['table', 'view', 'procedure', 'function'];
  return { scopes: ordered.filter((s) => scopes.has(s)), includeData };
}

// ---------------------------------------------------------------------------
// 持久化解析 / 归一（renderer localStorage 用；纯函数可单测）
// ---------------------------------------------------------------------------

export function createScenarioId(): string {
  return `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createRuleId(): string {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 归一持久化输入：
 * - 非数组 / 无任何有效场景（但输入非空）→ null（调用方回落默认）；
 * - 空数组 → []（用户主动删光场景的合法态）；
 * - 丢弃非法项 / 未知枚举 / 无规则场景 / 重复 id / 同场景重复对象×动作。
 */
export function normalizeScenarios(raw: unknown): Scenario[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Scenario[] = [];
  const seenScenarioIds = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id : null;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!id || !name || seenScenarioIds.has(id)) continue;
    const enabled = rec.enabled !== false;
    const rulesRaw = Array.isArray(rec.rules) ? rec.rules : [];
    const rules: ScenarioRule[] = [];
    const seenRuleIds = new Set<string>();
    const seenPairs = new Set<string>();
    for (const r of rulesRaw) {
      if (!r || typeof r !== 'object') continue;
      const rr = r as Record<string, unknown>;
      if (!isScenarioObject(rr.object) || !isScenarioAction(rr.action)) continue;
      const pair = `${rr.object}:${rr.action}`;
      if (seenPairs.has(pair)) continue;
      let ruleId = typeof rr.id === 'string' && rr.id.trim() ? rr.id : createRuleId();
      if (seenRuleIds.has(ruleId)) ruleId = createRuleId();
      seenRuleIds.add(ruleId);
      seenPairs.add(pair);
      rules.push({ id: ruleId, object: rr.object, action: rr.action });
    }
    if (rules.length === 0) continue;
    seenScenarioIds.add(id);
    out.push({ id, name, enabled, rules });
  }
  if (raw.length > 0 && out.length === 0) return null;
  return out;
}

export function serializeStoredScenarios(scenarios: readonly Scenario[]): string {
  return JSON.stringify({ version: 1, scenarios });
}

export function parseStoredScenarios(json: string | null): Scenario[] | null {
  if (json == null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed && typeof parsed === 'object' && 'scenarios' in parsed) {
      return normalizeScenarios((parsed as { scenarios?: unknown }).scenarios);
    }
    return normalizeScenarios(parsed);
  } catch {
    return null;
  }
}

export function serializeSelectedScenarioIds(ids: readonly string[]): string {
  return JSON.stringify({ version: 1, ids });
}

export function parseStoredSelectedScenarioIds(json: string | null): string[] | null {
  if (json == null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    const raw =
      parsed && typeof parsed === 'object' && 'ids' in parsed
        ? (parsed as { ids?: unknown }).ids
        : parsed;
    if (!Array.isArray(raw)) return null;
    return [...new Set(raw.filter((x): x is string => typeof x === 'string'))];
  } catch {
    return null;
  }
}

/**
 * 存储的 id 过滤到当前存在的场景。
 * 从未存过（null）时默认选中非纯数据场景：保持旧默认「不跑数据对比」的轻量行为，
 * 数据场景需用户显式勾选（会自动展示表映射/阈值配置）。
 */
export function resolveSelectedScenarioIds(
  ids: readonly string[] | null,
  scenarios: readonly Scenario[],
): string[] {
  if (ids === null) {
    return scenarios
      .filter((s) => s.enabled && s.rules.some((r) => r.object !== 'data'))
      .map((s) => s.id);
  }
  const valid = new Set(scenarios.filter((s) => s.enabled).map((s) => s.id));
  return [...new Set(ids)].filter((id) => valid.has(id));
}

/** 复制场景：生成新场景 id 与新规则 id，名称追加「副本」。 */
export function duplicateScenario(scenario: Scenario): Scenario {
  return {
    id: createScenarioId(),
    name: `${scenario.name} 副本`,
    enabled: scenario.enabled,
    rules: scenario.rules.map((r) => ({ id: createRuleId(), object: r.object, action: r.action })),
  };
}
