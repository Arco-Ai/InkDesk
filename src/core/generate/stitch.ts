import {
  OVERLAP_MIN_CHARS,
  PARAPHRASE_THRESHOLD,
  TAIL_CHARS,
} from '../../shared/constants.js';

const SENTENCE_END = /[。！？…!?]/;
const LEADING_PUNCT = /^[，。、；：！？…,.!?;:）)」』"']+/;

/** 取末尾 N 个字符（按码点切，避免 emoji 被劈开） */
export function lastChars(text: string, n = TAIL_CHARS): string {
  if (!text || n <= 0) return '';
  const chars = Array.from(text);
  return chars.length <= n ? text : chars.slice(-n).join('');
}

export function splitSentences(text: string): string[] {
  if (!text) return [];
  return text.split(/(?<=[。！？…!?])|(?<=\n)/).filter((s) => s.trim().length > 0);
}

/** 最长公共子序列长度，按码点算 */
export function lcsLength(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const prev = new Array<number>(b.length + 1).fill(0);
  const cur = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
    cur.fill(0);
  }
  return prev[b.length];
}

function bigramList(s: string): string[] {
  const chars = Array.from(s);
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}

/** 多重集合的 Dice 系数：2×交集 / 总数 */
function diceMultiset(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const pool = new Map<string, number>();
  for (const g of a) pool.set(g, (pool.get(g) ?? 0) + 1);
  let hit = 0;
  for (const g of b) {
    const n = pool.get(g) ?? 0;
    if (n > 0) {
      hit++;
      pool.set(g, n - 1);
    }
  }
  return (2 * hit) / (a.length + b.length);
}

/**
 * 两段文字的相似度：字符双字组的 Dice 系数。
 *
 * 为什么不用编辑距离或 LCS：改说法时词序会变——「他站在门口，雨水淌下来」
 * 和「雨水淌下来，他站在门口」说的是同一件事，但 LCS 只给 0.65。
 * 双字组多重集合不看顺序，正好对上"是不是同一句"这个问题。
 */
export function similarity(a: string, b: string): number {
  const x = a.replace(/\s/g, '');
  const y = b.replace(/\s/g, '');
  if (!x || !y) return 0;
  const gx = bigramList(x);
  const gy = bigramList(y);
  if (gx.length && gy.length) return diceMultiset(gx, gy);
  return x === y ? 1 : 0;
}

/**
 * 找接缝重合：acc 的某个后缀 == seg 的某个前缀。
 * 返回那段重合的字符串（没有就返回空）。
 */
export function detectOverlap(prev: string, next: string, minChars = OVERLAP_MIN_CHARS): string {
  const p = Array.from(prev);
  const n = Array.from(next);
  const max = Math.min(p.length, n.length);
  for (let len = max; len >= minChars; len--) {
    const tail = p.slice(-len).join('');
    const head = n.slice(0, len).join('');
    if (tail === head) return tail;
  }
  return '';
}

export interface StitchResult {
  text: string;
  /** 被砍掉的重合字数（>0 说明模型复述了接缝） */
  trimmedOverlap: number;
  /** 被丢掉的第一句（模型把上一句改了说法又写一遍） */
  droppedSentence: string | null;
  /** 悬空标点被合进了上一句 */
  mergedPunctuation: boolean;
}

/**
 * 把新一段接到已写出的正文后面。
 *
 * 挡的是分段生成最常见的三种失败：
 * ① 模型把尾段原样复述一遍再往下写 → 砍重合
 * ② 模型把上一句换个说法重写 → 丢第一句
 * ③ 新段以逗号、句号开头 → 与上一句合并（否则会出现「。」在半空）
 *
 * 这个函数不改写任何内容，只做删除和拼接。判断"写得好不好"不是它的事。
 */
export function stitch(acc: string, seg: string): StitchResult {
  if (!acc) return { text: seg, trimmedOverlap: 0, droppedSentence: null, mergedPunctuation: false };
  if (!seg) return { text: acc, trimmedOverlap: 0, droppedSentence: null, mergedPunctuation: false };

  let next = seg;
  let trimmedOverlap = 0;
  const overlap = detectOverlap(acc, next);
  if (overlap) {
    trimmedOverlap = Array.from(overlap).length;
    next = Array.from(next).slice(trimmedOverlap).join('');
  }

  let droppedSentence: string | null = null;
  const accSentences = splitSentences(acc);
  const nextSentences = splitSentences(next);
  if (accSentences.length && nextSentences.length) {
    const last = accSentences[accSentences.length - 1];
    const first = nextSentences[0];
    if (first.length >= 8 && similarity(last, first) >= PARAPHRASE_THRESHOLD) {
      droppedSentence = first;
      next = next.slice(first.length);
    }
  }

  let mergedPunctuation = false;
  if (LEADING_PUNCT.test(next)) {
    const trimmed = next.replace(LEADING_PUNCT, '');
    if (trimmed !== next) {
      mergedPunctuation = true;
      next = trimmed;
    }
  }

  // 中文段落之间不留换行：同一段正文是连续的一段
  return { text: acc + next, trimmedOverlap, droppedSentence, mergedPunctuation };
}

/** 自然收束判定：最后一句以句末标点或引号结尾，且够长 */
export function looksComplete(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  const sentences = splitSentences(t);
  // 从后往前找第一句有内容的：对白收尾会把「」拆成单独一段
  let last = '';
  for (let i = sentences.length - 1; i >= 0; i--) {
    const cand = sentences[i].trim();
    if (Array.from(cand).length >= 5) {
      last = cand;
      break;
    }
  }
  if (!last) return false;
  return SENTENCE_END.test(last) || /[」』"”]$/.test(last);
}

/** 接缝用的尾段：优先从句子开头起，避免把半句话喂回去 */
export function seamTail(text: string, n = TAIL_CHARS): string {
  const tail = lastChars(text, n);
  if (Array.from(text).length <= n) return text;
  const idx = tail.search(/[。！？\n]/);
  return idx >= 0 && idx < tail.length - 1 ? tail.slice(idx + 1) : tail;
}
