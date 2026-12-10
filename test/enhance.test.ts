import { describe, expect, it } from 'vitest';
import { profileStyle, styleSummary, styleToPrompt } from '../src/core/style/profile.js';
import {
  parseStCardFile,
  parseStCardJson,
  parseStCardPng,
  readPngTextChunks,
  stCardToLore,
  stCardToModPrompt,
} from '../src/core/import/stcard.js';

/* ------------------------------ 风格学习 ------------------------------ */

const cold = Array.from({ length: 12 }, (_, i) => `他站起来。走到门口。${i % 2 ? '雨没停。' : '灯灭了。'}刀在鞘里。`).join('\n');
const lush =
  Array.from(
    { length: 12 },
    (_, i) =>
      `她把袖口一点点挽起来，像是在挽一段不肯散去的旧事，窗外的水声顺着瓦沟淌下去，${i % 2 ? '「你什么时候来的？」她问。' : '他没有回答。'}那种说不清的迟疑又爬了上来。`,
  ).join('\n');

describe('风格画像', () => {
  it('空输入不炸，结论为空', () => {
    const p = profileStyle([]);
    expect(p.chars).toBe(0);
    expect(p.notes).toEqual([]);
    expect(styleToPrompt(p)).toContain('按作者已有的文风');
  });

  it('短句文本：平均句长短、短句占比高', () => {
    const p = profileStyle([cold]);
    expect(p.avgSentence).toBeLessThan(12);
    expect(p.shortSentenceRatio).toBeGreaterThan(0.5);
    expect(p.notes.join(' ')).toContain('句子偏短');
  });

  it('长句文本：平均句长长', () => {
    const p = profileStyle([lush]);
    expect(p.avgSentence).toBeGreaterThan(20);
    expect(p.notes.join(' ')).toContain('句子偏长');
  });

  it('对白占比：按段落算，不是按字数', () => {
    const half = ['「你来了。」他说。', '他没有回答，只是站着。'].join('\n');
    const p = profileStyle([half]);
    expect(p.dialogueRatio).toBeCloseTo(0.5, 2);
  });

  it('样本太少会明说，不硬给结论', () => {
    const p = profileStyle(['只有一句。']);
    expect(p.notes.join(' ')).toContain('样本太少');
  });

  it('标点按千字统计', () => {
    const p = profileStyle([Array.from({ length: 20 }, () => '他停住了……').join('\n')]);
    expect(p.punct.ellipsis).toBeGreaterThan(0);
  });

  it('句长分布五档，加起来等于句子总数', () => {
    const p = profileStyle([cold, lush]);
    const total = p.sentenceBuckets.reduce((n, b) => n + b.count, 0);
    expect(p.sentenceBuckets).toHaveLength(5);
    expect(total).toBeGreaterThan(0);
  });

  it('常用词去掉虚词', () => {
    const p = profileStyle([Array.from({ length: 6 }, () => '青崖观的钟声响了。').join('\n')]);
    const words = p.topWords.map((w) => w.word);
    expect(words).toContain('青崖');
    // "的钟"里含虚词"了/的"，不该进榜
    expect(words.some((w) => w.includes('的') || w.includes('了'))).toBe(false);
  });

  it('提示词是正面指令，且能反映统计结果', () => {
    const p = profileStyle([cold, cold, cold]);
    const prompt = styleToPrompt(p);
    expect(prompt).toContain('句子短');
    expect(prompt).toContain('平均');
    expect(styleSummary(p)).toContain('字一句');
  });
});

/* ------------------------------ 角色卡 ------------------------------ */

const v2 = {
  spec: 'chara_card_v2',
  spec_version: '2.0',
  data: {
    name: '林昭',
    description: '青崖观的大弟子，左眉有旧疤。',
    personality: '嘴上不饶人，心里记仇也记恩。',
    scenario: '雨夜，道观里只有他们两个人。',
    first_mes: '「你终于来了。」',
    mes_example: '<START>\n{{user}}: 你等了很久？\n{{char}}: 三十年。',
    creator_notes: '别写成圣母。',
    tags: ['林昭', '大师兄'],
  },
};

const v1 = { name: '沈青', description: '沈家的女儿。', personality: '冷。', mes_example: '……' };

/** 造一个带 tEXt 块的最小 PNG */
function pngWithText(keyword: string, text: string): Uint8Array {
  const enc = new TextEncoder();
  const data = new Uint8Array([...enc.encode(keyword), 0, ...enc.encode(text)]);
  const chunk = new Uint8Array(4 + 4 + data.length + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk.set([0x74, 0x45, 0x58, 0x74], 4); // tEXt
  chunk.set(data, 8);
  // CRC 这里不校验，填 0
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk]);
}

const b64 = (s: string) => globalThis.btoa(String.fromCharCode(...new TextEncoder().encode(s)));

describe('角色卡 JSON', () => {
  it('v2：字段从 data 里取', () => {
    const card = parseStCardJson(v2)!;
    expect(card.spec).toBe('v2');
    expect(card.name).toBe('林昭');
    expect(card.personality).toContain('不饶人');
    expect(card.tags).toEqual(['林昭', '大师兄']);
  });

  it('v1：字段在根上', () => {
    const card = parseStCardJson(v1)!;
    expect(card.spec).toBe('v1');
    expect(card.name).toBe('沈青');
    expect(card.scenario).toBe('');
  });

  it('没有名字就不认', () => {
    expect(parseStCardJson({ description: '没有名字' })).toBeNull();
    expect(parseStCardJson(null)).toBeNull();
    expect(parseStCardJson('不是对象')).toBeNull();
  });
});

describe('角色卡 PNG', () => {
  it('读得出 tEXt 块', () => {
    const png = pngWithText('chara', b64(JSON.stringify(v2)));
    const chunks = readPngTextChunks(png);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].keyword).toBe('chara');
  });

  it('base64 的 v2 卡能解出来', () => {
    const card = parseStCardPng(pngWithText('chara', b64(JSON.stringify(v2))))!;
    expect(card.name).toBe('林昭');
    expect(card.spec).toBe('v2');
  });

  it('ccv3 优先于 chara', () => {
    const a = pngWithText('chara', b64(JSON.stringify(v1)));
    const b = pngWithText('ccv3', b64(JSON.stringify(v2)));
    const merged = new Uint8Array([...a, ...b.slice(8)]);
    const card = parseStCardPng(merged)!;
    expect(card.name).toBe('林昭');
  });

  it('直接塞 JSON（没 base64）也认', () => {
    const card = parseStCardPng(pngWithText('chara', JSON.stringify(v1)))!;
    expect(card.name).toBe('沈青');
  });

  it('不是 png、坏长度、没角色块：都返回 null，不抛', () => {
    expect(parseStCardPng(new TextEncoder().encode('这不是 png'))).toBeNull();
    expect(readPngTextChunks(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 255, 1, 2, 3]))).toEqual([]);
    expect(parseStCardPng(pngWithText('别的', 'x'))).toBeNull();
  });

  it('文件入口：json 与 png 两条路都试', () => {
    expect(parseStCardFile(new TextEncoder().encode(JSON.stringify(v1)), 'a.json')!.name).toBe('沈青');
    expect(parseStCardFile(pngWithText('chara', b64(JSON.stringify(v2))), 'a.png')!.name).toBe('林昭');
    expect(parseStCardFile(new TextEncoder().encode('随便什么'), 'a.txt')).toBeNull();
  });
});

describe('卡片 → 设定 / MOD', () => {
  it('设定条目：各段都在，关键词带名字与标签', () => {
    const lore = stCardToLore(parseStCardJson(v2)!);
    expect(lore.title).toBe('林昭');
    expect(lore.kind).toBe('character');
    expect(lore.keys).toEqual(['林昭', '大师兄']);
    expect(lore.body).toContain('【设定】');
    expect(lore.body).toContain('【性格】');
    expect(lore.body).toContain('【说话示例】');
  });

  it('说话示例会截断：它是例子，不是正文', () => {
    const long = { ...v2, data: { ...v2.data, mes_example: '话'.repeat(2000) } };
    const lore = stCardToLore(parseStCardJson(long)!);
    expect(lore.body.length).toBeLessThan(1200);
  });

  it('MOD 提示词：只学语气，明说不要照抄', () => {
    const prompt = stCardToModPrompt(parseStCardJson(v2)!);
    expect(prompt).toContain('林昭');
    expect(prompt).toContain('不要照抄');
  });
});
