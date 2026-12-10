import type { LoreBundle } from '../../shared/types.js';
import type { LoreEntry, LoreHit, LoreSkip } from '../../shared/lore.js';
import { estimateTokens } from '../pipeline/tokens.js';

/**
 * 设定匹配。纯函数，服务端注入与界面命中预览共用同一份——
 * 两套实现一定会漂移，用户在预览里看到 3 条、实际送了 2 条，就再也不信这个面板。
 */

/** auto 档默认取前几条。多了会把上下文吃光，少了等于没建 */
export const DEFAULT_LORE_TOP_K = 6;

/** 送去模型的一行长这样：`- 林昭：三十上下，左眉有旧疤…` */
export function formatEntry(e: LoreEntry): string {
  const body = e.body.trim().replace(/\r\n/g, '\n');
  if (!body) return `- ${e.title}`;
  // 正文里的换行压成「 / 」：多行会让「【设定 · 常驻】」那一段长得像另一个小节
  return `- ${e.title}：${body.replace(/\n+/g, ' / ')}`;
}

/** 命中判断：不区分大小写（中文无影响，英文人名有用） */
function matchedKeysOf(entry: LoreEntry, haystack: string): string[] {
  const text = haystack.toLowerCase();
  return entry.keys.filter((k) => k && text.includes(k.toLowerCase()));
}

export interface LoreMatchResult {
  bundle: LoreBundle;
  hits: LoreHit[];
  skipped: LoreSkip[];
  /** 三个段加起来的估算 token，界面上的预算条用它 */
  tokens: number;
}

export function matchLore(
  entries: LoreEntry[],
  input: { text: string; topK?: number },
): LoreMatchResult {
  const topK = Math.max(1, input.topK ?? DEFAULT_LORE_TOP_K);
  const haystack = input.text ?? '';

  const always: LoreEntry[] = [];
  const keyed: LoreEntry[] = [];
  const auto: { entry: LoreEntry; matched: string[] }[] = [];
  const skipped: LoreSkip[] = [];

  for (const e of entries) {
    if (!e.enabled) {
      skipped.push({ id: e.id, title: e.title, reason: 'disabled' });
      continue;
    }
    if (!e.body.trim() && !e.title.trim()) {
      skipped.push({ id: e.id, title: e.title, reason: 'empty' });
      continue;
    }
    if (e.trigger === 'always') {
      always.push(e);
      continue;
    }
    // always 之外的档没有关键词就永远不会命中，明确说出来
    if (!e.keys.length) {
      skipped.push({ id: e.id, title: e.title, reason: 'no-keys' });
      continue;
    }
    const matched = matchedKeysOf(e, haystack);
    if (!matched.length) {
      skipped.push({ id: e.id, title: e.title, reason: 'no-hit' });
      continue;
    }
    if (e.trigger === 'key') keyed.push(e);
    else auto.push({ entry: e, matched });
  }

  // 排序：命中词数多的优先，其次 priority，最后按更新时间新的在前（稳定且可解释）
  auto.sort(
    (a, b) =>
      b.matched.length - a.matched.length ||
      b.entry.priority - a.entry.priority ||
      b.entry.updatedAt - a.entry.updatedAt,
  );
  const keptAuto = auto.slice(0, topK);
  for (const rest of auto.slice(topK)) {
    skipped.push({ id: rest.entry.id, title: rest.entry.title, reason: 'over-topk' });
  }

  // 常驻与命中都按 priority 排，让"更重要的先出现"这件事在提示词里也成立
  const byPriority = (a: LoreEntry, b: LoreEntry) =>
    b.priority - a.priority || a.createdAt - b.createdAt;
  always.sort(byPriority);
  keyed.sort(byPriority);

  const hits: LoreHit[] = [
    ...always.map((e) => hitOf(e, 'always', [])),
    ...keyed.map((e) => hitOf(e, 'key', matchedKeysOf(e, haystack))),
    ...keptAuto.map((x) => hitOf(x.entry, 'auto', x.matched)),
  ];

  const bundle: LoreBundle = {
    always: always.map(formatEntry),
    keyed: keyed.map(formatEntry),
    auto: keptAuto.map((x) => formatEntry(x.entry)),
  };

  return {
    bundle,
    hits,
    skipped,
    tokens: hits.reduce((sum, h) => sum + h.tokens, 0),
  };
}

function hitOf(e: LoreEntry, reason: LoreHit['reason'], matchedKeys: string[]): LoreHit {
  return {
    id: e.id,
    title: e.title,
    kind: e.kind,
    trigger: e.trigger,
    reason,
    matchedKeys,
    tokens: estimateTokens(formatEntry(e)),
  };
}

/**
 * 拿什么文本去匹配。
 *
 * 只用「上一段正文 + 这一轮的概要 + 要点」——不用全书。
 * 设定是"这一笔要写的东西需要什么背景"，不是"这本书出现过什么"；
 * 拿全书匹配会让所有条目都命中，等于关掉这套机制。
 */
export function matchSource(t: { previousText: string; brief: string; beats: string[] }): string {
  return [t.previousText, t.brief, ...t.beats].filter(Boolean).join('\n');
}
