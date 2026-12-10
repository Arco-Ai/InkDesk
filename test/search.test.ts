import { describe, expect, it } from 'vitest';
import { bm25Scores, cosine, hashEmbed, hybridSearch, tokenize, type SearchDoc } from '../src/core/lore/search.js';

const docs: SearchDoc[] = [
  { id: 'a', title: '林昭', body: '三十上下，左眉有旧疤，青崖观的大弟子', keys: ['林昭', '大师兄'] },
  { id: 'b', title: '青崖观', body: '在雾里，山路有九十九级，观里的规矩很怪', keys: ['青崖观', '道观'] },
  { id: 'c', title: '沈青', body: '沈家的女儿，会用左手剑', keys: ['沈青'] },
  { id: 'd', title: '长夜', body: '旧案重开，雨夜，两个都在说谎的人', keys: [] },
];

describe('切词', () => {
  it('中文按二元组，不按单字', () => {
    expect(tokenize('青崖观')).toEqual(['青崖', '崖观']);
  });

  it('单字成词', () => {
    expect(tokenize('剑')).toEqual(['剑']);
  });

  it('英文数字按词，且不分大小写', () => {
    expect(tokenize('R&D v1.0 Hello')).toEqual(['r', 'd', 'v1', '0', 'hello']);
  });

  it('中英混排各切各的（先后顺序无所谓，检索不看它）', () => {
    expect([...tokenize('林昭 R&D')].sort()).toEqual(['d', 'r', '林昭'].sort());
  });

  it('空串不产词', () => {
    expect(tokenize('')).toEqual([]);
  });
});

describe('BM25', () => {
  it('字面重合的条目得分更高', () => {
    const s = bm25Scores(docs, '青崖观的规矩');
    expect(s.get('b')).toBeGreaterThan(0);
    expect(s.has('c')).toBe(false);
  });

  it('没命中就是没有，不给 0 分条目', () => {
    const s = bm25Scores(docs, '完全不相干的词');
    expect(s.size).toBe(0);
  });

  it('稀有词比处处都有的词更有分量', () => {
    const many: SearchDoc[] = [
      { id: 'x', title: 'x', body: '雨 雨 雨 雨 雨 雨 雨 雨', keys: [] },
      { id: 'y', title: 'y', body: '雨 雪', keys: [] },
      { id: 'z', title: 'z', body: '雪 雪 雪', keys: [] },
    ];
    const s = bm25Scores(many, '雪');
    expect(s.get('z')).toBeGreaterThan(0);
    expect(s.has('x')).toBe(false);
  });

  it('空查询与空库都不报错', () => {
    expect(bm25Scores(docs, '').size).toBe(0);
    expect(bm25Scores([], '青崖').size).toBe(0);
  });
});

describe('哈希向量', () => {
  it('同一个文本得到同一个向量', () => {
    expect(hashEmbed('青崖观在雾里')).toEqual(hashEmbed('青崖观在雾里'));
  });

  it('归一化：自己的余弦是 1', () => {
    const v = hashEmbed('青崖观在雾里');
    expect(cosine(v, v)).toBeCloseTo(1, 6);
  });

  it('有重合的字面才相似，毫不相干接近 0', () => {
    const a = hashEmbed('青崖观在雾里');
    expect(cosine(a, hashEmbed('青崖观'))).toBeGreaterThan(0.3);
    expect(Math.abs(cosine(a, hashEmbed('沈家的女儿')))).toBeLessThan(0.2);
  });

  it('空文本是零向量，余弦 0（不除零）', () => {
    expect(cosine(hashEmbed(''), hashEmbed('青崖'))).toBe(0);
  });
});

describe('混检', () => {
  it('关键词命中排第一', () => {
    const hits = hybridSearch(docs, '大师兄');
    expect(hits[0].id).toBe('a');
    expect(hits[0].reasons).toContain('key');
  });

  it('关键词漏了也能靠全文找回来', () => {
    // "规矩" 不在任何 keys 里，只在 b 的正文里
    const hits = hybridSearch(docs, '观里的规矩');
    expect(hits.map((h) => h.id)).toContain('b');
    expect(hits.find((h) => h.id === 'b')!.reasons).toContain('fts');
  });

  it('书名精确命中权重最高', () => {
    const hits = hybridSearch(docs, '沈青');
    expect(hits[0].id).toBe('c');
  });

  it('多路都认可的分更高', () => {
    const hits = hybridSearch(docs, '青崖观');
    const b = hits.find((h) => h.id === 'b')!;
    expect(b.reasons.length).toBeGreaterThanOrEqual(2);
  });

  it('limit 生效，结果按分数降序', () => {
    const hits = hybridSearch(docs, '青崖观 林昭 雨夜', { limit: 2 });
    expect(hits).toHaveLength(2);
    expect(hits[0].score).toBeGreaterThanOrEqual(hits[1].score);
  });

  it('空查询返回空，不把整库倒出来', () => {
    expect(hybridSearch(docs, '   ')).toEqual([]);
    expect(hybridSearch([], '青崖')).toEqual([]);
  });

  it('相似度门槛以下不算命中：免得把不相干的也捞出来', () => {
    const hits = hybridSearch(docs, '量子力学与相对论', { minVector: 0.9 });
    expect(hits).toEqual([]);
  });
});
