/**
 * 导入文档的纯文本提取：txt 与 docx。
 *
 * 为什么在服务端做：docx 是 deflate 压缩的 zip，渲染层没有 zlib；
 * 而引擎这层本身跑在 Node 里，node:zlib 是内置模块，不引进任何第三方依赖。
 *
 * docx 只取 word/document.xml 里的可见文字（<w:t>），段落 <w:p> 换成换行。
 * 表格、脚注、批注这些不作为正文——它们不是"大纲或前文"。
 * 解析失败就抛错，让界面明说，不 silently 给一段空文本。
 */
import { inflateRawSync } from 'node:zlib';

const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_SIG = 0x06054b50;
const dec = new TextDecoder();

/** 从 zip 字节里取出一个条目（按名字精确匹配），返回解压后的字节 */
function zipEntry(buf: Buffer, wanted: string): Buffer | null {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // EOCD 在尾部，注释最长 65535 字节，往回扫签名
  let eocd = -1;
  const from = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= from; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 docx：找不到 zip 目录');

  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== CENTRAL_SIG) throw new Error('docx 的 zip 目录损坏');
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const offset = view.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name !== wanted) continue;

    if (view.getUint32(offset, true) !== LOCAL_SIG) throw new Error(`docx 条目损坏：${name}`);
    const lNameLen = view.getUint16(offset + 26, true);
    const lExtraLen = view.getUint16(offset + 28, true);
    const start = offset + 30 + lNameLen + lExtraLen;
    const packed = buf.subarray(start, start + compSize);
    if (method === 0) return Buffer.from(packed);
    if (method === 8) return inflateRawSync(packed);
    throw new Error(`docx 用了不支持的压缩方式（${method}）`);
  }
  return null;
}

/** XML 实体还原。只认标准五个 + 数字实体，够用且不会误伤正文里的 & */
function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&'); // amp 最后，避免把 &lt; 解出来的内容二次处理
}

/**
 * 把 document.xml 拆成可读文本。
 * 按 <w:p> 切段，段内所有 <w:t> 连起来；tab / br 换成空格与换行。
 */
export function docxXmlToText(xml: string): string {
  const paragraphs: string[] = [];
  // docx 里段落可能写成 <w:p> 或 <w:p ...>，闭合 </w:p>
  const pRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
  const tRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(xml))) {
    const inner = m[1];
    let line = '';
    let t: RegExpExecArray | null;
    tRe.lastIndex = 0;
    while ((t = tRe.exec(inner))) line += unescapeXml(t[1]);
    // 段落里的软换行 / 制表
    line = line.replace(/<w:br\s*\/?>/g, '\n').replace(/<w:tab\s*\/?>/g, '\t');
    paragraphs.push(line);
  }
  // 没有 <w:p>（极简或 hand-made 文档）：退化成全抓 <w:t>
  if (!paragraphs.length) {
    let line = '';
    let t: RegExpExecArray | null;
    while ((t = tRe.exec(xml))) line += unescapeXml(t[1]);
    if (line) paragraphs.push(line);
  }
  return paragraphs
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 从 docx 字节里提取正文。找不到 document.xml 就报错，不返回空串 */
export function parseDocx(buf: Buffer): string {
  const xmlBuf = zipEntry(buf, 'word/document.xml');
  if (!xmlBuf) throw new Error('这不是 Word docx：里面没有 word/document.xml');
  const text = docxXmlToText(xmlBuf.toString('utf8'));
  if (!text) throw new Error('docx 里没有可提取的文字（可能整篇是图片）');
  return text;
}

/**
 * txt 解码：先按 UTF-8（严格），失败再退回 GBK。
 * 英文 / 数字两种解码一样；中文旧文件常有 GBK，这一步能救回来。
 */
export function parseTxt(buf: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      text = new TextDecoder('gbk').decode(buf);
    } catch {
      text = buf.toString('utf8'); // 兜底：宁可有替代字符，也别整份丢掉
    }
  }
  // 去 BOM、统一换行
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
}

/**
 * 按文件名的扩展名分派。base64 交给调用方解码，这里只认字节与名字。
 */
export function parseImported(name: string, buf: Buffer): { text: string; kind: 'docx' | 'txt' } {
  const lower = name.toLowerCase();
  if (lower.endsWith('.docx')) return { text: parseDocx(buf), kind: 'docx' };
  if (lower.endsWith('.txt')) return { text: parseTxt(buf), kind: 'txt' };
  // 老 .doc 是二进制 OLE，明确挡回去，别让用户以为导入成功了却是一片乱码
  if (lower.endsWith('.doc')) {
    throw new Error('老版 .doc 不支持，请在 Word 里另存为 .docx 后再导入');
  }
  throw new Error('只支持 .docx 和 .txt');
}
