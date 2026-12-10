import { describe, expect, it } from 'vitest';
import { countChars, estimateMessages, estimateTokens, wordsToTokens } from '../src/core/pipeline/tokens.js';

describe('token 估算', () => {
  it('空文本是 0', () => {
    expect(estimateTokens('')).toBe(0);
    expect(countChars('')).toBe(0);
  });

  it('汉字按 1.6 字/token，1600 字约 1000 token', () => {
    const t = estimateTokens('雨'.repeat(1600));
    expect(t).toBeGreaterThan(950);
    expect(t).toBeLessThan(1050);
  });

  it('英文比同长度中文便宜（拉丁字符 3.5 个/token）', () => {
    const cjk = estimateTokens('雨'.repeat(350));
    const latin = estimateTokens('a'.repeat(350));
    expect(latin).toBeLessThan(cjk);
    expect(latin).toBe(100);
  });

  it('标点也会计 token，不会当成免费', () => {
    expect(estimateTokens('。，、；：')).toBeGreaterThan(0);
  });

  it('偏保守：宁可高估也不低估（低估会真的超窗）', () => {
    // 中文实测通常 1 字 ≈ 0.6 token，估算给到 0.625 已略高
    const chars = 2000;
    expect(estimateTokens('雨'.repeat(chars))).toBeGreaterThanOrEqual(Math.floor(chars / 1.6));
  });

  it('5000 字的目标约等于 3125 token', () => {
    expect(wordsToTokens(5000)).toBe(3125);
    expect(wordsToTokens(0)).toBe(0);
    expect(wordsToTokens(-10)).toBe(0);
  });

  it('消息数组累加', () => {
    const a = '雨'.repeat(320);
    const b = '风'.repeat(160);
    expect(estimateMessages([{ content: a }, { content: b }])).toBe(
      estimateTokens(a) + estimateTokens(b),
    );
  });
});

describe('字数统计', () => {
  it('不算空白，算标点（投稿平台按字符数算）', () => {
    expect(countChars('他 推开门，\n雨声涌了进来。')).toBe(12);
  });

  it('按码点遍历，不把 emoji 劈成两半', () => {
    expect(countChars('他笑了笑🌧')).toBe(5);
  });
});
