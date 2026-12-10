import type { Beat, PipelineContext } from '../src/shared/types.js';

export function makeBeat(text: string, i = 0, extra: Partial<Beat> = {}): Beat {
  return { id: `b${i}`, idx: i, text, landed: 'unknown', ...extra };
}

export function makeCtx(over: Partial<PipelineContext> = {}): PipelineContext {
  return {
    pov: 'third-limited',
    mods: [],
    blueprint: undefined,
    characters: [],
    lore: { always: [], keyed: [], auto: [] },
    memory: { digest: '', items: [] },
    threads: [],
    previousText: '',
    reference: [],
    prefix: '',
    brief: '他推开门，雨声涌了进来。',
    beats: [],
    suffix: '',
    strength: 'balanced',
    segments: 1,
    targetWords: 5000,
    ...over,
  };
}

/** 造一段指定字数的中文，用于压预算测试 */
export function filler(n: number, seed = '雨水顺着檐角淌下来。'): string {
  let s = '';
  while (s.length < n) s += seed;
  return s.slice(0, n);
}

export const LONG_PREVIOUS = filler(6000);
export const LONG_DIGEST = filler(3000, '他在道观里等了三天，什么也没等到。');
export const LORE_ALWAYS = [filler(400, '青崖观在雾里，山路有九十九级。')];
export const LORE_AUTO = Array.from({ length: 10 }, (_, i) =>
  filler(300, `设定条目${i}：观里的规矩很怪。`),
);
export const REFERENCE = [filler(2000, '参考材料的风格说明。'), filler(2000, '另一段参考。')];
