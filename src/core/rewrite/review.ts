/**
 * 章级审稿。
 *
 * 审稿只做一件事：**指出这一章里会在几十章之后变成问题的地方**，
 * 和体检同一套三级口径——
 *   1 会写出矛盾（前后不一致、人物行为对不上）
 *   2 会漏东西（该收没收、该交代没交代）
 *   3 只是浪费（重复、水词、段落过长）
 *
 * 每条问题都要带「原文引用」：没有引用的意见没法验证，
 * 用户只会觉得"它在教我写小说"。
 */

export interface ReviewBlock {
  id: string;
  text: string;
}

export interface ReviewIssue {
  id: string;
  level: 1 | 2 | 3;
  kind: 'contradiction' | 'missing' | 'repetition' | 'padding' | 'other';
  /** 原文引用：界面上要能定位到是哪一句 */
  quote: string;
  comment: string;
  /** 能定位到块就带上，「按建议改」才有落点 */
  blockId: string | null;
  /** 给改稿用的一句话要求 */
  instruction: string;
}

export const REVIEW_KIND_LABEL: Record<ReviewIssue['kind'], string> = {
  contradiction: '前后矛盾',
  missing: '该交代的没交代',
  repetition: '重复',
  padding: '水分',
  other: '其他',
};

export function buildReviewPrompt(input: { title: string; blocks: ReviewBlock[] }): { system: string; user: string } {
  const system = [
    '你是小说审稿人。只输出 JSON 数组，不要任何多余文字。',
    '每个元素：{"level":1|2|3,"kind":"contradiction|missing|repetition|padding|other","quote":"原文里的一小段（必须逐字来自正文）","comment":"为什么是问题","instruction":"怎么改的一句话要求"}',
    'level：1 会写出矛盾；2 会漏东西；3 只是浪费。',
    '最多 8 条。没有问题就输出 []。',
    '禁止：泛泛而谈（"节奏可以更好"）、没有原文引用的意见、替作者改写整段。',
  ].join('\n');

  const body = input.blocks.map((b, i) => `〔${i + 1}〕${b.text.trim()}`).join('\n\n');
  return { system, user: `【章节】${input.title}\n\n【正文】\n${body}` };
}

const KINDS: ReviewIssue['kind'][] = ['contradiction', 'missing', 'repetition', 'padding', 'other'];

function asIssue(raw: unknown, i: number, blocks: ReviewBlock[]): ReviewIssue | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const quote = String(o.quote ?? '').trim();
  const comment = String(o.comment ?? '').trim();
  if (!quote && !comment) return null;
  const level = Number(o.level);
  const kind = KINDS.includes(o.kind as ReviewIssue['kind']) ? (o.kind as ReviewIssue['kind']) : 'other';
  return {
    id: `rv-${i}`,
    level: level === 1 || level === 2 || level === 3 ? level : 3,
    kind,
    quote,
    comment,
    blockId: findBlock(blocks, quote),
    instruction: String(o.instruction ?? '').trim() || comment,
  };
}

/** 引用能在正文里找到，才算"能定位" */
function findBlock(blocks: ReviewBlock[], quote: string): string | null {
  if (!quote) return null;
  const needle = quote.slice(0, 24);
  for (const b of blocks) if (b.text.includes(needle)) return b.id;
  return null;
}

/**
 * 解析审稿结果。
 *
 * 两条路：先当 JSON 数组解；解不动就按「1. [级别] 引用 —— 意见」这种排版解。
 * 模型很爱把 JSON 包在代码块里，也爱在前后加一句"好的，以下是……"，
 * 所以先剥壳再解。
 */
export function parseReview(raw: string, blocks: ReviewBlock[]): ReviewIssue[] {
  const text = (raw ?? '').trim();
  if (!text) return [];

  const stripped = text
    .replace(/^```[\w-]*\n?/, '')
    .replace(/\n?```$/, '')
    .trim();

  const start = stripped.indexOf('[');
  const end = stripped.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const arr = JSON.parse(stripped.slice(start, end + 1)) as unknown[];
      const out = arr.map((x, i) => asIssue(x, i, blocks)).filter((x): x is ReviewIssue => !!x);
      if (out.length) return out.slice(0, 8);
    } catch {
      /* 落到下面的排版解析 */
    }
  }

  const out: ReviewIssue[] = [];
  const re = /^\s*\d+[.、)]\s*(?:\[(\d)\]|(\d)级?)?\s*(.+)$/;
  for (const line of stripped.split('\n')) {
    const m = line.match(re);
    if (!m) continue;
    const level = Number(m[1] ?? m[2] ?? 3);
    const body = m[3].trim();
    const [quote, comment] = body.split(/\s*[—-]{1,2}\s*/);
    out.push({
      id: `rv-${out.length}`,
      level: level === 1 || level === 2 ? level : 3,
      kind: 'other',
      quote: (quote ?? '').replace(/^[「“"]|[」”"]$/g, '').trim(),
      comment: (comment ?? quote ?? '').trim(),
      blockId: findBlock(blocks, (quote ?? '').trim()),
      instruction: (comment ?? quote ?? '').trim(),
    });
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * 没有模型时的本地审稿。
 *
 * 只查三类"不需要理解就能查"的问题，并明说这是兜底——
 * 假装审过稿比没审更糟。
 */
export function localReview(blocks: ReviewBlock[]): ReviewIssue[] {
  const issues: ReviewIssue[] = [];
  const seen = new Map<string, ReviewBlock>();

  for (const b of blocks) {
    const text = b.text.trim();
    if (!text) continue;

    if (text.length > 400) {
      issues.push({
        id: `rv-long-${b.id}`,
        level: 3,
        kind: 'padding',
        quote: text.slice(0, 24),
        comment: `这一段 ${text.length} 字，一口气读不完，容易被跳读`,
        blockId: b.id,
        instruction: '把这一段拆成两三段，或压掉一半',
      });
    }

    for (const s of text.match(/[^。！？!?]+[。！？!?]/g) ?? []) {
      const key = s.trim();
      if (key.length < 8) continue;
      const prev = seen.get(key);
      if (prev && prev.id !== b.id) {
        issues.push({
          id: `rv-dup-${b.id}-${issues.length}`,
          level: 3,
          kind: 'repetition',
          quote: key,
          comment: '这一句在前面出现过，像是复制粘贴留下的',
          blockId: b.id,
          instruction: '删掉重复的这一句，或换一种说法',
        });
      } else {
        seen.set(key, b);
      }
    }
  }

  return issues.slice(0, 8);
}
