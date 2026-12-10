/**
 * 存档：快照的形状与对比。
 *
 * 快照按 **章序号 / 场序号 / 块序号** 定位，不存 id。
 * 因为"拆场重建"会换掉全部 id，而作者理解的"第 2 章第 3 场"不会变。
 * 代价是恢复只能按位置覆盖——这正是我们想要的语义：恢复的是那一段文字，不是那一条记录。
 */
export interface SnapshotBlock {
  role: string;
  kind: string;
  text: string;
  retracted?: boolean;
}

export interface SnapshotScene {
  title: string | null;
  blocks: SnapshotBlock[];
}

export interface SnapshotChapter {
  title: string | null;
  scenes: SnapshotScene[];
}

export interface SnapshotData {
  chapters: SnapshotChapter[];
}

export interface DiffLine {
  kind: 'added' | 'removed' | 'same';
  text: string;
}

export interface SceneDiff {
  chapterIdx: number;
  sceneIdx: number;
  label: string;
  added: number;
  removed: number;
  /** 只看前几处差异，全书 diff 没有阅读价值 */
  lines: DiffLine[];
}

export interface DiffSummary {
  charsAdded: number;
  charsRemoved: number;
  scenes: SceneDiff[];
}

function sceneKey(c: number, s: number): string {
  return `${c}:${s}`;
}

function sceneLabel(sc: SnapshotScene, chapterIdx: number, sceneIdx: number): string {
  const t = sc.title?.trim();
  return `第 ${chapterIdx + 1} 章 · ${t || `场 ${sceneIdx + 1}`}`;
}

function proseOf(sc: SnapshotScene): string {
  return sc.blocks
    .filter((b) => b.kind === 'prose' && !b.retracted)
    .map((b) => b.text)
    .join('\n');
}

/**
 * 行级对比。
 *
 * 不做 LCS：写作场景下"哪几句变了"比"最短编辑脚本"更有用，
 * 而 LCS 在长段落里会把一处改写拆成十几处细碎增删，反而看不清。
 * 这里按行对齐，行数不同就按位置比——够用，且结果读得懂。
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const out: DiffLine[] = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) {
      if (y !== undefined) out.push({ kind: 'same', text: y });
      continue;
    }
    if (x !== undefined) out.push({ kind: 'removed', text: x });
    if (y !== undefined) out.push({ kind: 'added', text: y });
  }
  return out;
}

/** 两版快照的差异：按场汇总字数，再给出每场前几处变更 */
export function diffSnapshot(
  before: SnapshotData,
  after: SnapshotData,
  opts: { linesPerScene?: number } = {},
): DiffSummary {
  const limit = opts.linesPerScene ?? 3;
  const map = new Map<string, SnapshotScene>();
  for (const [ci, ch] of before.chapters.entries()) {
    for (const [si, sc] of ch.scenes.entries()) map.set(sceneKey(ci, si), sc);
  }

  const scenes: SceneDiff[] = [];
  let charsAdded = 0;
  let charsRemoved = 0;

  for (const [ci, ch] of after.chapters.entries()) {
    for (const [si, sc] of ch.scenes.entries()) {
      const prev = map.get(sceneKey(ci, si));
      map.delete(sceneKey(ci, si));
      const beforeText = prev ? proseOf(prev) : '';
      const afterText = proseOf(sc);
      if (beforeText === afterText) continue;

      const lines = diffLines(beforeText, afterText);
      const changed = lines.filter((l) => l.kind !== 'same');
      const added = changed.filter((l) => l.kind === 'added').reduce((n, l) => n + l.text.length, 0);
      const removed = changed.filter((l) => l.kind === 'removed').reduce((n, l) => n + l.text.length, 0);
      charsAdded += added;
      charsRemoved += removed;
      scenes.push({
        chapterIdx: ci,
        sceneIdx: si,
        label: sceneLabel(sc, ci, si),
        added,
        removed,
        lines: changed.slice(0, limit),
      });
    }
  }

  // 只在旧快照里出现的场：整场被删了，也算差异
  for (const [, sc] of map) {
    const text = proseOf(sc);
    if (!text) continue;
    charsRemoved += text.length;
  }

  return { charsAdded, charsRemoved, scenes };
}

/** 快照里已写出的总字数（不算已撤回的块） */
export function snapshotChars(data: SnapshotData): { chars: number; blocks: number } {
  let chars = 0;
  let blocks = 0;
  for (const ch of data.chapters) {
    for (const sc of ch.scenes) {
      for (const b of sc.blocks) {
        if (b.kind !== 'prose' || b.retracted) continue;
        blocks += 1;
        chars += b.text.replace(/\s/g, '').length;
      }
    }
  }
  return { chars, blocks };
}

/** 默认标签：`第 2 章 · 第 3 场 之后` 这种说不清，所以用"到哪一章、多少字" */
export function defaultSnapshotLabel(data: SnapshotData, chars: number): string {
  const chapters = data.chapters.length;
  return `${chapters} 章 · ${chars.toLocaleString()} 字`;
}
