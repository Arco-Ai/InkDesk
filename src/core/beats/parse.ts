import type { Beat } from '../../shared/types.js';

export type BeatKind = 'action' | 'dialog' | 'info' | 'emotion';

export interface BeatDraft {
  text: string;
  kind: BeatKind;
  must: boolean;
}

export interface ParsePrompt {
  system: string;
  user: string;
}

export const MAX_BEATS = 8;
export const MIN_BEATS = 1;
/** 一条要点超过这个长度就不是要点了，是段落 */
export const MAX_BEAT_CHARS = 40;

const KIND_SET = new Set<BeatKind>(['action', 'dialog', 'info', 'emotion']);

/**
 * 解析概要的提示词。
 *
 * 这一步看起来多此一举，但它是整个产品里性价比最高的一次调用：
 * 二三百 token 就能在生成前拦住"它理解反了"。事后核对只能发现"漏了"，
 * 发现不了"理解反了"——等五千字写完再发现方向错了，只能重写。
 */
export function buildBeatParsePrompt(
  brief: string,
  opts: { max?: number; mode?: 'brief' | 'prose' } = {},
): ParsePrompt {
  const max = Math.min(MAX_BEATS, Math.max(MIN_BEATS, opts.max ?? 6));
  const system = [
    '你是小说写作的助编。任务：把作者的一段意图拆成可核对的要点。',
    '只输出 JSON，不要解释，不要 Markdown 代码块。',
    '',
    `输出格式：{"beats":[{"text":"一条要点","kind":"action|dialog|info|emotion","must":false}]}`,
    '',
    '规则：',
    `1. 拆成 ${MIN_BEATS}–${max} 条，按事件发生的顺序排列。`,
    `2. 每条不超过 ${MAX_BEAT_CHARS} 字，是一个"可被核对是否写到"的事实。`,
    '3. 不要把情绪形容词单独成条（"他很愤怒"），要绑到动作上（"他攥紧拳头没说话"）。',
    '4. 作者没写的事不要补。你只做拆分，不做创作。',
    '5. 作者明确强调、不能省的，标 "must": true。',
  ].join('\n');

  const user =
    opts.mode === 'prose'
      ? `作者已经写好一段正文，后面要接着写。请把"接下来要发生什么"拆成要点；\n如果这段正文本身没有交代后续，就输出空数组 {"beats":[]}。\n\n"""\n${brief.trim()}\n"""`
      : `作者的概要：\n"""\n${brief.trim()}\n"""`;

  return { system, user };
}

/** 从模型输出里挖出 JSON：容忍 ```json 围栏、前后寒暄、多余句子 */
function extractJson(raw: string): unknown {
  const text = raw.replace(/```json/gi, '```').trim();
  const fenced = text.match(/```([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(body);
  } catch {
    /* 继续尝试截取 */
  }
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch {
      /* 放弃 */
    }
  }
  return null;
}

/** 去掉行首的编号、项目符号、直引号——模型很爱加。
 *  注意不剥「」：那是中文对白的标记，剥掉之后"这条是不是对白"就判不出来了。 */
function stripBullet(s: string): string {
  return s
    .replace(/^\s*(?:[-*·]|\d+[.、)]|[（(]\d+[)）])\s*/, '')
    .replace(/^["']/, '')
    .replace(/["']$/, '')
    .trim();
}

function normalizeLine(s: string): string {
  return s.replace(/\s+/g, '').replace(/[。；;]+$/, '');
}

/**
 * 解析结果规整。
 *
 * 三件事必须做，否则要点表会脏：
 * ① 去重（模型常把同一条换个说法写两遍）
 * ② 截长（超过 40 字的不是要点，是段落，留着会让核对永远失败）
 * ③ 兜底（JSON 解析失败时按行切，别让整个功能因为一个逗号挂掉）
 */
export function parseBeats(raw: string, max = MAX_BEATS): { beats: BeatDraft[]; issues: string[] } {
  const issues: string[] = [];

  const json = extractJson(raw);
  const rawItems: { text: string; kind?: unknown; must?: unknown }[] = [];

  if (json && typeof json === 'object' && Array.isArray((json as { beats?: unknown }).beats)) {
    for (const item of (json as { beats: unknown[] }).beats) {
      if (typeof item === 'string') {
        rawItems.push({ text: item });
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const text = typeof o.text === 'string' ? o.text : typeof o.beat === 'string' ? o.beat : '';
      if (!text.trim()) continue;
      rawItems.push({ text, kind: o.kind, must: o.must });
    }
  } else {
    issues.push('模型没给出合法 JSON，已按行切分');
    for (const line of raw.split(/\n+/)) rawItems.push({ text: line });
  }

  const out: BeatDraft[] = [];
  const seen = new Set<string>();
  for (const it of rawItems) {
    let text = stripBullet(it.text);
    if (!text) continue;
    if (Array.from(text).length > MAX_BEAT_CHARS) {
      const cut = Array.from(text).slice(0, MAX_BEAT_CHARS).join('');
      issues.push(`要点过长已截断：「${cut}…」`);
      text = cut;
    }
    if (Array.from(text).length < 2) continue;

    const key = normalizeLine(text);
    if (seen.has(key)) {
      issues.push(`重复要点已合并：${text}`);
      continue;
    }
    seen.add(key);

    const kind: BeatKind =
      typeof it.kind === 'string' && KIND_SET.has(it.kind as BeatKind)
        ? (it.kind as BeatKind)
        : guessKind(text);

    out.push({ text, kind, must: it.must === true || it.must === 'true' });
  }

  if (out.length > max) {
    issues.push(`要点超过 ${max} 条，已保留前 ${max} 条`);
  }

  return { beats: out.slice(0, max), issues };
}

function guessKind(text: string): BeatKind {
  if (/[「『“"]/.test(text) || /[说问答喊叫]/.test(text)) return 'dialog';
  if (/(想|觉得|知道|发现|记得|意识)/.test(text)) return 'info';
  if (/(怕|怒|疼|难过|笑|哭|急|慌|不甘|心)/.test(text)) return 'emotion';
  return 'action';
}

/** 草稿 → 落库前的 Beat（id/idx 由仓储层给） */
export function toBeats(drafts: BeatDraft[], idFn: () => string): Beat[] {
  return drafts.map((d, i) => ({
    id: idFn(),
    idx: i,
    text: d.text,
    kind: d.kind,
    must: d.must,
    landed: 'unknown' as const,
  }));
}

/**
 * 没接模型时的要点：按行切，再不行按句切。
 *
 * 放在 core 而不是某个路由里：编排（M5）与单轮生成走的是同一条路，
 * 两处各写一份，迟早出现"手动点是一套要点、自动写是另一套"。
 */
export function roughBeats(brief: string): BeatDraft[] {
  const byLine = brief
    .split(/\n+/)
    .map((s) => s.replace(/^\s*(?:[-*·]|\d+[.、)])\s*/, '').trim())
    .filter(Boolean);
  const items = byLine.length > 1 ? byLine : brief.split(/(?<=[。；;])/).map((s) => s.trim()).filter(Boolean);
  return items.slice(0, 6).map((text) => ({ text: text.replace(/[。；;]$/, ''), kind: 'action' as const, must: false }));
}
