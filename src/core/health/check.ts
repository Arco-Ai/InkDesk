import type { LoreEntry } from '../../shared/lore.js';
import type { CharacterStateSnapshot, SceneSummary, StoryThread } from '../../shared/memory.js';
import { pickDigest, pickStates } from '../memory/pick.js';

/**
 * 体检。
 *
 * 只报"能一句话说清、并且能指出该改哪一条"的问题。
 * 不报"文风偏弱""节奏拖沓"这类——那是审稿（M4）的事，
 * 体检的职责是防止数据层的错在几十章之后才炸。
 *
 * 三级：1 = 会写出矛盾；2 = 会漏东西；3 = 只是浪费 token。
 */
export type IssueLevel = 1 | 2 | 3;

export interface HealthIssue {
  level: IssueLevel;
  /** 稳定标识，界面据它决定点进去看哪 */
  kind:
    | 'thread-overdue'
    | 'state-stale'
    | 'state-missing'
    | 'digest-empty'
    | 'lore-no-hit'
    | 'lore-empty'
    | 'lore-no-keys'
    | 'lore-dup';
  title: string;
  detail: string;
  /** 建议动作，直接给按钮文字 */
  fix?: string;
  /** 指向哪一条数据 */
  ref?: { type: 'thread' | 'state' | 'summary' | 'lore'; id: string };
}

export interface HealthInput {
  chapterIdx: number;
  states: CharacterStateSnapshot[];
  threads: StoryThread[];
  summaries: SceneSummary[];
  lore: LoreEntry[];
  /** 只用于 lore-no-hit 的判定：全书的正文（不给就跳过这项） */
  fullText?: string;
}

const PLACEHOLDER_STATE = /^(待定|未知|空|无|暂无|todo|tbd)$/i;

export function checkHealth(input: HealthInput): HealthIssue[] {
  const out: HealthIssue[] = [];
  const { chapterIdx } = input;

  /* 线索：埋了不收，是长篇最常见也最伤读者的错 */
  for (const t of input.threads) {
    if (t.status !== 'open' || t.dueAt === null) continue;
    if (t.dueAt < chapterIdx) {
      out.push({
        level: 1,
        kind: 'thread-overdue',
        title: `线索「${t.title}」逾期 ${chapterIdx - t.dueAt} 章`,
        detail: `原定第 ${t.dueAt + 1} 章收，现在已经到第 ${chapterIdx + 1} 章。要么这一章收掉，要么把到期章往后改。`,
        fix: '标记为已收',
        ref: { type: 'thread', id: t.id },
      });
    }
  }

  /* 角色状态：过期与占位 */
  const current = pickStates(input.states, chapterIdx);
  for (const c of current) {
    const snap = input.states
      .filter((s) => s.name === c.name && s.chapterIdx <= chapterIdx)
      .sort((a, b) => b.chapterIdx - a.chapterIdx)[0];
    if (!snap) continue;
    if (chapterIdx - snap.chapterIdx >= 5) {
      out.push({
        level: 2,
        kind: 'state-stale',
        title: `「${c.name}」的状态还停在第 ${snap.chapterIdx + 1} 章`,
        detail: `已经过去 ${chapterIdx - snap.chapterIdx} 章。状态不更新，模型会按老样子写他。`,
        fix: '补一条状态',
        ref: { type: 'state', id: snap.id },
      });
    }
    if (PLACEHOLDER_STATE.test(snap.state.trim())) {
      out.push({
        level: 3,
        kind: 'state-missing',
        title: `「${c.name}」的状态是占位符「${snap.state.trim()}」`,
        detail: '占位符会原样送进提示词，模型会以为这个人"还没有设定"。',
        ref: { type: 'state', id: snap.id },
      });
    }
  }

  /* 摘要：这一章之前有内容但没摘要，滚动记忆就断了 */
  const digest = pickDigest(input.summaries, chapterIdx);
  if (!digest && chapterIdx > 0) {
    out.push({
      level: 2,
      kind: 'digest-empty',
      title: '还没有任何摘要',
      detail: '写第 2 章以后，模型看不到第 1 章发生了什么。接受一轮正文就会自动落一条本地摘要，也可以手动重算。',
    });
  }
  /* 设定：空、无触发词、重复 */
  const seen = new Map<string, LoreEntry>();
  for (const e of input.lore) {
    if (!e.body.trim()) {
      out.push({
        level: 2,
        kind: 'lore-empty',
        title: `设定「${e.title}」没有正文`,
        detail: '它会被带进去，但只带一个标题，等于占着位置不给信息。',
        fix: '补正文',
        ref: { type: 'lore', id: e.id },
      });
    }
    if (e.enabled && e.trigger !== 'always' && !e.keys.length) {
      out.push({
        level: 2,
        kind: 'lore-no-keys',
        title: `设定「${e.title}」没有触发词`,
        detail: '它是关键词/检索档，没有触发词就永远不会命中。',
        fix: '加触发词',
        ref: { type: 'lore', id: e.id },
      });
    }
    const dupKey = `${e.kind}::${e.title.trim()}`;
    const prev = seen.get(dupKey);
    if (prev) {
      out.push({
        level: 1,
        kind: 'lore-dup',
        title: `「${e.title}」建了两条`,
        detail: '同一分类下同名条目会同时被带进去，模型可能各写一半，前后矛盾。',
        ref: { type: 'lore', id: e.id },
      });
    } else {
      seen.set(dupKey, e);
    }
  }

  /* 孤立条目：全书都没命中过。要全书正文，没给就跳过 */
  if (input.fullText && input.fullText.trim()) {
    const text = input.fullText.toLowerCase();
    for (const e of input.lore) {
      if (!e.enabled || !e.keys.length) continue;
      const hit = e.keys.some((k) => k && text.includes(k.toLowerCase()));
      if (!hit) {
        out.push({
          level: 3,
          kind: 'lore-no-hit',
          title: `设定「${e.title}」在全书里一次都没命中`,
          detail: `触发词：${e.keys.join('、')}。要么它是多余的，要么触发词写得和正文里的说法不一样（比如正文叫"阿昭"，触发词写"林昭"）。`,
          ref: { type: 'lore', id: e.id },
        });
      }
    }
  }

  return out.sort((a, b) => a.level - b.level || a.title.localeCompare(b.title, 'zh'));
}

export function countByLevel(issues: HealthIssue[]): Record<IssueLevel, number> {
  return issues.reduce(
    (acc, i) => {
      acc[i.level] += 1;
      return acc;
    },
    { 1: 0, 2: 0, 3: 0 } as Record<IssueLevel, number>,
  );
}
