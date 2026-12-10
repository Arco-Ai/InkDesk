/**
 * 导出前的文字规整。
 *
 * 为什么必须有这一层：模型输出的标点是混的——半角逗号、三个点、英文括号。
 * 投稿平台按字符算钱、编辑按排版看稿，半角标点在中文正文里非常扎眼。
 * 如果导出时不规整，用户还得回 Word 里排半小时，"能交稿"就是假的。
 */

const CJK = /[\u4e00-\u9fa5\u3400-\u4dbf]/;
const CJK_PUNCT = /[，。！？；：、（）「」『』“”…—]/;

const ASCII_TO_FULL: Record<string, string> = {
  ',': '，',
  ';': '；',
  ':': '：',
  '?': '？',
  '!': '！',
  '(': '（',
  ')': '）',
};

/**
 * 半角标点转全角，只在"挨着中文"时转。
 *
 * 不加这个上下文判断会把 `1.5 倍`、`v1.0`、URL 里的冒号一起改掉——
 * 那是比不改更糟的结果。
 */
export function fullWidthPunct(text: string): string {
  const chars = Array.from(text);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const prev = chars[i - 1] ?? '';
    const next = chars[i + 1] ?? '';
    const nearCjk = CJK.test(prev) || CJK.test(next) || CJK_PUNCT.test(prev);

    if (c === '.' && /[0-9]/.test(prev) && /[0-9]/.test(next)) {
      out.push(c);
      continue;
    }
    if (c === '.' && nearCjk && !/[0-9]/.test(prev) && !/[0-9]/.test(next)) {
      out.push('。');
      continue;
    }
    const full = ASCII_TO_FULL[c];
    if (full && nearCjk) {
      out.push(full);
      continue;
    }
    out.push(c);
  }
  return out.join('');
}

/** `...` → `……`，`--` → `——`。中文里这两种写法是硬规矩 */
export function normalizeEllipsisDash(text: string): string {
  return text
    .replace(/\.{3,}|。{3,}|·{3,}/g, '……')
    .replace(/…{3,}/g, '……')
    .replace(/(?<!—)—{2,}(?!—)/g, '——')
    .replace(/-{2,}/g, '——');
}

/** 中文之间不留空格；中英、中数之间留一个空格 */
export function spaceBetweenCjkAndLatin(text: string): string {
  return text
    .replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5])/g, '$1$2')
    .replace(/([\u4e00-\u9fa5])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fa5])/g, '$1 $2');
}

export interface TidyOptions {
  /** txt 投稿常见要求：段首两个全角空格。默认不加，让人自己排 */
  indent?: boolean;
  /** 一行最多多少字（0 = 不限）。移动端阅读常见 40 */
  wrapAt?: number;
}

/** 段落级规整：去行尾空白、压空行、可选首行缩进 */
export function tidy(text: string, opts: TidyOptions = {}): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const paragraphs = lines
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .map((l) => {
      // 顺序不能反：先合省略号，再转全角。反了会把 "..." 变成 "。.." ——
      // 第一个点被当成句号吃掉，剩下的两个点留在那儿。
      let s = fullWidthPunct(normalizeEllipsisDash(l));
      s = spaceBetweenCjkAndLatin(s);
      s = s.replace(/\s{2,}/g, ' ');
      return opts.indent ? `　　${s}` : s;
    });
  return paragraphs.join('\n\n');
}

/** 字数统计口径：不算空白，算标点（投稿平台就是这么算的） */
export function countChars(text: string): number {
  let n = 0;
  for (const c of text) if (!/\s/.test(c)) n++;
  return n;
}
