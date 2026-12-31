import { describe, expect, it } from 'vitest';
import type { DiffItem } from '../../src-core/types';
import {
  DEFAULT_SCENARIOS,
  buildScenarioTaskCards,
  defaultScenarios,
  duplicateScenario,
  itemsForRule,
  normalizeScenarios,
  parseStoredScenarios,
  parseStoredSelectedScenarioIds,
  requiredScopesForScenarios,
  resolveSelectedScenarioIds,
  ruleLabel,
  scenarioActionOf,
  scenarioObjectOf,
  scenarioSummary,
  serializeSelectedScenarioIds,
  serializeStoredScenarios,
  type Scenario,
  type ScenarioRule,
} from '../../src-core/scenario';

function item(over: Partial<DiffItem> & Pick<DiffItem, 'objectType' | 'sql'>): DiffItem {
  return {
    id: over.id ?? `${over.objectType}:x:s0`,
    objectName: over.objectName ?? 't',
    changeType: over.changeType ?? 'CHANGE',
    aspects: over.aspects ?? ['table'],
    risk: over.risk ?? 'low',
    ...over,
  };
}

function rule(object: ScenarioRule['object'], action: ScenarioRule['action']): ScenarioRule {
  return { id: `${object}-${action}`, object, action };
}

describe('scenarioObjectOf：逻辑对象归类', () => {
  it('按切面把表差异拆成表 / 字段 / 索引（主键归索引）', () => {
    expect(scenarioObjectOf(item({ objectType: 'table', aspects: ['table'], sql: 'CREATE TABLE `t` (id INT)' }))).toBe('table');
    expect(scenarioObjectOf(item({ objectType: 'table', aspects: ['column'], sql: 'ALTER TABLE `t` ADD COLUMN c INT' }))).toBe('column');
    expect(scenarioObjectOf(item({ objectType: 'table', aspects: ['index'], sql: 'ALTER TABLE `t` ADD INDEX i (c)' }))).toBe('index');
    expect(scenarioObjectOf(item({ objectType: 'table', aspects: ['primary'], sql: 'ALTER TABLE `t` ADD PRIMARY KEY (id)' }))).toBe('index');
  });

  it('视图 / 过程 / 函数 / 数据按 objectType', () => {
    expect(scenarioObjectOf(item({ objectType: 'view', aspects: ['routine'], sql: 'CREATE VIEW v AS SELECT 1' }))).toBe('view');
    expect(scenarioObjectOf(item({ objectType: 'procedure', aspects: ['routine'], sql: 'CREATE PROCEDURE p() BEGIN END' }))).toBe('procedure');
    expect(scenarioObjectOf(item({ objectType: 'function', aspects: ['routine'], sql: 'CREATE FUNCTION f() RETURNS INT RETURN 1' }))).toBe('function');
    expect(scenarioObjectOf(item({ objectType: 'data', aspects: ['data'], sql: "INSERT INTO `t` VALUES (1)", dml: 'INSERT' }))).toBe('data');
  });
});

describe('scenarioActionOf：按语句真实动作派生', () => {
  it('字段：ADD→新增、CHANGE/MODIFY→修改、DROP→删除', () => {
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['column'], sql: 'ALTER TABLE `t` ADD COLUMN c INT' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['column'], sql: 'ALTER TABLE `t` CHANGE COLUMN c c INT' }))).toBe('modify');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['column'], sql: 'ALTER TABLE `t` MODIFY COLUMN c INT' }))).toBe('modify');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['column'], sql: 'ALTER TABLE `t` DROP COLUMN c' }))).toBe('drop');
  });

  it('索引（含主键）：ADD→新增、DROP→删除', () => {
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['index'], sql: 'ALTER TABLE `t` ADD INDEX i (c)' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['index'], sql: 'ALTER TABLE `t` ADD UNIQUE INDEX i (c)' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['index'], sql: 'ALTER TABLE `t` DROP INDEX i' }))).toBe('drop');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['primary'], sql: 'ALTER TABLE `t` ADD PRIMARY KEY (id)' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['primary'], sql: 'ALTER TABLE `t` DROP PRIMARY KEY' }))).toBe('drop');
  });

  it('整表：CREATE→新增、DROP→删除、其他 ALTER→修改', () => {
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['table'], changeType: 'CREATE', sql: 'CREATE TABLE `t` (id INT)' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['table'], changeType: 'DROP', sql: 'DROP TABLE `t`' }))).toBe('drop');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['table'], changeType: 'CHANGE', sql: 'ALTER TABLE `t` ENGINE=InnoDB' }))).toBe('modify');
  });

  it('视图 / 过程 / 函数：CREATE→新增、DROP→删除、重建/OR REPLACE→修改', () => {
    expect(scenarioActionOf(item({ objectType: 'view', aspects: ['routine'], changeType: 'CREATE', sql: 'CREATE VIEW v AS SELECT 1' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'function', aspects: ['routine'], changeType: 'DROP', sql: 'DROP FUNCTION f' }))).toBe('drop');
    expect(scenarioActionOf(item({ objectType: 'procedure', aspects: ['routine'], changeType: 'CHANGE', sql: 'DELIMITER ;;\nCREATE PROCEDURE p() BEGIN END;;' }))).toBe('modify');
  });

  it('数据：INSERT/UPDATE/DELETE 三态映射', () => {
    expect(scenarioActionOf(item({ objectType: 'data', aspects: ['data'], changeType: 'CREATE', dml: 'INSERT', sql: 'INSERT INTO `t` VALUES (1)' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'data', aspects: ['data'], changeType: 'CHANGE', dml: 'UPDATE', sql: 'UPDATE `t` SET a=1' }))).toBe('modify');
    expect(scenarioActionOf(item({ objectType: 'data', aspects: ['data'], changeType: 'DROP', dml: 'DELETE', sql: 'DELETE FROM `t` WHERE id=1' }))).toBe('drop');
  });

  it('无法识别的语句回退 changeType，不丢项', () => {
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['column'], changeType: 'CREATE', sql: 'ALTER TABLE `t` ADD c INT' }))).toBe('add');
    expect(scenarioActionOf(item({ objectType: 'table', aspects: ['index'], changeType: 'DROP', sql: 'ALTER TABLE `t` DROP something' }))).toBe('drop');
  });

  it('7 类对象 × 3 种动作的完整映射矩阵（AC3）', () => {
    const matrix: Array<{
      object: ScenarioRule['object'];
      action: ScenarioRule['action'];
      over: Partial<DiffItem> & Pick<DiffItem, 'objectType' | 'sql'>;
    }> = [
      { object: 'table', action: 'add', over: { objectType: 'table', aspects: ['table'], changeType: 'CREATE', sql: 'CREATE TABLE `t` (id INT)' } },
      { object: 'table', action: 'modify', over: { objectType: 'table', aspects: ['table'], changeType: 'CHANGE', sql: 'ALTER TABLE `t` ENGINE=InnoDB' } },
      { object: 'table', action: 'drop', over: { objectType: 'table', aspects: ['table'], changeType: 'DROP', sql: 'DROP TABLE `t`' } },
      { object: 'column', action: 'add', over: { objectType: 'table', aspects: ['column'], changeType: 'CHANGE', sql: 'ALTER TABLE `t` ADD COLUMN c INT' } },
      { object: 'column', action: 'modify', over: { objectType: 'table', aspects: ['column'], changeType: 'CHANGE', sql: 'ALTER TABLE `t` CHANGE COLUMN c c BIGINT' } },
      { object: 'column', action: 'drop', over: { objectType: 'table', aspects: ['column'], changeType: 'DROP', sql: 'ALTER TABLE `t` DROP COLUMN c' } },
      { object: 'index', action: 'add', over: { objectType: 'table', aspects: ['index'], changeType: 'CHANGE', sql: 'ALTER TABLE `t` ADD UNIQUE INDEX i (c)' } },
      { object: 'index', action: 'modify', over: { objectType: 'table', aspects: ['index'], changeType: 'CHANGE', sql: 'ALTER TABLE `t` RENAME INDEX i TO j' } },
      { object: 'index', action: 'drop', over: { objectType: 'table', aspects: ['primary'], changeType: 'DROP', sql: 'ALTER TABLE `t` DROP PRIMARY KEY' } },
      { object: 'view', action: 'add', over: { objectType: 'view', aspects: ['routine'], changeType: 'CREATE', sql: 'CREATE VIEW v AS SELECT 1' } },
      { object: 'view', action: 'modify', over: { objectType: 'view', aspects: ['routine'], changeType: 'CHANGE', sql: 'CREATE OR REPLACE VIEW v AS SELECT 2' } },
      { object: 'view', action: 'drop', over: { objectType: 'view', aspects: ['routine'], changeType: 'DROP', sql: 'DROP VIEW v' } },
      { object: 'procedure', action: 'add', over: { objectType: 'procedure', aspects: ['routine'], changeType: 'CREATE', sql: 'CREATE PROCEDURE p() BEGIN SELECT 1; END' } },
      { object: 'procedure', action: 'modify', over: { objectType: 'procedure', aspects: ['routine'], changeType: 'CHANGE', sql: 'DELIMITER ;;\nCREATE PROCEDURE p() BEGIN SELECT 2; END;;' } },
      { object: 'procedure', action: 'drop', over: { objectType: 'procedure', aspects: ['routine'], changeType: 'DROP', sql: 'DROP PROCEDURE p' } },
      { object: 'function', action: 'add', over: { objectType: 'function', aspects: ['routine'], changeType: 'CREATE', sql: 'CREATE FUNCTION f() RETURNS INT RETURN 1' } },
      { object: 'function', action: 'modify', over: { objectType: 'function', aspects: ['routine'], changeType: 'CHANGE', sql: 'CREATE FUNCTION f() RETURNS BIGINT RETURN 2' } },
      { object: 'function', action: 'drop', over: { objectType: 'function', aspects: ['routine'], changeType: 'DROP', sql: 'DROP FUNCTION f' } },
      { object: 'data', action: 'add', over: { objectType: 'data', aspects: ['data'], changeType: 'CREATE', dml: 'INSERT', sql: 'INSERT INTO `t` VALUES (1)' } },
      { object: 'data', action: 'modify', over: { objectType: 'data', aspects: ['data'], changeType: 'CHANGE', dml: 'UPDATE', sql: 'UPDATE `t` SET a = 1 WHERE id = 1' } },
      { object: 'data', action: 'drop', over: { objectType: 'data', aspects: ['data'], changeType: 'DROP', dml: 'DELETE', sql: 'DELETE FROM `t` WHERE id = 1' } },
    ];
    for (const { object, action, over } of matrix) {
      const it0 = item(over);
      expect(scenarioObjectOf(it0), `${object}/${action} 对象`).toBe(object);
      expect(scenarioActionOf(it0), `${object}/${action} 动作`).toBe(action);
      expect(itemsForRule([it0], rule(object, action))).toEqual([it0]);
      // 除命中的规则外，其余 20 种规则都不应命中（唯一归类）。
      for (const o of ['table', 'column', 'index', 'view', 'procedure', 'function', 'data'] as const) {
        for (const a of ['add', 'modify', 'drop'] as const) {
          if (o === object && a === action) continue;
          expect(itemsForRule([it0], rule(o, a)), `${object}/${action} 泄漏到 ${o}/${a}`).toEqual([]);
        }
      }
    }
  });
});

describe('规则匹配与任务卡', () => {
  const items: DiffItem[] = [
    item({ id: 't:add', objectType: 'table', aspects: ['table'], changeType: 'CREATE', sql: 'CREATE TABLE `a` (id INT)' }),
    item({ id: 'c:add', objectType: 'table', aspects: ['column'], changeType: 'CHANGE', sql: 'ALTER TABLE `a` ADD COLUMN c INT' }),
    item({ id: 'c:drop', objectType: 'table', aspects: ['column'], changeType: 'DROP', sql: 'ALTER TABLE `a` DROP COLUMN c' }),
    item({ id: 'i:add', objectType: 'table', aspects: ['primary'], changeType: 'CHANGE', sql: 'ALTER TABLE `a` ADD PRIMARY KEY (id)' }),
    item({ id: 'v:mod', objectType: 'view', aspects: ['routine'], changeType: 'CHANGE', sql: 'CREATE OR REPLACE VIEW v AS SELECT 1' }),
    item({ id: 'd:ins', objectType: 'data', aspects: ['data'], changeType: 'CREATE', dml: 'INSERT', sql: 'INSERT INTO `a` VALUES (1)' }),
  ];

  it('itemsForRule 只命中对应对象×动作，不跨规则泄漏', () => {
    expect(itemsForRule(items, rule('table', 'add')).map((x) => x.id)).toEqual(['t:add']);
    expect(itemsForRule(items, rule('column', 'add')).map((x) => x.id)).toEqual(['c:add']);
    expect(itemsForRule(items, rule('column', 'drop')).map((x) => x.id)).toEqual(['c:drop']);
    expect(itemsForRule(items, rule('index', 'add')).map((x) => x.id)).toEqual(['i:add']);
    expect(itemsForRule(items, rule('view', 'modify')).map((x) => x.id)).toEqual(['v:mod']);
    expect(itemsForRule(items, rule('data', 'add')).map((x) => x.id)).toEqual(['d:ins']);
    expect(itemsForRule(items, rule('data', 'drop'))).toEqual([]);
  });

  it('buildScenarioTaskCards 按场景/规则顺序生成，保留空卡', () => {
    const scenarios: Scenario[] = [
      { id: 's1', name: '字段', enabled: true, rules: [rule('column', 'add'), rule('column', 'modify')] },
      { id: 's2', name: '数据', enabled: true, rules: [rule('data', 'add')] },
      { id: 's3', name: '未选', enabled: true, rules: [rule('view', 'drop')] },
    ];
    const groups = buildScenarioTaskCards(items, scenarios, ['s2', 's1']);
    expect(groups.map((g) => g.scenario.id)).toEqual(['s1', 's2']);
    expect(groups[0].cards.map((c) => c.key)).toEqual(['s1:column-add', 's1:column-modify']);
    expect(groups[0].cards[0].items.map((x) => x.id)).toEqual(['c:add']);
    expect(groups[0].cards[1].items).toEqual([]);
    expect(groups[1].cards[0].items.map((x) => x.id)).toEqual(['d:ins']);
  });

  it('标签：动作+对象', () => {
    expect(ruleLabel(rule('column', 'add'))).toBe('新增字段');
    expect(ruleLabel(rule('index', 'drop'))).toBe('删除索引');
    expect(ruleLabel(rule('data', 'modify'))).toBe('修改数据');
    expect(scenarioSummary({ id: 's', name: 'x', enabled: true, rules: [rule('table', 'add'), rule('table', 'drop')] })).toBe('新增表、删除表');
  });
});

describe('requiredScopesForScenarios：场景驱动范围', () => {
  const scenarios: Scenario[] = [
    { id: 'table', name: '表', enabled: true, rules: [rule('table', 'add')] },
    { id: 'field', name: '字段', enabled: true, rules: [rule('column', 'add'), rule('index', 'drop')] },
    { id: 'view', name: '视图', enabled: true, rules: [rule('view', 'modify')] },
    { id: 'fn', name: '函数', enabled: true, rules: [rule('function', 'add'), rule('procedure', 'drop')] },
    { id: 'data', name: '数据', enabled: true, rules: [rule('data', 'add')] },
    { id: 'empty', name: '空', enabled: true, rules: [] },
  ];

  it('多场景并集去重且按稳定顺序', () => {
    expect(requiredScopesForScenarios(scenarios, ['fn', 'field', 'view', 'table'])).toEqual({
      scopes: ['table', 'view', 'procedure', 'function'],
      includeData: false,
    });
  });

  it('字段/索引规则映射 table，数据规则置 includeData', () => {
    expect(requiredScopesForScenarios(scenarios, ['field'])).toEqual({ scopes: ['table'], includeData: false });
    expect(requiredScopesForScenarios(scenarios, ['data'])).toEqual({ scopes: [], includeData: true });
  });

  it('未选场景 / 空规则场景 → 空范围', () => {
    expect(requiredScopesForScenarios(scenarios, [])).toEqual({ scopes: [], includeData: false });
    expect(requiredScopesForScenarios(scenarios, ['empty'])).toEqual({ scopes: [], includeData: false });
  });
});

describe('持久化归一与解析', () => {
  it('默认场景非空且 id / 规则 id 唯一，覆盖 7 类对象', () => {
    const all = defaultScenarios();
    expect(all.length).toBe(DEFAULT_SCENARIOS.length);
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    const objects = new Set(all.flatMap((s) => s.rules.map((r) => r.object)));
    expect([...objects].sort()).toEqual(['column', 'data', 'function', 'index', 'procedure', 'table', 'view']);
    // 返回深拷贝，改副本不影响常量
    all[0].rules[0].action = 'drop';
    expect(DEFAULT_SCENARIOS[0].rules[0].action).toBe('add');
  });

  it('normalizeScenarios 丢弃非法/未知/重复项；空数组合法；垃圾非空回落 null', () => {
    expect(normalizeScenarios([])).toEqual([]);
    expect(normalizeScenarios('bad')).toBeNull();
    expect(normalizeScenarios([{ id: 'x', name: 'x', rules: [{ id: 'r', object: 'bogus', action: 'add' }] }])).toBeNull();

    const out = normalizeScenarios([
      {
        id: 's1',
        name: '  我的场景 ',
        rules: [
          { id: 'r1', object: 'column', action: 'add' },
          { id: 'r2', object: 'column', action: 'add' }, // 重复对象×动作
          { id: 'r3', object: 'index', action: 'drop' },
          { id: 'r4', object: 'index', action: 'bogus' },
        ],
      },
      { id: 's1', name: '重复 id', rules: [{ id: 'r5', object: 'view', action: 'add' }] },
      { id: 's2', name: '无规则', rules: [] },
    ]);
    expect(out).toEqual([
      {
        id: 's1',
        name: '我的场景',
        enabled: true,
        rules: [
          { id: 'r1', object: 'column', action: 'add' },
          { id: 'r3', object: 'index', action: 'drop' },
        ],
      },
    ]);
  });

  it('序列化/解析 round-trip；损坏 json 返回 null', () => {
    const scenarios = defaultScenarios();
    const json = serializeStoredScenarios(scenarios);
    expect(parseStoredScenarios(json)).toEqual(scenarios);
    expect(parseStoredScenarios('{bad')).toBeNull();
    expect(parseStoredScenarios(null)).toBeNull();

    const idsJson = serializeSelectedScenarioIds(['a', 'b']);
    expect(parseStoredSelectedScenarioIds(idsJson)).toEqual(['a', 'b']);
    expect(parseStoredSelectedScenarioIds('{bad')).toBeNull();
    expect(parseStoredSelectedScenarioIds(null)).toBeNull();
  });

  it('resolveSelectedScenarioIds：null 默认选中非纯数据场景；过滤不存在 id 与停用场景；空数组保留为空', () => {
    const scenarios = defaultScenarios();
    scenarios[0] = { ...scenarios[0], enabled: false };
    expect(resolveSelectedScenarioIds(null, scenarios)).toEqual(
      scenarios.filter((s) => s.enabled && s.id !== 'builtin-data').map((s) => s.id),
    );
    expect(resolveSelectedScenarioIds(['builtin-table', 'builtin-view', 'gone'], scenarios)).toEqual(['builtin-view']);
    expect(resolveSelectedScenarioIds([], scenarios)).toEqual([]);
  });

  it('duplicateScenario 生成新 id 与新规则 id', () => {
    const copied = duplicateScenario(defaultScenarios()[0]);
    expect(copied.id).not.toBe(DEFAULT_SCENARIOS[0].id);
    expect(copied.name).toContain('副本');
    expect(copied.rules.map((r) => r.id)).not.toEqual(DEFAULT_SCENARIOS[0].rules.map((r) => r.id));
    expect(copied.enabled).toBe(true);
  });

  it('停用场景不参与范围推导、任务卡与默认选中', () => {
    const scenarios: Scenario[] = [
      { id: 'on', name: '启用', enabled: true, rules: [rule('table', 'add')] },
      { id: 'off', name: '停用', enabled: false, rules: [rule('view', 'modify')] },
    ];
    expect(requiredScopesForScenarios(scenarios, ['on', 'off'])).toEqual({ scopes: ['table'], includeData: false });
    expect(buildScenarioTaskCards([], scenarios, ['on', 'off']).map((g) => g.scenario.id)).toEqual(['on']);
    expect(resolveSelectedScenarioIds(null, scenarios)).toEqual(['on']);
  });

  it('normalizeScenarios 保留 enabled=false，缺省按启用处理', () => {
    const raw = [
      { id: 'a', name: 'A', enabled: false, rules: [{ id: 'r1', object: 'table', action: 'add' }] },
      { id: 'b', name: 'B', rules: [{ id: 'r2', object: 'view', action: 'drop' }] },
    ];
    expect(normalizeScenarios(raw)).toEqual([
      { id: 'a', name: 'A', enabled: false, rules: [{ id: 'r1', object: 'table', action: 'add' }] },
      { id: 'b', name: 'B', enabled: true, rules: [{ id: 'r2', object: 'view', action: 'drop' }] },
    ]);
  });
});
