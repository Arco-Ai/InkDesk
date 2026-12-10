import type { VerifyResult } from '../core/beats/verify.js';

/**
 * 生成过程中推给界面的事件。
 *
 * 为什么用事件流而不是"一次返回结果"：五千字要写两三分钟，
 * 没有中间状态用户不知道它在动还是死了。进度、分段、接缝、
 * 校验、用量各自是一个事件，界面只负责显示。
 */
export type TurnEvent =
  | { t: 'plan'; calls: number; perCall: number; targetWords: number }
  | { t: 'seg-start'; i: number; total: number }
  | { t: 'delta'; i: number; text: string }
  | { t: 'seg-end'; i: number; finish: string; chars: number; trimmed: number; dropped: string | null }
  | { t: 'verify'; result: VerifyResult }
  | { t: 'usage'; promptTokens: number; completionTokens: number; cost: number }
  | {
      t: 'done';
      turnId: string;
      blockId: string;
      chars: number;
      cost: number;
      demo: boolean;
      warnings: string[];
    }
  | { t: 'error'; stage: string; message: string; retryable: boolean };
