import { describe, expect, it } from 'vitest';
import {
  normalizePatch,
  overrideMap,
  readComposeSettings,
  resolveSettings,
  type SettingRow,
} from '../src/shared/settings.js';

const app = (key: string, value: unknown, inherit = false): SettingRow => ({
  scope: 'app',
  refId: '',
  key,
  value,
  inherit,
});
const proj = (key: string, value: unknown, inherit = false): SettingRow => ({
  scope: 'project',
  refId: 'p1',
  key,
  value,
  inherit,
});

describe('三级继承', () => {
  it('没有行时全用默认值', () => {
    const r = resolveSettings([]);
    expect(r.values['generate.targetWords']).toBe(5000);
    expect(r.source['generate.targetWords']).toBe('default');
  });

  it('作品级覆盖全局', () => {
    const r = resolveSettings([app('generate.targetWords', 3000), proj('generate.targetWords', 8000)]);
    expect(r.values['generate.targetWords']).toBe(8000);
    expect(r.source['generate.targetWords']).toBe('project');
  });

  it('作品级 inherit=1 时落回全局（而不是落回默认）', () => {
    const r = resolveSettings([app('generate.targetWords', 3000), proj('generate.targetWords', 8000, true)]);
    expect(r.values['generate.targetWords']).toBe(3000);
    expect(r.source['generate.targetWords']).toBe('app');
  });

  it('两级都 inherit 才落回默认', () => {
    const r = resolveSettings([app('generate.targetWords', 3000, true), proj('generate.targetWords', 8000, true)]);
    expect(r.values['generate.targetWords']).toBe(5000);
    expect(r.source['generate.targetWords']).toBe('default');
  });

  it('数字越界夹取，并留一条 issue', () => {
    const r = resolveSettings([proj('generate.targetWords', 99999)]);
    expect(r.values['generate.targetWords']).toBe(30000);
    expect(r.issues.join()).toContain('夹取');
  });

  it('枚举值非法 → 忽略这一级，用下一级', () => {
    const r = resolveSettings([app('generate.strength', 'balanced'), proj('generate.strength', '狂野')]);
    expect(r.values['generate.strength']).toBe('balanced');
    expect(r.source['generate.strength']).toBe('app');
    expect(r.issues.length).toBe(1);
  });

  it('未知 key 保留在 extra 里，不静默丢弃', () => {
    const r = resolveSettings([proj('future.thing', 42)]);
    expect(r.extra['future.thing']).toBe(42);
  });

  it('overrideMap 只统计显式改过的级', () => {
    const m = overrideMap([
      app('model.model', 'deepseek-chat'),
      proj('model.model', 'x', true),
      proj('page.fontSize', 18),
    ]);
    expect(m['model.model']).toEqual(['app']);
    expect(m['page.fontSize']).toEqual(['project']);
  });
});

describe('写入规整', () => {
  it('undefined 等于恢复继承，值本身不写', () => {
    const { entries } = normalizePatch({ 'page.fontSize': undefined });
    expect(entries).toEqual([{ key: 'page.fontSize', value: undefined, inherit: true }]);
  });

  it('非法值不保存，但给提示', () => {
    const { entries, issues } = normalizePatch({ 'generate.strength': 'wild' });
    expect(entries).toHaveLength(0);
    expect(issues[0]).toContain('只能是');
  });

  it('能存文本（前置词里带引号和换行也不该被吃掉）', () => {
    const text = '保持第三人称\n不要写"心里想"';
    const { entries } = normalizePatch({ 'writing.prefix': text });
    expect(entries[0].value).toBe(text);
  });
});

describe('给 compose 的强类型视图', () => {
  it('节拍越界会归到 1–3', () => {
    const r = resolveSettings([proj('generate.segments', 9)]);
    expect(readComposeSettings(r).segments).toBe(3);
  });

  it('空作品时给出可用的默认组合', () => {
    const s = readComposeSettings(resolveSettings([]));
    expect(s).toMatchObject({
      targetWords: 5000,
      strength: 'balanced',
      segments: 1,
      contextWindow: 65536,
    });
    expect(s.baseUrl.startsWith('https://')).toBe(true);
  });
});
