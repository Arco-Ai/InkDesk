import { describe, expect, it } from 'vitest';
import { buildBeatParsePrompt, parseBeats, toBeats } from '../src/core/beats/parse.js';

describe('要点解析', () => {
  it('从 ```json 围栏里挖出结构', () => {
    const raw = '```json\n{"beats":[{"text":"他开口问剑","kind":"dialog"},{"text":"师父不答，只抬下巴指后山","kind":"action"}]}\n```';
    const { beats } = parseBeats(raw);
    expect(beats.map((b) => b.text)).toEqual(['他开口问剑', '师父不答，只抬下巴指后山']);
    expect(beats[0].kind).toBe('dialog');
  });

  it('模型在 JSON 前后加废话也能挖出来', () => {
    const raw = '好的，我整理一下：\n{"beats":[{"text":"他推门进去"}]}\n还需要别的吗？';
    expect(parseBeats(raw).beats).toHaveLength(1);
  });

  it('同一条换个说法写两遍 → 去重', () => {
    const raw = '{"beats":[{"text":"他推门进去"},{"text":"他推门进去。"}]}';
    const r = parseBeats(raw);
    expect(r.beats).toHaveLength(1);
    expect(r.issues.join()).toContain('重复');
  });

  it('太长的"要点"截断——它不是要点是段落', () => {
    const long = '他站在门口看着雨从檐角淌下来又想了很多从前的事情最后还是转身走了进去再没有回头看那盏灯';
    const r = parseBeats(JSON.stringify({ beats: [{ text: long }] }));
    expect(Array.from(r.beats[0].text).length).toBe(40);
    expect(r.issues.join()).toContain('截断');
  });

  it('JSON 挂掉时按行切，功能不能整个失效', () => {
    const raw = '1. 他开口问剑\n2. 师父不答\n- 只抬下巴指后山';
    const r = parseBeats(raw);
    expect(r.beats.map((b) => b.text)).toEqual(['他开口问剑', '师父不答', '只抬下巴指后山']);
    expect(r.issues.join()).toContain('按行切分');
  });

  it('must 标记透传', () => {
    const r = parseBeats('{"beats":[{"text":"师父不答","must":true}]}');
    expect(r.beats[0].must).toBe(true);
  });

  it('超过上限只留前 N 条，并说明', () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ text: `事情${i}` }));
    const r = parseBeats(JSON.stringify({ beats: list }), 6);
    expect(r.beats).toHaveLength(6);
    expect(r.issues.join()).toContain('超过 6 条');
  });

  it('没给 kind 时按文字猜：带引号算对白', () => {
    const r = parseBeats('{"beats":[{"text":"「你终于来了。」"}]}');
    expect(r.beats[0].kind).toBe('dialog');
  });
});

describe('解析提示词', () => {
  it('把上限写进提示词', () => {
    const p = buildBeatParsePrompt('他推门进去', { max: 5 });
    expect(p.system).toContain('1–5 条');
    expect(p.user).toContain('他推门进去');
  });

  it('正文模式下要求"没有后续就给空数组"，而不是硬编', () => {
    const p = buildBeatParsePrompt('他推门进去', { mode: 'prose' });
    expect(p.user).toContain('{"beats":[]}');
  });
});

describe('草稿转 Beat', () => {
  it('id 与 idx 由外面给，landed 一律从 unknown 起', () => {
    let n = 0;
    const beats = toBeats(
      [
        { text: 'a', kind: 'action', must: false },
        { text: 'b', kind: 'dialog', must: true },
      ],
      () => `id-${++n}`,
    );
    expect(beats.map((b) => b.idx)).toEqual([0, 1]);
    expect(beats.every((b) => b.landed === 'unknown')).toBe(true);
  });
});
