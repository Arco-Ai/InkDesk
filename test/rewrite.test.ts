import { describe, expect, it } from 'vitest';
import {
  applyReplacement,
  buildRewritePrompt,
  cleanRewriteOutput,
  localRewrite,
  REWRITE_ACTIONS,
} from '../src/core/rewrite/actions.js';
import { buildReviewPrompt, localReview, parseReview, type ReviewBlock } from '../src/core/rewrite/review.js';

const blocks: ReviewBlock[] = [
  { id: 'b1', text: '他推开门，雨声涌了进来。师父背对着他，正在擦一柄剑。' },
  { id: 'b2', text: '他把伞靠在门边，问起那把剑。师父不答，只指了指后山。' },
];

describe('改写提示词', () => {
  it('四档各有一句要求，且都只针对选中的部分', () => {
    expect(REWRITE_ACTIONS.map((a) => a.key)).toEqual(['polish', 'expand', 'shrink', 'retone']);
    const p = buildRewritePrompt({ action: 'polish', text: '他推开门。', context: '他推开门，雨声涌了进来。' });
    expect(p.system).toContain('只输出改写后的文字本身');
    expect(p.user).toContain('【要改的就是下面这段】');
    expect(p.user).toContain('他推开门。');
    // 上下文也在，但标明只读
    expect(p.user).toContain('【上下文（只读，不要改写）】');
  });

  it('自定义要求只走 custom 档', () => {
    const p = buildRewritePrompt({ action: 'custom', text: '他推开门。', context: '', hint: '把这句话改得更冷' });
    expect(p.user).toContain('把这句话改得更冷');
    // 别的档也允许附带一句额外要求
    const q = buildRewritePrompt({ action: 'polish', text: 'x', context: '', hint: '别加比喻' });
    expect(q.user).toContain('别加比喻');
  });

  it('视角会进系统提示，改写不该换人称', () => {
    const p = buildRewritePrompt({ action: 'polish', text: 'x', context: '', pov: '第三人称有限' });
    expect(p.system).toContain('第三人称有限');
  });
});

describe('收拾模型输出', () => {
  it('剥掉代码块、前缀与整段引号', () => {
    expect(cleanRewriteOutput('```\n他推开门。\n```')).toBe('他推开门。');
    expect(cleanRewriteOutput('改写如下：他推开门。')).toBe('他推开门。');
    expect(cleanRewriteOutput('“他推开门。”')).toBe('他推开门。');
    expect(cleanRewriteOutput('「他推开门。」')).toBe('他推开门。');
  });

  it('只有一半引号就原样留着：那可能是台词', () => {
    expect(cleanRewriteOutput('他说：“我不去。')).toBe('他说：“我不去。');
  });

  it('引号里还有引号时不剥：剥了会把台词拆坏', () => {
    expect(cleanRewriteOutput('“他说‘我不去’。”')).toBe('“他说‘我不去’。”');
  });
});

describe('没有模型时的兜底', () => {
  it('只有缩写真的动刀，而且说明白是按句砍的', () => {
    const r = localRewrite('shrink', '他推开门。雨声涌进来。师父在擦剑。');
    expect(r.text).toBe('他推开门。雨声涌进来。');
    expect(r.note).toContain('没有接模型');
  });

  it('其余几档原样返回，不假装改过', () => {
    for (const a of ['polish', 'expand', 'retone', 'custom'] as const) {
      const r = localRewrite(a, '他推开门。');
      expect(r.text).toBe('他推开门。');
      expect(r.note).toContain('没有接模型');
    }
  });
});

describe('落库', () => {
  it('把选中的那一句换成新句，其余一个字不动', () => {
    const block = '他推开门，雨声涌了进来。师父背对着他，正在擦一柄剑。';
    const next = applyReplacement(block, '雨声涌了进来', '雨声一下子涌了进来');
    expect(next).toBe('他推开门，雨声一下子涌了进来。师父背对着他，正在擦一柄剑。');
  });

  it('原句找不到了就返回 null：宁可拒绝，也不能把整段换掉', () => {
    expect(applyReplacement('他推开门。', '师父不答', '师父答了')).toBeNull();
    expect(applyReplacement('他推开门。', '   ', 'x')).toBeNull();
  });

  it('同一句出现两次时只换第一处', () => {
    expect(applyReplacement('他不答。他不答。', '他不答', '他没答')).toBe('他没答。他不答。');
  });
});

describe('审稿', () => {
  it('提示词要求带原文引用，且只输出 JSON', () => {
    const p = buildReviewPrompt({ title: '第一章', blocks });
    expect(p.system).toContain('只输出 JSON 数组');
    expect(p.system).toContain('quote');
    expect(p.user).toContain('〔1〕他推开门');
  });

  it('解 JSON 数组，引用能定位到块', () => {
    const raw = JSON.stringify([
      { level: 1, kind: 'contradiction', quote: '师父背对着他，正在擦一柄剑', comment: '前文说师父在屋里', instruction: '统一师父的位置' },
    ]);
    const issues = parseReview(raw, blocks);
    expect(issues).toHaveLength(1);
    expect(issues[0].level).toBe(1);
    expect(issues[0].kind).toBe('contradiction');
    expect(issues[0].blockId).toBe('b1');
  });

  it('模型把 JSON 包在代码块里、前面还垫一句话，照样解', () => {
    const raw = '好的，以下是审稿意见：\n```json\n[{"level":2,"kind":"missing","quote":"问起那把剑","comment":"剑的来历没交代"}]\n```';
    const issues = parseReview(raw, blocks);
    expect(issues).toHaveLength(1);
    expect(issues[0].level).toBe(2);
    expect(issues[0].blockId).toBe('b2');
  });

  it('JSON 解不动时退回排版解析', () => {
    const raw = '1. [1] 师父背对着他 —— 前面说师父在后山\n2. [3] 雨声涌了进来 —— 和上一场重复';
    const issues = parseReview(raw, blocks);
    expect(issues).toHaveLength(2);
    expect(issues[0].level).toBe(1);
    expect(issues[0].quote).toBe('师父背对着他');
    expect(issues[1].level).toBe(3);
  });

  it('级别不是 1/2/3 就归到 3；没有引用也没有意见的条目丢掉', () => {
    const raw = JSON.stringify([
      { level: 9, kind: 'weird', quote: '他推开门', comment: '还行' },
      { level: 1, kind: 'missing', quote: '', comment: '' },
    ]);
    const issues = parseReview(raw, blocks);
    expect(issues).toHaveLength(1);
    expect(issues[0].level).toBe(3);
    expect(issues[0].kind).toBe('other');
  });

  it('引用在正文里找不到时 blockId 为空：界面上只能说"定位不到"', () => {
    const raw = JSON.stringify([{ level: 2, kind: 'missing', quote: '这句话正文里没有', comment: 'x' }]);
    expect(parseReview(raw, blocks)[0].blockId).toBeNull();
  });

  it('空输出不硬凑问题', () => {
    expect(parseReview('', blocks)).toEqual([]);
    expect(parseReview('[]', blocks)).toEqual([]);
  });
});

describe('本地审稿（没有模型）', () => {
  it('查重复句与超长段，都带原文引用与块 id', () => {
    const long = '他推开门。'.repeat(100);
    const list = localReview([
      { id: 'a', text: '雨声从檐角一下子涌了进来。' },
      { id: 'b', text: '雨声从檐角一下子涌了进来。' },
      { id: 'c', text: long },
    ]);
    expect(list.some((i) => i.kind === 'repetition' && i.blockId === 'b')).toBe(true);
    expect(list.some((i) => i.kind === 'padding' && i.blockId === 'c')).toBe(true);
  });

  it('同一块里重复出现不算：那是修辞，不是复制粘贴', () => {
    const list = localReview([{ id: 'a', text: '他不答。他不答。' }]);
    expect(list.filter((i) => i.kind === 'repetition')).toHaveLength(0);
  });

  it('短句不查重复：一句"嗯。"出现两次不是问题', () => {
    const list = localReview([
      { id: 'a', text: '嗯。' },
      { id: 'b', text: '嗯。' },
    ]);
    expect(list).toHaveLength(0);
  });
});
