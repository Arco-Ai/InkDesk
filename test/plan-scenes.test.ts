import { describe, expect, it } from 'vitest';
import {
  buildScenePlanPrompt,
  fallbackScenePlan,
  parseScenePlan,
  planFromRaw,
} from '../src/core/plan/scenes.js';

describe('拆场 · 解析模型输出', () => {
  it('认 `1. 名 | 事`', () => {
    const items = parseScenePlan('1. 山门 | 他上山求剑，师父不答\n2. 后山 | 夜里他去枯井，听见回声');
    expect(items).toEqual([
      { title: '山门', brief: '他上山求剑，师父不答' },
      { title: '后山', brief: '夜里他去枯井，听见回声' },
    ]);
  });

  it('认 `1、名：事` 与 `- 名｜事`', () => {
    expect(parseScenePlan('1、山门：他上山求剑')).toEqual([{ title: '山门', brief: '他上山求剑' }]);
    expect(parseScenePlan('- 后山｜井里有回声')).toEqual([{ title: '后山', brief: '井里有回声' }]);
  });

  it('认 `## 场名` 下一行给正文', () => {
    expect(parseScenePlan('## 山门\n他上山求剑，师父不答')).toEqual([
      { title: '山门', brief: '他上山求剑，师父不答' },
    ]);
  });

  it('没有分隔符时整行当概要，不吞内容', () => {
    expect(parseScenePlan('他上山求剑')).toEqual([{ title: '他上山求剑', brief: '他上山求剑' }]);
  });

  it('去掉「第 3 场：」这类前缀与 markdown 星号', () => {
    expect(parseScenePlan('1. **第 2 场：后山** | 井里有回声')[0].title).toBe('后山');
  });

  it('代码块围栏被忽略；空行不产生条目', () => {
    const items = parseScenePlan('```\n1. 甲 | a\n\n2. 乙 | b\n```');
    expect(items.map((x) => x.title)).toEqual(['甲', '乙']);
  });
});

describe('拆场 · 本地兜底', () => {
  it('按段落切，短句按句号切', () => {
    expect(fallbackScenePlan('他上山。师父不答。', 2).map((x) => x.brief)).toEqual(['他上山。', '师父不答。']);
  });

  it('句子多于场数时均匀分组，不出现"前面很挤后面很空"', () => {
    const brief = '一。二。三。四。五。六。';
    const items = fallbackScenePlan(brief, 3);
    expect(items).toHaveLength(3);
    expect(items.map((x) => x.brief)).toEqual(['一。二。', '三。四。', '五。六。']);
  });

  it('没给场数时自己定，且落在 2-6 之间', () => {
    const items = fallbackScenePlan('一。二。三。四。五。六。七。八。');
    expect(items.length).toBeGreaterThanOrEqual(2);
    expect(items.length).toBeLessThanOrEqual(6);
  });
});

describe('拆场 · 两条路汇合', () => {
  it('模型拆成功就用模型的', () => {
    const p = planFromRaw('1. 甲 | a\n2. 乙 | b', '原概要');
    expect(p.by).toBe('model');
    expect(p.items).toHaveLength(2);
    expect(p.note).toBeUndefined();
  });

  it('模型失败时退回本地，并把失败原因说出来', () => {
    const p = planFromRaw('', '他上山。师父不答。', { count: 2, modelFailed: 'timeout' });
    expect(p.by).toBe('fallback');
    expect(p.items).toHaveLength(2);
    expect(p.note).toContain('timeout');
  });

  it('模型只给一场时重切成多场', () => {
    const p = planFromRaw('1. 全章 | 所有事都在这一场', '一。二。三。四。', { count: 2 });
    expect(p.by).toBe('fallback');
    expect(p.items).toHaveLength(2);
    expect(p.note).toContain('只给出了一场');
  });
});

describe('拆场 · 提示词', () => {
  it('把场数与每场字数写进去，且要求可核对的行格式', () => {
    const p = buildScenePlanPrompt('他上山求剑', { count: 4, wordsPerScene: 800 });
    expect(p.user).toContain('拆成 4 场');
    expect(p.user).toContain('每场约 800 字');
    expect(p.user).toContain('他上山求剑');
    expect(p.system).toContain('|');
    expect(p.system).toContain('一场 = 一个连续的时空单位');
  });

  it('没给场数时说"自定 3-6 场"', () => {
    expect(buildScenePlanPrompt('x').user).toContain('3-6 场');
  });
});
