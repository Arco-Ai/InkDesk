import { describe, expect, it } from 'vitest';
import { crc32, entryText, unzipStore, zipSync } from '../src/core/export/zip.js';
import { buildEpub, epubFileName, epubFiles, escapeXml } from '../src/core/export/epub.js';
import { DEFAULT_TEMPLATE, EPUB_TEMPLATES, templateById } from '../src/core/export/templates.js';
import type { ExportProject } from '../src/core/export/markdown.js';

const project: ExportProject = {
  title: '青崖 & 雪',
  synopsis: '一个守观人等了三十年',
  chapters: [
    {
      idx: 0,
      title: '雨夜',
      scenes: [
        {
          title: '推门',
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
    {
      idx: 1,
      title: '空章',
      scenes: [{ blocks: [{ role: 'user', kind: 'brief', text: '还没写' }] }],
    },
    {
      idx: 2,
      title: '雪停',
      scenes: [{ blocks: [{ role: 'ai', kind: 'prose', text: '雪停了。' }] }],
    },
  ],
};

const fixed = { modified: new Date('2026-12-10T08:00:00Z'), identifier: 'urn:uuid:test-book' };

describe('zip', () => {
  it('CRC-32 用的是 IEEE 那支（"123456789" → 0xCBF43926）', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('写出去的字节能被自己读回来，内容与顺序一致', () => {
    const buf = zipSync([
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: 'a/b.txt', data: '中文也要能过' },
      { name: 'bin', data: new Uint8Array([0, 1, 2, 255]) },
    ]);
    const entries = unzipStore(buf);
    expect(entries.map((e) => e.name)).toEqual(['mimetype', 'a/b.txt', 'bin']);
    expect(entryText(entries[0])).toBe('application/epub+zip');
    expect(entryText(entries[1])).toBe('中文也要能过');
    expect(Array.from(entries[2].data)).toEqual([0, 1, 2, 255]);
    expect(entries.every((e) => e.method === 0)).toBe(true);
  });

  it('第一个条目从偏移 0 开始，且没有扩展字段', () => {
    const buf = zipSync([{ name: 'mimetype', data: 'application/epub+zip' }]);
    const view = new DataView(buf.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(26, true)).toBe(8); // 名字长度
    expect(view.getUint16(28, true)).toBe(0); // 扩展字段长度
  });

  it('坏字节直接报错，不悄悄返回半截数据', () => {
    const buf = zipSync([{ name: 'a.txt', data: 'hello' }]);
    buf[35] = 0x41; // 本地头 30 字节 + 名字 5 字节之后就是数据
    expect(() => unzipStore(buf)).toThrow(/校验失败/);
  });

  it('根本不是 zip 的字节也报错', () => {
    expect(() => unzipStore(new TextEncoder().encode('这不是 zip，只是一段普通文字，长度足够扫完全部尾部'))).toThrow(
      /不是 zip/,
    );
  });
});

describe('epub 结构', () => {
  it('mimetype 排第一，内容就是那一行', () => {
    const files = epubFiles(project, fixed);
    expect(files[0]).toEqual({ name: 'mimetype', data: 'application/epub+zip' });
  });

  it('打包后 mimetype 仍是第一条、stored、无扩展字段', () => {
    const entries = unzipStore(buildEpub(project, fixed));
    expect(entries[0].name).toBe('mimetype');
    expect(entries[0].method).toBe(0);
    expect(entries[0].offset).toBe(0);
  });

  it('container.xml 指向 content.opf', () => {
    const files = epubFiles(project, fixed);
    const c = files.find((f) => f.name === 'META-INF/container.xml')!;
    expect(c.data).toContain('full-path="OEBPS/content.opf"');
  });

  it('有正文的章才进书，空章不占页也不进目录', () => {
    const files = epubFiles(project, fixed);
    const names = files.map((f) => f.name);
    expect(names).toContain('OEBPS/chapter-1.xhtml');
    expect(names).toContain('OEBPS/chapter-2.xhtml');
    expect(names).not.toContain('OEBPS/chapter-3.xhtml');

    const nav = files.find((f) => f.name === 'OEBPS/nav.xhtml')!.data;
    expect(nav).toContain('href="chapter-1.xhtml"');
    expect(nav).toContain('href="chapter-2.xhtml"');
    expect(nav).not.toContain('空章');
  });

  it('章序与阅读顺序一致，书脊里先书名页再各章', () => {
    const files = epubFiles(project, fixed);
    const opf = files.find((f) => f.name === 'OEBPS/content.opf')!.data;
    const spine = opf.slice(opf.indexOf('<spine>'), opf.indexOf('</spine>'));
    expect(spine).toContain('<itemref idref="title"/>');
    expect(spine.indexOf('idref="ch1"')).toBeLessThan(spine.indexOf('idref="ch2"'));

    const ch1 = files.find((f) => f.name === 'OEBPS/chapter-1.xhtml')!.data;
    const ch2 = files.find((f) => f.name === 'OEBPS/chapter-2.xhtml')!.data;
    expect(ch1).toContain('第一章 雨夜');
    expect(ch2).toContain('第三章 雪停');
  });

  it('概要、导演指令、被丢弃的候选都不进正文', () => {
    const files = epubFiles(project, fixed);
    const body = files
      .filter((f) => f.name.startsWith('OEBPS/chapter-'))
      .map((f) => f.data)
      .join('\n');
    expect(body).not.toContain('他推门进去');
    expect(body).not.toContain('这场要下雨');
    expect(body).not.toContain('写坏了');
    expect(body).toContain('观主没有回头');
  });

  it('书名页带简介与作者，作者为空就不留空标签', () => {
    const withAuthor = epubFiles(project, { ...fixed, author: '阿可' });
    const title = withAuthor.find((f) => f.name === 'OEBPS/title.xhtml')!.data;
    expect(title).toContain('一个守观人等了三十年');
    expect(title).toContain('阿可');

    const bare = epubFiles(project, fixed).find((f) => f.name === 'OEBPS/title.xhtml')!.data;
    expect(bare).not.toContain('book-author');
  });

  it('场景小标题默认不导出，打开了才有', () => {
    const off = epubFiles(project, fixed).find((f) => f.name === 'OEBPS/chapter-1.xhtml')!.data;
    expect(off).not.toContain('推门');
    const on = epubFiles(project, { ...fixed, sceneHeadings: true }).find(
      (f) => f.name === 'OEBPS/chapter-1.xhtml',
    )!.data;
    expect(on).toContain('scene-title');
    expect(on).toContain('推门');
  });

  it('书目里有书号、语言、UTC 修改时间', () => {
    const opf = epubFiles(project, fixed).find((f) => f.name === 'OEBPS/content.opf')!.data;
    expect(opf).toContain('<dc:identifier id="bookid">urn:uuid:test-book</dc:identifier>');
    expect(opf).toContain('<dc:language>zh-CN</dc:language>');
    expect(opf).toContain('<meta property="dcterms:modified">2026-12-10T08:00:00Z</meta>');
  });

  it('不给书号就自己生成一个', () => {
    const opf = epubFiles(project).find((f) => f.name === 'OEBPS/content.opf')!.data;
    expect(opf).toMatch(/<dc:identifier id="bookid">urn:uuid:[0-9a-f-]{8,}/);
  });

  it('一个字都没有的作品也是个合法 epub', () => {
    const empty: ExportProject = { title: '空的', chapters: [] };
    const files = epubFiles(empty, fixed);
    expect(files[0].name).toBe('mimetype');
    const opf = files.find((f) => f.name === 'OEBPS/content.opf')!.data;
    expect(opf).toContain('<itemref idref="title"/>');
    expect(unzipStore(buildEpub(empty, fixed))).toHaveLength(files.length);
  });
});

describe('转义', () => {
  it('五个字符都要转', () => {
    expect(escapeXml(`a&b<c>d"e'f`)).toBe('a&amp;b&lt;c&gt;d&quot;e&apos;f');
  });

  it('控制字符直接删掉——XML 1.0 不允许，留着整本书打不开', () => {
    expect(escapeXml('前\u0007后')).toBe('前后');
  });

  it('正文里的裸 & 不会漏进 xhtml', () => {
    const p: ExportProject = {
      title: 'A & B',
      chapters: [{ idx: 0, scenes: [{ blocks: [{ role: 'ai', kind: 'prose', text: '他写的是「R&D」<脚本>' }] }] }],
    };
    const files = epubFiles(p, fixed);
    const ch = files.find((f) => f.name === 'OEBPS/chapter-1.xhtml')!.data;
    expect(ch).toContain('R&amp;D');
    expect(ch).toContain('&lt;脚本&gt;');
    expect(ch).not.toMatch(/[^&]&[^a-z]/);
  });
});

describe('排版模板', () => {
  it('四套模板，id 不重复', () => {
    expect(EPUB_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    expect(new Set(EPUB_TEMPLATES.map((t) => t.id)).size).toBe(EPUB_TEMPLATES.length);
  });

  it('选哪套，style.css 就是哪套', () => {
    for (const t of EPUB_TEMPLATES) {
      const css = epubFiles(project, { ...fixed, template: t.id }).find((f) => f.name === 'OEBPS/style.css')!.data;
      expect(css.trim()).toBe(t.css.trim());
    }
  });

  it('认不出的模板退回默认，而不是导出失败', () => {
    const css = epubFiles(project, { ...fixed, template: '不存在的模板' }).find(
      (f) => f.name === 'OEBPS/style.css',
    )!.data;
    expect(css.trim()).toBe(templateById(DEFAULT_TEMPLATE).css.trim());
  });

  it('缩进交给 CSS，不往正文里塞全角空格', () => {
    const ch = epubFiles(project, fixed).find((f) => f.name === 'OEBPS/chapter-1.xhtml')!.data;
    expect(ch).not.toContain('　　');
  });
});

describe('文件名', () => {
  it('非法字符换成下划线', () => {
    expect(epubFileName({ title: 'a/b:c', chapters: [] })).toBe('a_b_c.epub');
    expect(epubFileName({ title: '', chapters: [] })).toBe('未命名.epub');
  });
});
