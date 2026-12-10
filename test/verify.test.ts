import { describe, expect, it } from 'vitest';
import { needRerun, verifyBeats, verifySummaryLine } from '../src/core/beats/verify.js';
import { makeBeat } from './fixtures.js';

const TEXT = `他推开门，雨水顺着檐角淌下来。
「你终于来了。」观主没有回头，只抬了抬下巴，指向后山。
他张了张嘴，到底没敢问出那把剑的事。`;

describe('要点落地核对', () => {
  it('原样写到的要点判"落地"', () => {
    const r = verifyBeats([makeBeat('观主抬下巴指向后山', 0)], TEXT);
    expect(r.items[0].landed).toBe('ok');
    expect(r.items[0].evidence).toBeTruthy();
  });

  it('换了说法但信息在 → 仍算落地（不许子串法一刀切）', () => {
    // 正文是「他张了张嘴，到底没敢问出那把剑的事。」
    const r = verifyBeats([makeBeat('他到底没敢问剑的事', 0)], TEXT);
    expect(r.items[0].landed).toBe('ok');
    expect(r.items[0].score).toBeGreaterThanOrEqual(0.55);
  });

  it('完全没写的要点判"缺失"', () => {
    const r = verifyBeats([makeBeat('两人在后山打了一架，剑断了', 0)], TEXT);
    expect(r.items[0].landed).toBe('unknown');
  });

  it('对白类要点比对原话，而不是比对描述', () => {
    const r = verifyBeats([makeBeat('观主说：「你终于来了。」', 0, { kind: 'dialog' })], TEXT);
    expect(r.items[0].landed).toBe('ok');
  });

  it('must 的要点缺失时上报为"疑似"而不是"缺失"——它必须被人看见', () => {
    const r = verifyBeats([makeBeat('剑断了', 0, { must: true })], TEXT);
    expect(r.items[0].landed).toBe('suspect');
  });

  it('汇总三个数，并给出界面那行字', () => {
    const r = verifyBeats(
      [
        makeBeat('观主抬下巴指向后山', 0),
        makeBeat('他推门而入', 1),
        makeBeat('两人在后山打了一架，剑断了', 2),
      ],
      TEXT,
    );
    expect(r.summary.ok).toBeGreaterThanOrEqual(1);
    expect(r.summary.ok + r.summary.suspect + r.summary.unknown).toBe(3);
    expect(verifySummaryLine(r)).toMatch(/^要点核对：/);
  });

  it('没有要点时不说"0 条落地"', () => {
    const r = verifyBeats([], TEXT);
    expect(verifySummaryLine(r)).toBe('没有要点可核对');
  });

  it('缺失过半才建议重跑，疑似不触发', () => {
    const half = verifyBeats(
      [makeBeat('两人在后山打了一架，剑断了', 0), makeBeat('观主抬下巴指向后山', 1)],
      TEXT,
    );
    expect(needRerun(half, 0.5)).toBe(true);

    const allOk = verifyBeats([makeBeat('观主抬下巴指向后山', 0)], TEXT);
    expect(needRerun(allOk, 0.5)).toBe(false);
  });

  it('同时带回新出现的地名，供界面问"建条目还是改掉"', () => {
    const r = verifyBeats([makeBeat('观主抬下巴指向后山', 0)], TEXT + '\n他往落雁渡去了。', []);
    expect(r.newEntities.map((e) => e.name)).toContain('落雁渡');
  });
});
