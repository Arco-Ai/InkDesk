import { describe, expect, it } from 'vitest';
import { planCalls, progressLabel, remainingWords } from '../src/core/generate/plan.js';
import { MAX_CALLS, PER_CALL_WORDS } from '../src/shared/constants.js';

describe('分段计划', () => {
  it('5000 字 = 3 次调用', () => {
    const p = planCalls(5000);
    expect(p.calls).toBe(3);
    expect(p.perCall).toBe(PER_CALL_WORDS);
    expect(p.unreachable).toBe(false);
  });

  it('不超过 1800 字就一次写完，不为了凑次数硬拆', () => {
    const p = planCalls(1200);
    expect(p.calls).toBe(1);
    expect(p.perCall).toBe(1200);
  });

  it('正好 1800 也是一次', () => {
    expect(planCalls(1800).calls).toBe(1);
  });

  it('1801 拆成两次', () => {
    expect(planCalls(1801).calls).toBe(2);
  });

  it('12000 字是 7 次', () => {
    expect(planCalls(12000).calls).toBe(7);
  });

  it('30000 字被 8 次上限挡住，并明确告诉界面"够不到"', () => {
    const p = planCalls(30000);
    expect(p.calls).toBe(MAX_CALLS);
    expect(p.unreachable).toBe(true);
    expect(p.projected).toBe(MAX_CALLS * PER_CALL_WORDS);
  });

  it('低于下限会抬到 500，并标记被夹', () => {
    const p = planCalls(100);
    expect(p.calls).toBe(1);
    expect(p.perCall).toBe(500);
    expect(p.targetClamped).toBe(true);
  });

  it('超过上限会压到 30000', () => {
    const p = planCalls(90000);
    expect(p.targetClamped).toBe(true);
    expect(p.calls).toBe(MAX_CALLS);
  });

  it('NaN / 负数不炸', () => {
    expect(planCalls(NaN).calls).toBe(1);
    expect(planCalls(-100).perCall).toBe(500);
    expect(planCalls(Infinity).calls).toBe(MAX_CALLS);
  });

  it('perCallCap 可调（辅笔小模型上限更低）', () => {
    const p = planCalls(5000, { perCallCap: 900 });
    expect(p.calls).toBe(6);
    expect(p.perCall).toBe(900);
  });
});

describe('进度文案', () => {
  it('字数用千分位，段数按 1 起', () => {
    expect(progressLabel(3240, 6000, 4, 2)).toBe('3,240 / 6,000 字 · 第 3 段 / 共 4 段');
  });

  it('最后一段不会显示成第 5 段', () => {
    expect(progressLabel(5800, 6000, 3, 2)).toBe('5,800 / 6,000 字 · 第 3 段 / 共 3 段');
  });
});

describe('还差多少', () => {
  it('不返回负数', () => {
    expect(remainingWords(3000, 5000)).toBe(2000);
    expect(remainingWords(6200, 5000)).toBe(0);
  });
});
