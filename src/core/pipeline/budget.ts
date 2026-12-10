import { MAX_DEGRADE_LEVEL } from './segments.js';

/**
 * 某一级降级对应的参数。compose 会从 0 级往上试，直到装得下或到 5 级。
 *
 * 为什么用"参数"而不是"直接砍字符串"：砍字符串只能砍尾，而
 * 「设定检索结果减到前 40%」「摘要压到 60%」是语义操作，必须回到
 * 构建阶段重算，否则会砍出半句话。
 */
export interface DegradeParams {
  level: number;
  keepReference: boolean;
  /** null = 全文，数字 = 只取最后 N 字（保留最近的部分） */
  previousChars: number | null;
  loreAutoRatio: number;
  digestRatio: number;
  warnMods: boolean;
}

export function degradeParams(level: number): DegradeParams {
  const lv = Math.max(0, Math.min(MAX_DEGRADE_LEVEL, Math.floor(level)));
  return {
    level: lv,
    keepReference: lv < 1,
    previousChars: lv >= 2 ? 1200 : null,
    loreAutoRatio: lv >= 3 ? 0.4 : 1,
    digestRatio: lv >= 4 ? 0.6 : 1,
    warnMods: lv >= 5,
  };
}

/**
 * 按比例截短，尽量落在句末。
 * 砍尾而不是砍头——前情里最有价值的是"刚发生的事"。
 */
export function shrinkText(text: string, ratio: number): string {
  if (ratio >= 1 || !text) return text;
  const target = Math.floor(text.length * ratio);
  if (target <= 0) return '';
  const head = text.slice(0, target);
  const cut = Math.max(
    head.lastIndexOf('。'),
    head.lastIndexOf('！'),
    head.lastIndexOf('？'),
    head.lastIndexOf('\n'),
  );
  return cut > target * 0.5 ? head.slice(0, cut + 1) : head;
}

/** 只保留最后 N 个字符，尽量从句子开头起（避免半句开头） */
export function tailChars(text: string, n: number): string {
  if (!text || n <= 0) return '';
  if (text.length <= n) return text;
  const tail = text.slice(-n);
  const start = tail.search(/[。！？\n]/);
  return start >= 0 && start < tail.length - 1 ? tail.slice(start + 1) : tail;
}

/** 取前 N% 的条目，至少留 1 条 */
export function takeRatio<T>(items: T[], ratio: number): T[] {
  if (ratio >= 1 || items.length === 0) return items;
  const n = Math.max(1, Math.round(items.length * ratio));
  return items.slice(0, n);
}
