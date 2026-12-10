import { describe, expect, it } from 'vitest';
import {
  chapterText,
  cn,
  sceneParagraphs,
  stats,
  toMarkdown,
  toPlainText,
  type ExportProject,
} from '../src/core/export/markdown.js';
import { fullWidthPunct, normalizeEllipsisDash, tidy } from '../src/core/export/text.js';

const project: ExportProject = {
  title: '青崖',
  synopsis: '一个守观人等了三十年',
  chapters: [
    {
      idx: 0,
      title: '雨夜',
      scenes: [
        {
          blocks: [
            { role: 'user', kind: 'brief', text: '他推门进去，问剑，师父不答' },
            { role: 'ai', kind: 'prose', text: '他推开门,雨水顺着檐角淌下来...' },
            { role: 'ai', kind: 'prose', text: '观主没有回头,只抬下巴指向后山.' },
          ],
        },
        {
          blocks: [
            { role: 'ai', kind: 'prose', text: '这一版写坏了', retracted: true },
            { role: 'ai', kind: 'prose', text: '他张了张嘴,到底没敢再问.' },
            { role: 'note', kind: 'directive', text: '这场要下雨' },
          ],
        },
      ],
    },
  ],
};

describe('成稿抽取', () => {
  it('概要、导演指令、被丢弃的候选都不进成稿', () => {
    const text = chapterText(project.chapters[0]);
    expect(text).not.toContain('他推门进去，问剑');
    expect(text).not.toContain('这场要下雨');
    expect(text).not.toContain('写坏了');
    expect(text).toContain('观主没有回头');
  });

  it('场景内多段按序拼，段间留空行', () => {
    const paras = sceneParagraphs(project.chapters[0].scenes[0]);
    expect(paras).toHaveLength(2);
  });
});

describe('Markdown 导出', () => {
  it('带 frontmatter，标题里有一级书名与二级章名', () => {
    const md = toMarkdown(project);
    expect(md.startsWith('---\n')).toBe(true);
    expect(md).toContain('title: 青崖');
    expect(md).toContain('# 青崖');
    expect(md).toContain('## 第一章 雨夜');
  });

  it('正文标点被规整过（半角逗号 / 三个点）', () => {
    const md = toMarkdown(project);
    expect(md).toContain('雨水顺着檐角淌下来……');
    expect(md).toContain('他推开门，');
    expect(md).not.toContain('...');
  });

  it('关掉 frontmatter 就真的没有', () => {
    expect(toMarkdown(project, { frontmatter: false }).startsWith('# 青崖')).toBe(true);
  });

  it('没有正文的章不出现在导出里（不留空标题）', () => {
    const p: ExportProject = {
      title: 'x',
      chapters: [{ idx: 0 }, { idx: 1, title: '空的', scenes: [{ blocks: [] }] }].map((c) => ({
        idx: c.idx,
        title: c.title,
        scenes: c.scenes ?? [],
      })),
    };
    const md = toMarkdown(p);
    expect(md).not.toContain('## 第一章');
    expect(md).not.toContain('第二章');
  });
});

describe('纯文本导出', () => {
  it('txt 里没有概要，也没有 Markdown 记号', () => {
    const txt = toPlainText(project);
    expect(txt).not.toContain('#');
    expect(txt).not.toContain('---');
    expect(txt).not.toContain('他推门进去，问剑');
    expect(txt).toContain('第一章 雨夜');
  });

  it('可以要段首缩进', () => {
    expect(toPlainText(project, { indent: true })).toContain('　　他推开门');
  });
});

describe('统计', () => {
  it('只数成稿字数，概要不计入', () => {
    const s = stats(project);
    expect(s.chapters).toBe(1);
    expect(s.scenes).toBe(2);
    expect(s.chars).toBeGreaterThan(20);
    expect(s.chars).toBeLessThan(80);
  });

  it('中文序数', () => {
    expect(cn(1)).toBe('一');
    expect(cn(10)).toBe('十');
    expect(cn(11)).toBe('十一');
    expect(cn(23)).toBe('二十三');
    expect(cn(100)).toBe('100');
  });
});

describe('标点规整', () => {
  it('半角转全角但不动小数与英文', () => {
    expect(fullWidthPunct('他说,好')).toBe('他说，好');
    expect(fullWidthPunct('涨了1.5倍')).toBe('涨了1.5倍');
    expect(fullWidthPunct('v1.0 版本')).toBe('v1.0 版本');
  });

  it('三个点变省略号', () => {
    expect(normalizeEllipsisDash('他愣了一下...')).toBe('他愣了一下……');
    expect(normalizeEllipsisDash('她说--然后走了')).toBe('她说——然后走了');
  });

  it('中英之间补空格，中文之间不留空格', () => {
    expect(tidy('他说Hello你好')).toBe('他说 Hello 你好');
  });

  it('连续空行压成一个空行', () => {
    expect(tidy('第一段\n\n\n\n第二段')).toBe('第一段\n\n第二段');
  });
});
