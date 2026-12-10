import { describe, expect, it } from 'vitest';
import {
  detectOverlap,
  lastChars,
  looksComplete,
  seamTail,
  similarity,
  splitSentences,
  stitch,
} from '../src/core/generate/stitch.js';
import { detectRestate, detectWater, detectNewEntities } from '../src/core/generate/checks.js';

describe('接缝：砍掉复述', () => {
  const tail = '他推开门，雨水顺着檐角淌下来。';

  it('模型把尾段原样接一遍再往下写 → 砍掉重合', () => {
    const r = stitch(tail, tail + '屋里一片漆黑，只有一盏灯。');
    expect(r.trimmedOverlap).toBeGreaterThanOrEqual(12);
    expect(r.text).toBe(tail + '屋里一片漆黑，只有一盏灯。');
  });

  it('重合不足 12 字不算接缝，避免误伤正常用词', () => {
    const r = stitch('他推开门，', '门轴响了一声。');
    expect(r.trimmedOverlap).toBe(0);
    expect(r.text).toBe('他推开门，门轴响了一声。');
  });

  it('换个说法重写上一句 → 丢掉第一句', () => {
    const acc = '他站在门口，雨水顺着檐角的瓦片淌下来。';
    const seg = '雨水顺着檐角的瓦片淌了下来，他站在门口。屋里没有灯。';
    const r = stitch(acc, seg);
    expect(r.droppedSentence).not.toBeNull();
    expect(r.text.startsWith(acc)).toBe(true);
    expect(r.text).toContain('屋里没有灯');
    expect(r.text).not.toContain('他站在门口。屋里');
  });

  it('新段以逗号开头 → 与上一句合并，不出现悬空标点', () => {
    const r = stitch(tail, '，屋里一片漆黑。');
    expect(r.mergedPunctuation).toBe(true);
    expect(r.text).toBe(tail + '屋里一片漆黑。');
    expect(r.text).not.toContain('。，');
  });

  it('空输入不炸', () => {
    expect(stitch('', '正文').text).toBe('正文');
    expect(stitch('正文', '').text).toBe('正文');
    expect(stitch('', '').text).toBe('');
  });
});

describe('收束判定', () => {
  it('以句号结尾且句子够长就算写完', () => {
    expect(looksComplete('屋里一片漆黑，只有一盏灯还亮着。')).toBe(true);
  });

  it('结尾是半句不算完', () => {
    expect(looksComplete('屋里一片漆黑，只有一盏灯')).toBe(false);
  });

  it('以对白引号收尾也算完', () => {
    expect(looksComplete('他说：「你终于来了。」')).toBe(true);
  });

  it('太短的一句不算完（可能是被截断的）', () => {
    expect(looksComplete('他走。')).toBe(false);
  });
});

describe('尾段与切分', () => {
  it('lastChars 按码点切，不劈 emoji', () => {
    expect(lastChars('一二三四🌧六', 2)).toBe('🌧六');
  });

  it('seamTail 从句子开头起，不把半句喂回去', () => {
    const text = '第一句很长很长。第二句也不短，里面有逗号。第三句';
    const s = seamTail(text, 12);
    expect(s.startsWith('第三句')).toBe(true);
  });

  it('句子按中文标点切，保留标点', () => {
    expect(splitSentences('他走了。她没动！真的吗？')).toEqual(['他走了。', '她没动！', '真的吗？']);
  });

  it('detectOverlap 找最长后缀-前缀重合', () => {
    expect(detectOverlap('abcdef', 'cdefgh', 4)).toBe('cdef');
    expect(detectOverlap('abcdef', 'xyzgh', 2)).toBe('');
  });

  it('similarity 对一字之差给高分，对无关句给低分', () => {
    expect(similarity('他推开门，雨声涌了进来。', '他推开门，雨声涌了进来吧。')).toBeGreaterThan(0.85);
    expect(similarity('他推开门。', '观里的灯还亮着。')).toBeLessThan(0.4);
  });
});

describe('复述检测（正文模式）', () => {
  it('原文最后一句被原样放在开头 → 判为复述', () => {
    const input = '他站在门口，想了想。他推开门，雨水顺着檐角淌下来。';
    const r = detectRestate(input, '他推开门，雨水顺着檐角淌下来。屋里一片漆黑。');
    expect(r!.repeated).toBe(true);
    expect(r!.overlap).toBeGreaterThanOrEqual(0.7);
  });

  it('正常承接不误报', () => {
    const input = '他推开门，雨水顺着檐角淌下来。';
    const r = detectRestate(input, '屋里一片漆黑，只有一盏灯还亮着。');
    expect(r!.repeated).toBe(false);
  });

  it('空输入返回 null，不给界面假警报', () => {
    expect(detectRestate('', '正文')).toBeNull();
  });
});

describe('注水检测', () => {
  it('密度统计按千字算', () => {
    const text = '他仿佛看见了什么。他似乎是懂了。他不禁笑了。' + '雨'.repeat(200);
    const r = detectWater(text);
    expect(r.per1000).toBeGreaterThan(0);
    expect(r.samples).toContain('仿佛');
  });

  it('同一水词反复三次进入提示名单', () => {
    const text = '他仿佛懂了。她仿佛也懂了。仿佛一切都没变。';
    const r = detectWater(text);
    expect(r.hints).toContain('仿佛');
  });

  it('干净文本不报', () => {
    const r = detectWater('他推开门。屋里没有灯。他站了很久。');
    expect(r.samples).toEqual([]);
  });
});

describe('新人名、新地名（反向检查）', () => {
  it('抓到不在设定库里的地名', () => {
    const hits = detectNewEntities('他往青崖观走去，路过落雁渡。', ['青崖观']);
    expect(hits.map((h) => h.name)).toContain('落雁渡');
    expect(hits.map((h) => h.name)).not.toContain('青崖观');
  });

  it('抓到被引号包裹的新物件', () => {
    const hits = detectNewEntities('他握着「铜钱剑」不放。', []);
    expect(hits.some((h) => h.name === '铜钱剑')).toBe(true);
  });

  it('已知名字的子串不重复上报', () => {
    const hits = detectNewEntities('青崖观在山上。', ['青崖观']);
    expect(hits).toEqual([]);
  });
});
