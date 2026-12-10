import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import {
  defaultSnapshotLabel,
  diffLines,
  diffSnapshot,
  snapshotChars,
  type SnapshotData,
} from '../src/core/archive/snapshot.js';

let db: Db;
let projectId: string;
let sceneId: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-arch-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  const made = repo.createProject(db, { title: '存档测试' }, SCHEMA_VERSION);
  projectId = made.project.id;
  sceneId = made.scene.id;
});

/** 往当前场写一段正文 */
function prose(text: string): string {
  return repo.appendBlock(db, { sceneId, role: 'ai', kind: 'prose', text }).id;
}

function scene(title: string | null, ...texts: string[]): SnapshotData['chapters'][number]['scenes'][number] {
  return { title, blocks: texts.map((t) => ({ role: 'assistant', kind: 'prose', text: t })) };
}

function snap(...chapters: { title: string | null; scenes: ReturnType<typeof scene>[] }[]): SnapshotData {
  return { chapters };
}

describe('行级对比', () => {
  it('一模一样时全是 same，没有增删', () => {
    const lines = diffLines('他推开门。\n雨声涌进来。', '他推开门。\n雨声涌进来。');
    expect(lines.every((l) => l.kind === 'same')).toBe(true);
    expect(lines).toHaveLength(2);
  });

  it('改一句 = 一处 removed + 一处 added，而不是整段重写', () => {
    const lines = diffLines('他推开门。\n雨声涌进来。', '他推开门。\n雨停了。');
    expect(lines.map((l) => l.kind)).toEqual(['same', 'removed', 'added']);
    expect(lines[1].text).toBe('雨声涌进来。');
    expect(lines[2].text).toBe('雨停了。');
  });

  it('后面多写一段 = 只有 added', () => {
    const lines = diffLines('他推开门。', '他推开门。\n师父在擦剑。');
    expect(lines.filter((l) => l.kind === 'removed')).toHaveLength(0);
    expect(lines.filter((l) => l.kind === 'added')).toHaveLength(1);
  });

  it('删掉一段 = 只有 removed', () => {
    const lines = diffLines('他推开门。\n师父在擦剑。', '他推开门。');
    expect(lines.filter((l) => l.kind === 'added')).toHaveLength(0);
    expect(lines.filter((l) => l.kind === 'removed')[0].text).toBe('师父在擦剑。');
  });
});

describe('快照对比', () => {
  it('一字未改时没有差异场', () => {
    const a = snap({ title: '卷一', scenes: [scene('开场', '他推开门。')] });
    const d = diffSnapshot(a, a);
    expect(d.scenes).toHaveLength(0);
    expect(d.charsAdded).toBe(0);
    expect(d.charsRemoved).toBe(0);
  });

  it('多写一段：按场汇总字数，label 带章序号', () => {
    const before = snap({ title: '卷一', scenes: [scene('开场', '他推开门。')] });
    const after = snap({ title: '卷一', scenes: [scene('开场', '他推开门。\n师父在擦剑。')] });
    const d = diffSnapshot(before, after);
    expect(d.scenes).toHaveLength(1);
    expect(d.scenes[0].label).toBe('第 1 章 · 开场');
    expect(d.charsAdded).toBe('师父在擦剑。'.length);
    expect(d.charsRemoved).toBe(0);
  });

  it('一场被整场删掉，字数也算进「少了」', () => {
    const before = snap({
      title: '卷一',
      scenes: [scene('开场', '他推开门。'), scene('第二场', '师父在擦剑。')],
    });
    const after = snap({ title: '卷一', scenes: [scene('开场', '他推开门。')] });
    const d = diffSnapshot(before, after);
    expect(d.charsRemoved).toBe('师父在擦剑。'.length);
    // 被删的那场不在新快照里，所以不出现在差异列表里——只在总数上体现
    expect(d.scenes).toHaveLength(0);
  });

  it('每场只给前几条变更：几十处改写不该铺满一屏', () => {
    const before = snap({ title: '卷一', scenes: [scene('开场', ...Array(10).fill('旧句。'))] });
    const after = snap({ title: '卷一', scenes: [scene('开场', ...Array(10).fill('新句。'))] });
    const d = diffSnapshot(before, after);
    expect(d.scenes[0].lines).toHaveLength(3);
    const loose = diffSnapshot(before, after, { linesPerScene: 5 });
    expect(loose.scenes[0].lines).toHaveLength(5);
  });

  it('撤回的块不算正文，也不进对比', () => {
    const a: SnapshotData = {
      chapters: [
        {
          title: '卷一',
          scenes: [
            {
              title: '开场',
              blocks: [
                { role: 'assistant', kind: 'prose', text: '他推开门。' },
                { role: 'assistant', kind: 'prose', text: '这句不要了。', retracted: true },
              ],
            },
          ],
        },
      ],
    };
    expect(snapshotChars(a).chars).toBe('他推开门。'.length);
    expect(snapshotChars(a).blocks).toBe(1);
    expect(diffSnapshot(a, a).charsAdded).toBe(0);
  });

  it('字数不含空白，块数只算正文', () => {
    const a: SnapshotData = {
      chapters: [
        {
          title: '卷一',
          scenes: [
            {
              title: null,
              blocks: [
                { role: 'user', kind: 'brief', text: '这里要写一场雨' },
                { role: 'assistant', kind: 'prose', text: '他推开\n门。' },
              ],
            },
          ],
        },
      ],
    };
    // 「他推开\n门。」去掉换行是 5 个字；brief 不算正文块
    expect(snapshotChars(a)).toEqual({ chars: 5, blocks: 1 });
  });

  it('默认标签给「几章 · 多少字」，不假装知道写到第几场', () => {
    const a = snap({ title: '卷一', scenes: [scene('开场', '一二三')] }, { title: '卷二', scenes: [] });
    expect(defaultSnapshotLabel(a, 999)).toBe('2 章 · 999 字');
  });
});

describe('存档落库', () => {
  it('存一份之后能列出来，字数与块数当场算好', () => {
    prose('他推开门，雨声涌了进来。');
    prose('师父背对着他，正在擦一柄剑。');
    const s = repo.createProjectSnapshot(db, projectId);
    expect(s.reason).toBe('manual');
    expect(s.blocks).toBe(2);
    // 「他推开门，雨声涌了进来。」12 字 + 「师父背对着他，正在擦一柄剑。」14 字
    expect(s.chars).toBe(12 + 14);
    expect(repo.listProjectSnapshots(db, projectId).map((x) => x.id)).toEqual([s.id]);
  });

  it('章按「卷序号 → 章序号」排：第二卷的章不会跑到第一卷前面', () => {
    repo.updateChapter(db, repo.listChapters(db, projectId)[0].id, { title: '首章' });
    const v2 = repo.createVolume(db, { projectId, title: '第二卷' });
    repo.createChapter(db, { volumeId: v2.id, title: '次章' });
    const data = repo.projectSnapshotData(db, projectId);
    expect(data.chapters.map((c) => c.title)).toEqual(['首章', '次章']);
  });

  it('恢复把正文退回去：改过的复原、多写的删掉', () => {
    const b1 = prose('他推开门。');
    prose('师父在擦剑。');
    const s = repo.createProjectSnapshot(db, projectId);

    repo.updateBlockText(db, b1, '他推开门，又退了出去。');
    prose('这一段是后加的。');

    const r = repo.restoreProjectSnapshot(db, projectId, s.id);
    expect(r.restored).toBe(1);
    expect(r.removed).toBe(1);
    expect(r.created).toBe(0);

    const now = repo.listBlocks(db, sceneId).map((b) => b.text);
    expect(now).toEqual(['他推开门。', '师父在擦剑。']);
  });

  it('恢复把删掉的那段补回来：turnId 留空，不假装它属于某一轮', () => {
    prose('他推开门。');
    const b2 = prose('师父在擦剑。');
    const s = repo.createProjectSnapshot(db, projectId);
    repo.deleteBlock(db, b2);

    const r = repo.restoreProjectSnapshot(db, projectId, s.id);
    expect(r.created).toBe(1);
    const blocks = repo.listBlocks(db, sceneId);
    expect(blocks).toHaveLength(2);
    expect(blocks[1].text).toBe('师父在擦剑。');
    expect(blocks[1].turnId ?? null).toBeNull();
    // 补出来的块角色必须是 'ai'：写成别的值，后面按 role 分流的逻辑会把它当陌生人
    expect(blocks[1].role).toBe('ai');
  });

  it('撤回的块恢复时一并恢复：快照里它是正文', () => {
    const b1 = prose('他推开门。');
    const s = repo.createProjectSnapshot(db, projectId);
    repo.setBlockRetracted(db, b1, true);
    expect(repo.listBlocks(db, sceneId)).toHaveLength(0);

    const r = repo.restoreProjectSnapshot(db, projectId, s.id);
    expect(r.restored).toBe(1);
    const blocks = repo.listBlocks(db, sceneId);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].retracted).toBe(false);
  });

  it('快照不存在时报错，不会静默当成功', () => {
    expect(() => repo.restoreProjectSnapshot(db, projectId, 'nope')).toThrow('快照不存在');
  });

  it('删快照就真删，列表里不再出现', () => {
    const s = repo.createProjectSnapshot(db, projectId);
    repo.deleteProjectSnapshot(db, s.id);
    expect(repo.listProjectSnapshots(db, projectId)).toHaveLength(0);
    expect(repo.getProjectSnapshot(db, s.id)).toBeNull();
  });

  it('自己填的标签优先，空标签才回落到「几章 · 多少字」', () => {
    const named = repo.createProjectSnapshot(db, projectId, { label: '动大改之前' });
    expect(named.label).toBe('动大改之前');
    const auto = repo.createProjectSnapshot(db, projectId, { label: '   ' });
    expect(auto.label).toContain('章 ·');
  });
});

describe('回收站', () => {
  it('删书只是打标记：书、设定、快照都还在', () => {
    prose('他推开门。');
    repo.createLore(db, projectId, { kind: 'character', title: '师父', body: '青崖观住持' });
    const s = repo.createProjectSnapshot(db, projectId);

    repo.deleteProject(db, projectId);
    expect(repo.listProjectCards(db).map((p) => p.id)).not.toContain(projectId);
    expect(repo.listDeletedProjects(db).map((p) => p.id)).toContain(projectId);
    expect(repo.listLore(db, projectId)).toHaveLength(1);
    expect(repo.getProjectSnapshot(db, s.id)).not.toBeNull();
  });

  it('回收站列表带章数与字数：捞回来之前得看得出删掉之前写了多少', () => {
    prose('他推开门。');
    repo.deleteProject(db, projectId);
    const cards = repo.listDeletedProjectCards(db);
    expect(cards).toHaveLength(1);
    expect(cards[0].chapters).toBe(1);
    expect(cards[0].chars).toBe('他推开门。'.length);
    expect(cards[0].deletedAt).toBeGreaterThan(0);
  });

  it('捞回来之后回到书架，正文一段没少', () => {
    prose('他推开门。');
    repo.deleteProject(db, projectId);
    repo.restoreProject(db, projectId);
    expect(repo.getProject(db, projectId)!.deletedAt).toBeNull();
    expect(repo.listProjectCards(db).map((p) => p.id)).toContain(projectId);
    expect(repo.listBlocks(db, sceneId)).toHaveLength(1);
  });

  it('彻底删除会把子表一起清干净（不指望外键 CASCADE）', () => {
    prose('他推开门。');
    repo.createLore(db, projectId, { kind: 'character', title: '师父', body: '青崖观住持' });
    repo.createProjectSnapshot(db, projectId);
    repo.deleteProject(db, projectId);
    repo.purgeProject(db, projectId);

    expect(repo.getProject(db, projectId)).toBeUndefined();
    expect(repo.listChapters(db, projectId)).toHaveLength(0);
    expect(repo.listLore(db, projectId)).toHaveLength(0);
    expect(db.all('SELECT id FROM blocks WHERE sceneId = ?', sceneId)).toHaveLength(0);
    expect(repo.listProjectSnapshots(db, projectId)).toHaveLength(0);
  });
});
