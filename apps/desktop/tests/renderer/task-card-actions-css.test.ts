import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(path.resolve(process.cwd(), 'src-renderer/styles.css'), 'utf8');

describe('任务卡操作区按钮单行布局', () => {
  it('禁止换行且按钮使用紧凑内边距/不换行文本，确保 5 个按钮同处一行', () => {
    expect(css).toMatch(/\.task-card-actions\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(css).toMatch(/\.task-card-actions \.btn\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.task-card-actions \.btn\s*\{[^}]*padding:\s*5px 8px/);
    expect(css).toMatch(/\.task-card-actions \.btn\s*\{[^}]*font-size:\s*11px/);
  });
});
