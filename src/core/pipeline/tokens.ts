import { CHARS_PER_TOKEN } from '../../shared/constants.js';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;
const LATIN = /[A-Za-z0-9]/;

/**
 * token 估算器。
 *
 * 精确值必须来自 provider 的 usage —— 这个函数只用在三处：
 * ① 发送前的预算判断（还没调，拿不到 usage）
 * ② 流式过程中显示进度（usage 要等最后一个 chunk）
 * ③ 用户关掉网络或 provider 不返回 usage 时兜底
 *
 * 口径：汉字 ÷ 1.6、拉丁字符 ÷ 3.5、标点空白 ÷ 3。偏保守（高估），
 * 因为低估会真的超窗，高估只是多降一级。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let latin = 0;
  let other = 0;
  for (const ch of text) {
    if (CJK.test(ch)) cjk++;
    else if (LATIN.test(ch)) latin++;
    else other++;
  }
  const tokens = cjk / CHARS_PER_TOKEN + latin / 3.5 + other / 3;
  return Math.ceil(tokens);
}

/** 反向估算：目标字数 ≈ 多少 token */
export function wordsToTokens(words: number): number {
  if (words <= 0) return 0;
  return Math.ceil(words / CHARS_PER_TOKEN);
}

/** 估算一张消息数组的总 token */
export function estimateMessages(messages: { content: string }[]): number {
  return messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
}

/**
 * 中文字数统计：排除空白，标点计入（投稿平台按字符数算）。
 * 用 Array.from 按码点遍历，避免 emoji 与生僻字被拆成两个。
 */
export function countChars(text: string): number {
  if (!text) return 0;
  let n = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    n++;
  }
  return n;
}
