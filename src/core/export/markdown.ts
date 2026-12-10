import { countChars, tidy } from './text.js';

export interface ExportBlock {
  role: 'user' | 'ai' | 'note';
  kind: 'prose' | 'brief' | 'directive';
  text: string;
  retracted?: boolean;
}

export interface ExportScene {
  title?: string;
  blocks: ExportBlock[];
}

export interface ExportChapter {
  idx: number;
  title?: string;
  scenes: ExportScene[];
}

export interface ExportProject {
  title: string;
  synopsis?: string;
  pov?: string;
  updatedAt?: number;
  chapters: ExportChapter[];
}

/**
 * 一个场景的成稿段落。
 *
 * 只取 `kind=prose`：概要和导演指令是"工作说明"，不是正文。
 * 它们必须在导出时消失——否则用户每章都要自己删一遍，
 * 这个产品就每天都在制造垃圾。被丢弃的候选（retracted）同理。
 */
export function sceneParagraphs(scene: ExportScene): string[] {
  return scene.blocks
    .filter((b) => b.kind === 'prose' && !b.retracted && b.text.trim())
    .map((b) => b.text.trim());
}

export function chapterText(chapter: ExportChapter): string {
  return chapter.scenes.flatMap(sceneParagraphs).join('\n\n');
}

/** 章标题：`第一章 长夜`。导出成 txt、md、epub 都用这一个，不各写各的 */
export function chapterHeading(c: ExportChapter): string {
  const n = c.idx + 1;
  return c.title?.trim() ? `第${cn(n)}章 ${c.title.trim()}` : `第${cn(n)}章`;
}

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 阿拉伯数字 → 中文序数，只做到两位，够用且不容易写错 */
export function cn(n: number): string {
  if (n <= 0) return String(n);
  if (n < 10) return CN_DIGITS[n];
  if (n < 20) return `十${n % 10 === 0 ? '' : CN_DIGITS[n % 10]}`;
  if (n < 100) {
    const t = Math.floor(n / 10);
    const r = n % 10;
    return `${CN_DIGITS[t]}十${r === 0 ? '' : CN_DIGITS[r]}`;
  }
  return String(n);
}

export interface MarkdownOptions {
  /** 带 frontmatter 才能被 Obsidian / Hugo 之类的工具认出来 */
  frontmatter?: boolean;
  /** 场景小标题：默认不导出（场景是写作单位，不是阅读单位） */
  sceneHeadings?: boolean;
  indent?: boolean;
}

/** 导出 Markdown：作品级一个文件，可直接 git、可丢进任何编辑器 */
export function toMarkdown(p: ExportProject, opts: MarkdownOptions = {}): string {
  const parts: string[] = [];
  if (opts.frontmatter !== false) {
    const fm: string[] = ['---', `title: ${p.title}`];
    if (p.synopsis) fm.push(`synopsis: ${p.synopsis.replace(/\n/g, ' ')}`);
    if (p.pov) fm.push(`pov: ${p.pov}`);
    if (p.updatedAt) fm.push(`updated: ${new Date(p.updatedAt).toISOString()}`);
    fm.push('---', '');
    parts.push(fm.join('\n'));
  }
  parts.push(`# ${p.title}\n`);

  for (const c of p.chapters) {
    const body = chapterText(c);
    if (!body) continue;
    parts.push(`## ${chapterHeading(c)}\n`);
    if (opts.sceneHeadings) {
      for (const s of c.scenes) {
        const t = sceneParagraphs(s);
        if (!t.length) continue;
        if (s.title?.trim()) parts.push(`### ${s.title.trim()}\n`);
        parts.push(`${tidy(t.join('\n\n'), { indent: opts.indent })}\n`);
      }
    } else {
      parts.push(`${tidy(body, { indent: opts.indent })}\n`);
    }
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

export interface TextOptions {
  /** 投稿平台常见要求：段首两格 / 不要空行 */
  indent?: boolean;
  chapterHeading?: boolean;
}

/** 导出纯文本：投稿平台只收 txt，这一步不做，用户就得自己复制粘贴 */
export function toPlainText(p: ExportProject, opts: TextOptions = {}): string {
  const parts: string[] = [p.title, ''];
  for (const c of p.chapters) {
    const body = chapterText(c);
    if (!body) continue;
    if (opts.chapterHeading !== false) parts.push(chapterHeading(c), '');
    parts.push(tidy(body, { indent: opts.indent }), '');
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

export interface ExportStats {
  chapters: number;
  scenes: number;
  blocks: number;
  chars: number;
  /** 纯叙述（没有对白）的最长连续字数，用来判断"是不是一整段没说话" */
  longestNarration: number;
}

export function stats(p: ExportProject): ExportStats {
  let chapters = 0;
  let scenes = 0;
  let blocks = 0;
  let chars = 0;
  let longestNarration = 0;

  for (const c of p.chapters) {
    const text = chapterText(c);
    if (!text) continue;
    chapters += 1;
    scenes += c.scenes.filter((s) => sceneParagraphs(s).length > 0).length;
    blocks += c.scenes.reduce((n, s) => n + sceneParagraphs(s).length, 0);
    chars += countChars(text);
    for (const para of text.split(/\n+/)) {
      if (!/[「『“"]/.test(para)) longestNarration = Math.max(longestNarration, countChars(para));
    }
  }

  return { chapters, scenes, blocks, chars, longestNarration };
}
