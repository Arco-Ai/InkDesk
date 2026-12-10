import {
  MAX_CALLS,
  MAX_TARGET_WORDS,
  MIN_TARGET_WORDS,
  PER_CALL_WORDS,
} from '../../shared/constants.js';

export interface CallPlan {
  /** 要调几次 */
  calls: number;
  /** 每次目标字数 */
  perCall: number;
  /** 目标字数被截到上限了吗 */
  targetClamped: boolean;
  /** 8 次调用也够不到目标吗（用户填了 30000 字就会这样） */
  unreachable: boolean;
  /** 按计划预计能写多少字 */
  projected: number;
}

/**
 * 目标字数 → 分段计划。
 *
 * 为什么单次是 1800 而不是贴着模型的默认 max_tokens 走：
 * 单次输出超过 2500 字之后，模型会开始复述前文、草率收尾、虎头蛇尾。
 * 这个拐点是模型无关的，所以 1800 是质量参数，不是 token 参数。
 *
 * 为什么不再乘 0.8：4096 的默认上限对 1800 汉字有大量余量，
 * 真正的截断风险来自"目标字数高于 1800"时的最后一次调用，而那一次
 * 由 compose 的 alreadyWritten 提示来收，不靠事前压数。
 */
export function planCalls(
  targetWords: number,
  opts: { perCallCap?: number; maxCalls?: number } = {},
): CallPlan {
  const perCallCap = opts.perCallCap ?? PER_CALL_WORDS;
  const maxCalls = opts.maxCalls ?? MAX_CALLS;

  const num = typeof targetWords === 'number' ? targetWords : Number.NaN;
  const raw = Number.isFinite(num)
    ? Math.floor(num)
    : num > 0
      ? MAX_TARGET_WORDS // Infinity 当成"要得最多"，不是当成无效值
      : MIN_TARGET_WORDS;
  const targetClamped = raw > MAX_TARGET_WORDS || raw < MIN_TARGET_WORDS;
  const target = Math.min(MAX_TARGET_WORDS, Math.max(MIN_TARGET_WORDS, raw));

  if (target <= perCallCap) {
    return {
      calls: 1,
      perCall: target,
      targetClamped,
      unreachable: false,
      projected: target,
    };
  }

  const rawCalls = Math.ceil(target / perCallCap);
  const calls = Math.min(maxCalls, rawCalls);
  return {
    calls,
    perCall: perCallCap,
    targetClamped,
    unreachable: calls * perCallCap < target,
    projected: calls * perCallCap,
  };
}

/**
 * 生成进度的人类说法：`2,340 / 5,000 字 · 第 2 段 / 共 3 段`。
 * 卡片顶部显示它——等四分钟还不知道要等多久，是最劝退的体验。
 */
export function progressLabel(written: number, target: number, calls: number, done: number): string {
  const w = Math.max(0, Math.floor(written));
  return `${w.toLocaleString('en-US')} / ${target.toLocaleString('en-US')} 字 · 第 ${Math.min(
    done + 1,
    calls,
  )} 段 / 共 ${calls} 段`;
}

/** 还能再写多少才够目标（用于决定是不是要进入下一段） */
export function remainingWords(written: number, target: number): number {
  return Math.max(0, target - written);
}
