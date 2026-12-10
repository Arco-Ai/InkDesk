import type { Beat, Landed } from '../../shared/types.js';
import { detectNewEntities, type EntityHit } from '../generate/checks.js';
import { splitSentences } from '../generate/stitch.js';

const STOP_CHARS = new Set(
  Array.from('的了着过是在很就都也还与和把被让给对从向于而而且但所以因为如果这那一个有他她它我你们'),
);
const CJK = /[\u4e00-\u9fa5]/;

function clean(s: string): string {
  return s.replace(/[\s，。、；：！？…—\-「」『』“”"‘’()（）]/g, '');
}

function bigrams(s: string): string[] {
  const chars = Array.from(s);
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) {
    if (CJK.test(chars[i]) && CJK.test(chars[i + 1])) out.push(chars[i] + chars[i + 1]);
  }
  return out;
}

function contentChars(s: string): string[] {
  return Array.from(new Set(Array.from(s).filter((c) => CJK.test(c) && !STOP_CHARS.has(c))));
}

export interface BeatVerdict {
  beatId: string;
  landed: Landed;
  score: number;
  evidence?: string;
}

export interface VerifyResult {
  items: BeatVerdict[];
  summary: { ok: number; suspect: number; unknown: number };
  /** 正文里出现、但设定库没有的名字 */
  newEntities: EntityHit[];
}

/**
 * 单条要点的落地分：双字组覆盖率与实词覆盖率加权。
 *
 * 为什么不用"子串是否出现"：模型会把"他开口问剑"写成"他问起那柄剑"，
 * 子串法直接判缺失，误报率高到用户会关掉这个功能。
 * 为什么不用向量相似：写作里的要点核对要的是"这条信息在不在"，
 * 语义相似会把"他哭了"和"她笑了"判成同一件事。
 */
function scoreBeat(beat: Beat, text: string): { score: number; evidence?: string } {
  const raw = beat.text.trim();
  if (!raw) return { score: 0 };

  // 对白类要点：直接找引号里的原话
  if (beat.kind === 'dialog') {
    const quoted = raw.match(/[「『“"']([^」』”"']+)[」』”"']/);
    const target = (quoted?.[1] ?? raw).replace(/[的说问道：，。]/g, '');
    if (target && text.includes(target)) {
      return { score: 1, evidence: findSentence(text, target) };
    }
  }

  if (raw.length <= 4) {
    const hit = text.includes(raw);
    return { score: hit ? 1 : 0, evidence: hit ? findSentence(text, raw) : undefined };
  }

  const grams = bigrams(clean(raw));
  const chars = contentChars(raw);
  const gramCov = grams.length
    ? grams.filter((g) => text.includes(g)).length / grams.length
    : 0;
  const charCov = chars.length ? chars.filter((c) => text.includes(c)).length / chars.length : 0;
  const score = 0.55 * gramCov + 0.45 * charCov;

  const anchor = chars.find((c) => text.includes(c));
  return { score, evidence: anchor ? findSentence(text, anchor) : undefined };
}

function findSentence(text: string, anchor: string): string | undefined {
  const s = splitSentences(text).find((x) => x.includes(anchor));
  return s ? s.trim().slice(0, 60) : undefined;
}

/**
 * 逐条核对要点是否落地。
 *
 * 三态的意义：
 * - ok：写到了
 * - suspect：沾了一点，但可能只是擦边 → 需要人看一眼（不自动重写）
 * - unknown：基本没写 → 直接问"要不要重跑"
 *
 * must 的要点缺失时上报为 suspect 而不是 unknown：它是不能省的，
 * 用户必须被叫起来看，而不是让它默默消失在 unknown 里。
 */
export function verifyBeats(beats: Beat[], text: string, knownEntities: string[] = []): VerifyResult {
  const items: BeatVerdict[] = beats.map((b) => {
    const { score, evidence } = scoreBeat(b, text);
    let landed: Landed;
    if (score >= 0.55) landed = 'ok';
    else if (score >= 0.3 || b.must) landed = 'suspect';
    else landed = 'unknown';
    return { beatId: b.id, landed, score: Math.round(score * 100) / 100, evidence };
  });

  const summary = { ok: 0, suspect: 0, unknown: 0 };
  for (const i of items) summary[i.landed] += 1;

  return { items, summary, newEntities: detectNewEntities(text, knownEntities) };
}

/** 给界面上那句「要点核对：4 条落地 · 1 条疑似 · 1 条缺失」 */
export function verifySummaryLine(r: VerifyResult): string {
  const parts: string[] = [];
  if (r.summary.ok) parts.push(`${r.summary.ok} 条落地`);
  if (r.summary.suspect) parts.push(`${r.summary.suspect} 条疑似`);
  if (r.summary.unknown) parts.push(`${r.summary.unknown} 条缺失`);
  return parts.length ? `要点核对：${parts.join(' · ')}` : '没有要点可核对';
}

/** 只有"缺失"才值得自动重跑；"疑似"要人来判断 */
export function needRerun(r: VerifyResult, threshold = 0.5): boolean {
  if (!r.items.length) return false;
  return r.summary.unknown / r.items.length >= threshold;
}
