import { describe, expect, it } from 'vitest';
import { compose, budgetLine, segmentShare } from '../src/core/pipeline/compose.js';
import { SEGMENT_ORDER } from '../src/core/pipeline/segments.js';
import {
  LORE_ALWAYS,
  LORE_AUTO,
  LONG_DIGEST,
  LONG_PREVIOUS,
  REFERENCE,
  makeBeat,
  makeCtx,
} from './fixtures.js';

describe('管线组装：顺序与归属', () => {
  it('13 段，顺序固定，不许重排', () => {
    const p = compose(makeCtx());
    expect(p.segments.map((s) => s.key)).toEqual(SEGMENT_ORDER.map((s) => s.key));
    expect(p.segments).toHaveLength(13);
  });

  it('基底与 MOD 进 system，其余进 user', () => {
    const p = compose(makeCtx({ mods: [{ id: 'm', name: '冷雨', text: '短句。', order: 1, enabled: true }] }));
    expect(p.system).toContain('只输出正文');
    expect(p.system).toContain('冷雨');
    expect(p.system).not.toContain('【作者的概要】');
    expect(p.messages).toHaveLength(2);
    expect(p.messages[0].role).toBe('system');
    expect(p.messages[1].role).toBe('user');
  });

  it('MOD 按 order 排序，关掉的 MOD 不出现', () => {
    const p = compose(
      makeCtx({
        mods: [
          { id: 'b', name: '后', text: 'B段', order: 2, enabled: true },
          { id: 'a', name: '前', text: 'A段', order: 1, enabled: true },
          { id: 'c', name: '关', text: 'C段', order: 3, enabled: false },
        ],
      }),
    );
    const sys = p.system;
    expect(sys.indexOf('A段')).toBeLessThan(sys.indexOf('B段'));
    expect(sys).not.toContain('C段');
  });

  it('空段标记为 enabled=false，界面据此显示"本轮无"', () => {
    const p = compose(makeCtx());
    const byKey = Object.fromEntries(p.segments.map((s) => [s.key, s]));
    expect(byKey.characters.enabled).toBe(false);
    expect(byKey.threads.enabled).toBe(false);
    expect(byKey.brief.enabled).toBe(true);
    expect(byKey.base.enabled).toBe(true);
  });
});

describe('概要段：原话 + 要点清单双条', () => {
  it('两条都给，缺一条模型就会跑偏或写干', () => {
    const p = compose(
      makeCtx({
        brief: '他开口问剑，师父不答。',
        beats: [makeBeat('他开口问剑', 0), makeBeat('师父不答，只抬下巴指后山', 1)],
      }),
    );
    const seg = p.segments.find((s) => s.key === 'brief')!;
    expect(seg.text).toContain('他开口问剑，师父不答。');
    expect(seg.text).toContain('1. 他开口问剑');
    expect(seg.text).toContain('2. 师父不答，只抬下巴指后山');
  });

  it('分段续写时告诉模型哪些要点已经写过', () => {
    const p = compose(
      makeCtx({
        beats: [makeBeat('一', 0), makeBeat('二', 1), makeBeat('三', 2)],
        alreadyWritten: 1800,
        doneBeats: 2,
      }),
      { perCallWords: 1800 },
    );
    const seg = p.segments.find((s) => s.key === 'brief')!;
    expect(seg.text).toContain('前 2 条已在前文写过');
  });
});

describe('预算与降级', () => {
  it('窗口充足时不降级', () => {
    const p = compose(makeCtx(), { contextWindow: 64000 });
    expect(p.degradeLevel).toBe(0);
    expect(p.dropped).toEqual([]);
    expect(p.fits).toBe(true);
  });

  it('输出预留按目标字数算：5000 字 ≈ 3500 token', () => {
    const p = compose(makeCtx({ targetWords: 5000 }), { contextWindow: 32000 });
    expect(p.outputReserve).toBe(3500);
  });

  it('降级第一步丢掉参考材料，而不是砍设定', () => {
    const ctx = makeCtx({
      reference: REFERENCE,
      lore: { always: LORE_ALWAYS, keyed: [], auto: LORE_AUTO },
      previousText: LONG_PREVIOUS,
    });
    const roomy = compose(ctx, { contextWindow: 64000 });
    expect(roomy.segments.find((s) => s.key === 'reference')!.enabled).toBe(true);

    const tight = compose(ctx, { contextWindow: 9000 });
    expect(tight.degradeLevel).toBeGreaterThanOrEqual(1);
    expect(tight.segments.find((s) => s.key === 'reference')!.enabled).toBe(false);
    expect(tight.dropped[0]).toContain('参考材料');
  });

  it('继续紧张时压前文（保留最近的部分，砍掉开头）', () => {
    const ctx = makeCtx({ previousText: LONG_PREVIOUS });
    const p = compose(ctx, { contextWindow: 5000 });
    const prev = p.segments.find((s) => s.key === 'previous')!;
    expect(p.degradeLevel).toBeGreaterThanOrEqual(2);
    expect(Array.from(prev.text).length).toBeLessThan(Array.from(LONG_PREVIOUS).length);
    expect(prev.text.slice(-10)).toEqual(LONG_PREVIOUS.slice(-10));
  });

  it('再紧就减设定检索条数', () => {
    const ctx = makeCtx({ lore: { always: [], keyed: [], auto: LORE_AUTO } });
    const p = compose(ctx, { contextWindow: 3200 });
    const loreText = p.segments.find((s) => s.key === 'lore')!.text;
    expect(p.degradeLevel).toBeGreaterThanOrEqual(3);
    expect(loreText).toContain('设定条目0');
    expect(loreText).not.toContain('设定条目9');
  });

  it('锁定段永不降级：前置词、概要、后置词、基底', () => {
    const ctx = makeCtx({
      // 故意造一个根本装不下的局面
      previousText: LONG_PREVIOUS,
      reference: REFERENCE,
      lore: { always: LORE_ALWAYS, keyed: [], auto: LORE_AUTO },
      memory: { digest: LONG_DIGEST, items: [] },
      prefix: '保持第三人称有限视角，不要全知。',
      suffix: '这一场不要出现内心独白。',
    });
    const p = compose(ctx, { contextWindow: 2000 });
    const lockedKeys = p.segments.filter((s) => s.locked).map((s) => s.key);
    expect(lockedKeys).toEqual(['base', 'prefix', 'brief', 'directive', 'suffix']);
    for (const s of p.segments.filter((x) => x.locked)) {
      expect(s.enabled).toBe(true);
    }
    expect(p.fits).toBe(false);
    expect(p.warnings.join()).toContain('超出上下文窗口');
    expect(p.warnings.join()).toContain('MOD 不会自动关闭');
  });

  it('降级不产生乱序，也不产生空字符串段', () => {
    const ctx = makeCtx({
      previousText: LONG_PREVIOUS,
      reference: REFERENCE,
      lore: { always: LORE_ALWAYS, keyed: [], auto: LORE_AUTO },
    });
    const p = compose(ctx, { contextWindow: 6000 });
    expect(p.segments.map((s) => s.key)).toEqual(SEGMENT_ORDER.map((s) => s.key));
    for (const s of p.segments) {
      if (s.enabled) expect(s.text.trim().length).toBeGreaterThan(0);
    }
  });

  it('极短窗口也不崩：仍然返回结构完整的 prompt', () => {
    const p = compose(makeCtx(), { contextWindow: 100 });
    expect(p.segments).toHaveLength(13);
    expect(typeof p.system).toBe('string');
    expect(p.fits).toBe(false);
  });
});

describe('给界面的两个读数', () => {
  it('预算行三段数字', () => {
    const p = compose(makeCtx(), { contextWindow: 32000 });
    expect(budgetLine(p)).toMatch(/输入 \d+ · 输出预留 \d+ · 共 \d+ \/ 32000/);
  });

  it('谁吃了 token：按占比降序，能看出"某条设定吃 30%"', () => {
    const ctx = makeCtx({
      previousText: LONG_PREVIOUS,
      lore: { always: LORE_ALWAYS, keyed: [], auto: LORE_AUTO },
    });
    const shares = segmentShare(compose(ctx, { contextWindow: 64000 }));
    expect(shares[0].label).toBe('前文');
    expect(shares.length).toBeGreaterThan(3);
    for (let i = 1; i < shares.length; i++) {
      expect(shares[i - 1].tokens).toBeGreaterThanOrEqual(shares[i].tokens);
    }
  });
});

describe('强度与节拍只会改变指令，不改变结构', () => {
  it('三档强度给出不同的许可范围', () => {
    const strict = compose(makeCtx({ strength: 'strict' })).segments.find((s) => s.key === 'directive')!;
    const free = compose(makeCtx({ strength: 'free' })).segments.find((s) => s.key === 'directive')!;
    expect(strict.text).toContain('不许增加事件');
    expect(free.text).toContain('自然推进一步');
  });

  it('节拍 1 不许留钩子，节拍 3 连推两拍', () => {
    const one = compose(makeCtx({ segments: 1 })).segments.find((s) => s.key === 'directive')!;
    const three = compose(makeCtx({ segments: 3 })).segments.find((s) => s.key === 'directive')!;
    expect(one.text).toContain('不要留悬念钩子');
    expect(three.text).toContain('连推两拍');
  });
});
