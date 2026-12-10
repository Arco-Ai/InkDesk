import { RESTATE_THRESHOLD } from '../../shared/constants.js';
import { similarity, splitSentences } from './stitch.js';

const WATER_WORDS = [
  '仿佛',
  '似乎',
  '不禁',
  '只见',
  '就这样',
  '不由得',
  '不由自主',
  '微微',
  '轻轻',
  '缓缓',
  '淡淡',
  '一丝',
  '一抹',
  '一阵',
  '空气仿佛凝固',
  '心中暗道',
  '心中一紧',
  '思绪万千',
  '五味杂陈',
];

export interface RestateResult {
  /** 输出开头与作者输入的重合度 */
  overlap: number;
  /** 被怀疑复述的那一句 */
  firstSentence: string;
  repeated: boolean;
}

/**
 * 复述检测：专给「正文模式」用。
 *
 * 气泡模型下，模型的坏习惯不是"改写你的句子"，而是"把你的句子
 * 再说一遍"。所以查的是输出开头 vs 输入最后一句。
 *
 * 阈值 0.7：低于它会漏（模型换个标点就绕过去），高于它会把正常的
 * 承接误判成复述。
 */
export function detectRestate(input: string, text: string): RestateResult | null {
  if (!input || !text) return null;
  const inputSentences = splitSentences(input);
  if (!inputSentences.length) return null;
  const lastInput = inputSentences[inputSentences.length - 1].trim();
  const head = Array.from(text.trim()).slice(0, 50).join('');
  const outSentences = splitSentences(head);
  const firstOut = (outSentences[0] ?? head).trim();
  if (!firstOut) return null;

  const overlap = Math.max(similarity(lastInput, firstOut), similarity(lastInput, head));
  return { overlap, firstSentence: firstOut, repeated: overlap >= RESTATE_THRESHOLD };
}

export interface WaterResult {
  /** 每千字的命中次数 */
  per1000: number;
  samples: string[];
  hints: string[];
}

/**
 * 注水检测。
 *
 * 扩写最容易出问题的地方不是字数不够，是字数够了但没信息：
 * 堆形容词、把一句话拆成三句、每段都"仿佛""似乎"。
 *
 * 这里只统计，不改写。判定交给界面：连续叙述超过 N 字没有对白或
 * 动作时提示，而不是自动删。
 */
export function detectWater(text: string): WaterResult {
  if (!text) return { per1000: 0, samples: [], hints: [] };
  const chars = Array.from(text).length;
  const hits: string[] = [];
  for (const w of WATER_WORDS) {
    let from = 0;
    for (;;) {
      const i = text.indexOf(w, from);
      if (i < 0) break;
      hits.push(w);
      from = i + w.length;
    }
  }
  const per1000 = chars > 0 ? (hits.length / chars) * 1000 : 0;
  const samples = [...new Set(hits)];
  const hints = samples.filter((s) => hits.filter((h) => h === s).length >= 3);
  return { per1000: Math.round(per1000 * 10) / 10, samples, hints };
}

const PLACE_SUFFIX =
  /[\u4e00-\u9fa5]{2,4}(?:观|寺|山|城|村|镇|谷|峰|楼|阁|府|宫|派|宗|教|庄|庵|洞|崖|渡|关|江|河|湖)/g;

const LEAD_PARTICLES = /^[他她它我你们在往向从到去走过路出了着把被得于有是也就都还又再这那的和与]/;
const VERB_STARTS = new Set(Array.from('开关进出看说问想站坐走跑拿抬握推指转回上下打叫笑喊拉扔踢敲'));

/**
 * 把"他往青崖观"这类带前缀的匹配收回成名字本身。
 * 剥不掉、或剥完只剩一个字、或以动词开头的，一律丢弃——宁可漏报，不要误报。
 */
function normalizeName(match: string): string | null {
  let s = match;
  for (let i = 0; i < 3; i++) {
    const next = s.replace(LEAD_PARTICLES, '');
    if (next === s) break;
    s = next;
  }
  if (Array.from(s).length < 2) return null;
  if (VERB_STARTS.has(Array.from(s)[0]!)) return null;
  return s;
}

export interface EntityHit {
  name: string;
  guess: 'person' | 'place' | 'item';
}

/**
 * 反向检查：正文里出现了设定库中没有的名字。
 *
 * 只在两个来源上找：① 带地名词尾的 2–4 字组合 ② 被「」包裹的短词。
 * 故意做得很保守——误报一次，用户就会关掉这个功能。所以宁可漏掉
 * "后山"这种半通用词，也不要报出"推开门"。
 */
export function detectNewEntities(text: string, known: string[]): EntityHit[] {
  if (!text) return [];
  const knownSet = new Set(known);
  const found = new Map<string, EntityHit>();
  const isKnown = (name: string) => [...knownSet].some((k) => name.includes(k) || k.includes(name));

  for (const m of text.matchAll(PLACE_SUFFIX)) {
    const name = normalizeName(m[0]);
    if (!name || isKnown(name)) continue;
    if ([...found.values()].some((f) => f.name.includes(name) || name.includes(f.name))) continue;
    found.set(name, { name, guess: 'place' });
  }

  for (const m of text.matchAll(/[「『“"]([\u4e00-\u9fa5]{2,4})[」』”"]/g)) {
    const name = m[1];
    if (isKnown(name) || found.has(name)) continue;
    found.set(name, { name, guess: 'item' });
  }

  return [...found.values()];
}

export { WATER_WORDS };
