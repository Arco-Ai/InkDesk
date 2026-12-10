/**
 * 排版模板。
 *
 * 导出不是「把字存出去」，是「交得出去」。同样一段文字，
 * 段首缩不缩进、段间留不留空行、字号行距多少，读起来完全是两本书。
 * 用户不该为了投稿去学 CSS，所以给四套最常见的现成排版。
 *
 * 约束（EPUB 阅读器对 CSS 的支持很窄，写多了没用还可能出事）：
 *   - 只用元素选择器与类选择器，不用 flex/grid/变量/媒体查询
 *   - 颜色只给正文与标题一个值，夜间模式由阅读器自己反色
 *   - 缩进用 text-indent 而不是全角空格——后者在换字体时会错位
 */

export interface EpubTemplate {
  id: string;
  name: string;
  /** 给用户看的一句话说明：这套是给谁用的 */
  desc: string;
  css: string;
}

const BASE = `
body { margin: 0 5%; }
h1 { font-weight: normal; text-align: center; }
.book-title { text-align: center; margin-top: 25%; }
.book-author { text-align: center; text-indent: 0; margin-top: 1em; }
.book-synopsis { text-indent: 0; margin-top: 2em; }
.scene-title { font-weight: bold; }
.toc-list { list-style: none; padding-left: 0; }
.toc-list li { margin: 0.6em 0; }
`.trim();

export const EPUB_TEMPLATES: EpubTemplate[] = [
  {
    id: 'classic',
    name: '传统',
    desc: '宋体、段首两格、段间不空行。纸质书的默认样子，投稿最稳。',
    css: `${BASE}
body { font-family: "Songti SC", "SimSun", "Noto Serif CJK SC", serif; line-height: 1.9; }
h1 { font-size: 1.4em; margin: 2.2em 0 1.4em; }
p { text-indent: 2em; margin: 0; text-align: justify; }
.scene-title { font-size: 1.05em; text-indent: 0; margin: 1.4em 0 0.4em; }`,
  },
  {
    id: 'modern',
    name: '现代',
    desc: '不缩进、段间留白。手机阅读与网页连载的常见排法。',
    css: `${BASE}
body { font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; line-height: 1.75; }
h1 { font-size: 1.35em; margin: 2em 0 1.2em; }
p { text-indent: 0; margin: 0 0 0.9em; text-align: justify; }
.scene-title { font-size: 1.05em; margin: 1.4em 0 0.5em; }`,
  },
  {
    id: 'compact',
    name: '紧凑',
    desc: '小字号、窄行距、省纸。适合先打出来通读一遍找错字。',
    css: `${BASE}
body { font-family: "Songti SC", "SimSun", serif; font-size: 0.92em; line-height: 1.55; margin: 0 6%; }
h1 { font-size: 1.2em; margin: 1.4em 0 0.9em; }
p { text-indent: 2em; margin: 0; text-align: justify; }
.scene-title { font-size: 1em; text-indent: 0; margin: 1em 0 0.3em; }`,
  },
  {
    id: 'manuscript',
    name: '稿纸',
    desc: '大字号、宽行距、每段都空一行。给编辑批注用，眼睛不累。',
    css: `${BASE}
body { font-family: "Kaiti SC", "KaiTi", "Songti SC", serif; font-size: 1.1em; line-height: 2.1; margin: 0 8%; }
h1 { font-size: 1.5em; margin: 2.4em 0 1.6em; }
p { text-indent: 2em; margin: 0 0 0.6em; text-align: justify; }
.scene-title { font-size: 1.1em; text-indent: 0; margin: 1.6em 0 0.5em; }`,
  },
];

export const DEFAULT_TEMPLATE = 'classic';

/** 认不出的模板 id 一律退回默认，不能因为一个拼错的名字导出失败 */
export function templateById(id?: string | null): EpubTemplate {
  const hit = EPUB_TEMPLATES.find((t) => t.id === id);
  return hit ?? EPUB_TEMPLATES.find((t) => t.id === DEFAULT_TEMPLATE)!;
}
