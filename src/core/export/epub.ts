/**
 * EPUB 3 导出。
 *
 * 为什么必须是 epub 而不是 pdf：写作软件导出的东西要能接着走——
 * 发给编辑、发到阅读器、传到书店后台，epub 是唯一到处都收的格式。
 * pdf 好看但改不动，word 排版一换机器就乱。
 *
 * 结构（OCF 规范，顺序有讲究）：
 *   mimetype                 必须第一、必须不压缩、内容就是那一行
 *   META-INF/container.xml   指向 content.opf
 *   OEBPS/content.opf        书目信息 + 清单 + 阅读顺序
 *   OEBPS/nav.xhtml          目录（EPUB 3 的 toc）
 *   OEBPS/style.css          排版模板
 *   OEBPS/title.xhtml        书名页
 *   OEBPS/chapter-N.xhtml    正文，一章一个文件
 *
 * 两条硬规矩：
 *   ① 概要与导演指令不进正文——它们是工作说明，导出时必须消失（见 sceneParagraphs）
 *   ② 所有文本一律转义。正文里一个裸的 & 就能让整个 epub 打不开，
 *      而且阅读器只会报一句「文件损坏」，用户完全不知道错在哪。
 */

import { chapterHeading, sceneParagraphs, type ExportProject, type ExportScene } from './markdown.js';
import { tidy } from './text.js';
import { templateById } from './templates.js';
import { zipSync } from './zip.js';

export interface EpubOptions {
  author?: string;
  language?: string;
  /** 排版模板 id，认不出就退回默认 */
  template?: string;
  /** 场景小标题：默认不导出（场景是写作单位，不是阅读单位） */
  sceneHeadings?: boolean;
  /** 书号。默认随机生成一个 urn:uuid */
  identifier?: string;
  /** 书目里的修改时间。不传用当前时间 */
  modified?: Date;
  publisher?: string;
}

export interface EpubFile {
  name: string;
  data: string;
}

const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>';

/** XML 文本转义：五个字符必须转，控制字符必须删（XML 1.0 不允许） */
export function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 一场的成稿段落，规整后按空行拆开——一段一个 <p> */
function paragraphsOf(scene: ExportScene): string[] {
  const out: string[] = [];
  for (const raw of sceneParagraphs(scene)) {
    for (const para of tidy(raw).split('\n\n')) {
      const t = para.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

function newIdentifier(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `urn:uuid:${c.randomUUID()}`;
  // 兜底：够随机就行，书号只要求「这一本唯一」
  const hex = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** EPUB 3 要求 dcterms:modified 是 UTC 的 `YYYY-MM-DDThh:mm:ssZ`，毫秒不能带 */
function isoSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function xhtml(title: string, body: string): string {
  return `${XML_DECL}
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
${body}
</body>
</html>
`;
}

function titlePage(p: ExportProject, author?: string): string {
  const parts = [`<h1 class="book-title">${escapeXml(p.title)}</h1>`];
  if (author?.trim()) parts.push(`<p class="book-author">${escapeXml(author.trim())}</p>`);
  if (p.synopsis?.trim()) {
    for (const para of tidy(p.synopsis).split('\n\n')) {
      if (para.trim()) parts.push(`<p class="book-synopsis">${escapeXml(para.trim())}</p>`);
    }
  }
  return xhtml(p.title, parts.join('\n'));
}

function chapterPage(heading: string, scenes: ExportScene[], sceneHeadings: boolean): string {
  const parts = [`<section epub:type="chapter">`, `<h1>${escapeXml(heading)}</h1>`];
  for (const s of scenes) {
    const paras = paragraphsOf(s);
    if (!paras.length) continue;
    if (sceneHeadings && s.title?.trim()) {
      parts.push(`<p class="scene-title">${escapeXml(s.title.trim())}</p>`);
    }
    for (const t of paras) parts.push(`<p>${escapeXml(t)}</p>`);
  }
  parts.push('</section>');
  return xhtml(heading, parts.join('\n'));
}

function navPage(items: { href: string; label: string }[]): string {
  const lis = items.map((i) => `<li><a href="${escapeXml(i.href)}">${escapeXml(i.label)}</a></li>`).join('\n');
  return `${XML_DECL}
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>目录</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>目录</h1>
<ol class="toc-list">
${lis}
</ol>
</nav>
</body>
</html>
`;
}

function opf(p: ExportProject, o: EpubOptions, chapters: { id: string; href: string }[]): string {
  const lang = o.language?.trim() || 'zh-CN';
  const meta = [
    `<dc:identifier id="bookid">${escapeXml(o.identifier?.trim() || newIdentifier())}</dc:identifier>`,
    `<dc:title>${escapeXml(p.title)}</dc:title>`,
    `<dc:language>${escapeXml(lang)}</dc:language>`,
    `<meta property="dcterms:modified">${isoSeconds(o.modified ?? new Date())}</meta>`,
  ];
  if (o.author?.trim()) meta.push(`<dc:creator>${escapeXml(o.author.trim())}</dc:creator>`);
  if (o.publisher?.trim()) meta.push(`<dc:publisher>${escapeXml(o.publisher.trim())}</dc:publisher>`);
  if (p.synopsis?.trim()) meta.push(`<dc:description>${escapeXml(p.synopsis.trim())}</dc:description>`);

  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    '<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>',
    ...chapters.map((c) => `<item id="${c.id}" href="${escapeXml(c.href)}" media-type="application/xhtml+xml"/>`),
  ];
  const spine = ['<itemref idref="title"/>', ...chapters.map((c) => `<itemref idref="${c.id}"/>`)];

  return `${XML_DECL}
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
${meta.join('\n')}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine>
${spine.join('\n')}
</spine>
</package>
`;
}

/**
 * 一个作品该有哪些文件。单独拆出来是为了能直接断言内容——
 * 打成 zip 之后再拆开看，测试就变成了在验证自己的解包器。
 * 第一个条目必须是 mimetype，别改这个顺序。
 */
export function epubFiles(p: ExportProject, opts: EpubOptions = {}): EpubFile[] {
  const tpl = templateById(opts.template);
  const files: EpubFile[] = [{ name: 'mimetype', data: 'application/epub+zip' }];

  files.push({
    name: 'META-INF/container.xml',
    data: `${XML_DECL}
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`,
  });

  const chapters: { id: string; href: string; label: string }[] = [];
  const pages: EpubFile[] = [];
  let n = 0;
  for (const c of p.chapters) {
    // 没正文的章不进书：空章在阅读器里是一页白纸，比少一章更糟
    if (!c.scenes.some((s) => paragraphsOf(s).length > 0)) continue;
    n += 1;
    const href = `chapter-${n}.xhtml`;
    const label = chapterHeading(c);
    chapters.push({ id: `ch${n}`, href, label });
    pages.push({ name: `OEBPS/${href}`, data: chapterPage(label, c.scenes, opts.sceneHeadings === true) });
  }

  files.push({ name: 'OEBPS/content.opf', data: opf(p, opts, chapters) });
  files.push({ name: 'OEBPS/nav.xhtml', data: navPage(chapters.map((c) => ({ href: c.href, label: c.label }))) });
  files.push({ name: 'OEBPS/style.css', data: `${tpl.css}\n` });
  files.push({ name: 'OEBPS/title.xhtml', data: titlePage(p, opts.author) });
  files.push(...pages);

  return files;
}

/** 打成 epub 字节。`mimetype` 由 epubFiles 保证在第一位，这里原样写入 */
export function buildEpub(p: ExportProject, opts: EpubOptions = {}): Uint8Array {
  return zipSync(epubFiles(p, opts), { modified: opts.modified });
}

/** 下载文件名：跟 txt / md 用同一套清洗规则 */
export function epubFileName(p: ExportProject): string {
  return `${(p.title || '未命名').replace(/[\\/:*?"<>|]/g, '_')}.epub`;
}
