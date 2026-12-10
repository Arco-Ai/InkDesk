import type { CharacterState } from '../../shared/types.js';
import type { CharacterStateSnapshot, SceneSummary, StoryThread } from '../../shared/memory.js';

/**
 * 记忆的挑选与摘要，全是纯函数。
 *
 * 挑选逻辑必须可解释：为什么带这一条、为什么不带那条，界面上要能说明白。
 * 所以这里不写"打分排序"这种黑盒，只做三条能一句话讲清的规则。
 */

/** 一句话切句：中文标点 + 换行 */
function sentences(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .split(/(?<=[。！？…\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 本地摘要：首段首句 + 末尾两句。
 *
 * 这不是"AI 摘要"，是没配模型时的兜底，也是每次接受正文时顺手落的一条草稿。
 * 抽首尾的理由：一章的开头决定"在哪、有谁"，结尾决定"发生了什么变化"——
 * 中间的过程在滚动摘要里会被下一章的开头覆盖掉，抽中间不划算。
 */
export function localSummary(text: string, maxChars = 220): string {
  const body = text.trim();
  if (!body) return '';
  if (body.length <= maxChars) return body;

  const paras = body.split(/\n{2,}|\n/).map((p) => p.trim()).filter(Boolean);
  const list = sentences(body);
  const head = list[0] ?? '';
  const tail = list.slice(-2).join('');
  const merged = tail && !head.includes(tail) ? `${head}……${tail}` : head;
  const pick = merged.length > maxChars ? `${merged.slice(0, maxChars - 1)}…` : merged;

  // 段落太多时补一句"这一段里还发生了什么"，否则摘要在长场里会失真
  if (paras.length > 6 && pick.length < maxChars * 0.6) {
    const mid = sentences(paras[Math.floor(paras.length / 2)])[0] ?? '';
    if (mid && !pick.includes(mid)) return `${pick}（中段：${mid.slice(0, 60)}）`;
  }
  return pick;
}

/**
 * 第 N 章的人物状态：每个名字取 chapterIdx <= N 的最近一条。
 *
 * 死了的人也要出现——"他上一章死了"是这一章最需要知道的事，
 * 从名单里悄悄消失比写错更糟。
 */
export function pickStates(states: CharacterStateSnapshot[], chapterIdx: number): CharacterState[] {
  const latest = new Map<string, CharacterStateSnapshot>();
  for (const s of states) {
    if (s.chapterIdx > chapterIdx) continue;
    const cur = latest.get(s.name);
    if (!cur || s.chapterIdx > cur.chapterIdx || (s.chapterIdx === cur.chapterIdx && s.createdAt > cur.createdAt)) {
      latest.set(s.name, s);
    }
  }
  return [...latest.values()]
    .sort((a, b) => Number(b.alive) - Number(a.alive) || a.name.localeCompare(b.name, 'zh'))
    .map((s) => ({
      name: s.name,
      state: s.alive ? s.state : `${s.state}（第 ${s.chapterIdx + 1} 章已死）`,
      chapterIdx: s.chapterIdx,
    }));
}

/**
 * 滚动摘要：取第 N 章及以前的最近几条，按时间正序拼。
 *
 * 正序拼接（而不是倒序）：模型读"很久以前 → 刚刚"的顺序最自然，
 * 倒序会让它把最远的事当成刚发生的。
 */
export function pickDigest(summaries: SceneSummary[], chapterIdx: number, limit = 6): string {
  const list = summaries
    .filter((s) => s.text.trim() && s.chapterIdx <= chapterIdx)
    .sort((a, b) => b.chapterIdx - a.chapterIdx || b.createdAt - a.createdAt)
    .slice(0, limit)
    .reverse();
  return list.map((s) => `第 ${s.chapterIdx + 1} 章：${s.text.trim()}`).join('\n');
}

/**
 * 本章必须处理的线索：到期或逾期的未收线索。
 *
 * 只带到期的不带全部：把所有伏笔每章都塞进去，模型会为了"都照顾到"
 * 把每一条都硬写一句，那比忘了更难看。
 */
export function pickThreads(threads: StoryThread[], chapterIdx: number): string[] {
  return threads
    .filter((t) => t.status === 'open' && t.dueAt !== null && t.dueAt <= chapterIdx)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.openedAt - b.openedAt)
    .map((t) => {
      const late = t.dueAt !== null && t.dueAt < chapterIdx ? `，已逾期 ${chapterIdx - t.dueAt} 章` : '';
      const from = `原定第 ${(t.dueAt ?? 0) + 1} 章收${late}`;
      return t.detail.trim() ? `${t.title}：${t.detail.trim()}（${from}）` : `${t.title}（${from}）`;
    });
}

/** 逾期但还没收的，体检与界面用 */
export function overdueThreads(threads: StoryThread[], chapterIdx: number): StoryThread[] {
  return threads.filter((t) => t.status === 'open' && t.dueAt !== null && t.dueAt < chapterIdx);
}
