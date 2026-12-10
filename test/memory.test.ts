import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { localSummary, overdueThreads, pickDigest, pickStates, pickThreads } from '../src/core/memory/pick.js';
import { checkHealth, countByLevel } from '../src/core/health/check.js';

let db: Db;
let projectId: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-mem-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  projectId = repo.createProject(db, { title: '记忆测试' }, SCHEMA_VERSION).project.id;
});

/** 一个项目自带的卷与章在第一章；再补一章用来验证"章序号" */
function addChapter(): string {
  const volumes = db.all<{ id: string }>('SELECT id FROM volumes WHERE projectId = ?', projectId);
  const ch = repo.createChapter(db, { volumeId: volumes[0].id, title: '第二章' });
  const scene = repo.createScene(db, { chapterId: ch.id, title: '第二场' });
  return scene.id;
}

describe('摘要抽取', () => {
  it('短文本原样返回，不加省略号', () => {
    expect(localSummary('他推开门，雨声涌进来。')).toBe('他推开门，雨声涌进来。');
  });

  it('长文本保留首句与末两句，中间省略', () => {
    const text = [
      '他推开门，雨声涌进来。',
      '屋内点着一盏油灯，火苗抖了一下。',
      '师父背对着他，正在擦一柄剑。',
      '他把伞靠在门边，问起那把剑。',
      '师父不答，只指了指后山。',
      '他不甘，却没敢再问。',
    ].join('');
    const s = localSummary(text, 60);
    expect(s.startsWith('他推开门')).toBe(true);
    expect(s).toContain('……');
    expect(s.length).toBeLessThanOrEqual(60);
  });

  it('空文本给空串，不生成"……"这种东西', () => {
    expect(localSummary('   ')).toBe('');
  });
});

describe('角色状态时间线', () => {
  it('取 <= 当前章的最近一条，未来的快照不参与', () => {
    repo.addState(db, projectId, { name: '林昭', state: '健全', chapterIdx: 0 });
    repo.addState(db, projectId, { name: '林昭', state: '左臂受伤', chapterIdx: 2 });
    repo.addState(db, projectId, { name: '林昭', state: '断臂', chapterIdx: 9 });

    expect(pickStates(repo.listStates(db, projectId), 1)[0].state).toBe('健全');
    expect(pickStates(repo.listStates(db, projectId), 3)[0].state).toBe('左臂受伤');
    expect(pickStates(repo.listStates(db, projectId), 9)[0].state).toBe('断臂');
  });

  it('死了的人仍留在名单里，并注明第几章死的', () => {
    repo.addState(db, projectId, { name: '老周', state: '重伤', chapterIdx: 0 });
    repo.addState(db, projectId, { name: '老周', state: '伤重不治', chapterIdx: 1, alive: false });
    const [zhou] = pickStates(repo.listStates(db, projectId), 2);
    expect(zhou.state).toContain('已死');
    expect(zhou.state).toContain('第 2 章');
  });

  it('活人排在死人前面：写这一章先要能用的', () => {
    repo.addState(db, projectId, { name: '乙', state: '活着', chapterIdx: 0 });
    repo.addState(db, projectId, { name: '甲', state: '已故', chapterIdx: 0, alive: false });
    expect(pickStates(repo.listStates(db, projectId), 0).map((x) => x.name)).toEqual(['乙', '甲']);
  });
});

describe('滚动摘要与线索', () => {
  it('摘要只取到当前章，正序拼接（远→近），超过上限取最近的', () => {
    for (let i = 0; i < 8; i++) {
      repo.upsertSummary(db, { projectId, sceneId: `s${i}`, chapterIdx: i, text: `第${i}章的事` });
    }
    const d = pickDigest(repo.listSummaries(db, projectId), 5, 3);
    // 界面上是 1 起的章号：chapterIdx 3 显示成"第 4 章"
    expect(d.split('\n')).toEqual(['第 4 章：第3章的事', '第 5 章：第4章的事', '第 6 章：第5章的事']);
  });

  it('同一场景重算摘要会覆写而不是堆历史', () => {
    repo.upsertSummary(db, { projectId, sceneId: 's1', chapterIdx: 0, text: '旧' });
    repo.upsertSummary(db, { projectId, sceneId: 's1', chapterIdx: 0, text: '新' });
    expect(repo.listSummaries(db, projectId)).toHaveLength(1);
    expect(repo.listSummaries(db, projectId)[0].text).toBe('新');
  });

  it('线索只在到期或逾期时进提示词，未到期的不塞', () => {
    const sceneId = addChapter();
    const idx = repo.chapterIdxOfScene(db, sceneId);
    expect(idx).toBe(1);

    repo.createThread(db, projectId, { title: '断水剑的缺口', detail: '他迟早要问', openedAt: 0, dueAt: 5 });
    const due = repo.createThread(db, projectId, { title: '师父的身份', detail: '他一直没说', openedAt: 0, dueAt: 1 });
    repo.createThread(db, projectId, { title: '不限期', openedAt: 0, dueAt: null });

    expect(pickThreads(repo.listThreads(db, projectId), 0)).toHaveLength(0);
    const at1 = pickThreads(repo.listThreads(db, projectId), 1);
    expect(at1).toHaveLength(1);
    expect(at1[0]).toContain('师父的身份');
    expect(at1[0]).toContain('原定第 2 章');

    const at3 = pickThreads(repo.listThreads(db, projectId), 3);
    expect(at3[0]).toContain('已逾期 2 章');

    repo.updateThread(db, due.id, { status: 'resolved' });
    expect(pickThreads(repo.listThreads(db, projectId), 3)).toHaveLength(0);
  });

  it('overdueThreads 只算"过去了还没收"的', () => {
    repo.createThread(db, projectId, { title: '甲', openedAt: 0, dueAt: 1 });
    repo.createThread(db, projectId, { title: '乙', openedAt: 0, dueAt: 9 });
    expect(overdueThreads(repo.listThreads(db, projectId), 2).map((t) => t.title)).toEqual(['甲']);
  });
});

describe('体检', () => {
  it('逾期线索是 1 级：会写出矛盾', () => {
    const t = repo.createThread(db, projectId, { title: '师父的身份', openedAt: 0, dueAt: 0 });
    const issues = checkHealth({
      chapterIdx: 3,
      states: [],
      threads: repo.listThreads(db, projectId),
      summaries: repo.listSummaries(db, projectId),
      lore: [],
    });
    const hit = issues.find((i) => i.kind === 'thread-overdue')!;
    expect(hit.level).toBe(1);
    // dueAt 0（第 1 章收），现在第 4 章 → 逾期 3 章
    expect(hit.title).toContain('逾期 3 章');
    expect(hit.ref).toEqual({ type: 'thread', id: t.id });
  });

  it('状态过期（差 >= 5 章）报 2 级；占位符报 3 级', () => {
    repo.addState(db, projectId, { name: '林昭', state: '断臂', chapterIdx: 0 });
    repo.addState(db, projectId, { name: '师父', state: '待定', chapterIdx: 5 });
    const issues = checkHealth({
      chapterIdx: 5,
      states: repo.listStates(db, projectId),
      threads: [],
      summaries: [],
      lore: [],
    });
    expect(issues.find((i) => i.kind === 'state-stale')!.level).toBe(2);
    expect(issues.find((i) => i.kind === 'state-missing')!.level).toBe(3);
  });

  it('没有摘要、设定重复、设定没正文、没有触发词，各自报出来', () => {
    repo.createLore(db, projectId, { kind: 'character', title: '林昭', keys: ['林昭'], trigger: 'key', body: 'a' });
    repo.createLore(db, projectId, { kind: 'character', title: '林昭', keys: ['阿昭'], trigger: 'key', body: 'b' });
    repo.createLore(db, projectId, { kind: 'place', title: '空条目', keys: ['x'], trigger: 'auto', body: '' });
    repo.createLore(db, projectId, { kind: 'place', title: '没词', keys: [], trigger: 'auto', body: 'y' });

    const issues = checkHealth({
      chapterIdx: 2,
      states: [],
      threads: [],
      summaries: [],
      lore: repo.listLore(db, projectId),
    });
    const kinds = issues.map((i) => i.kind);
    expect(kinds).toContain('digest-empty');
    expect(kinds).toContain('lore-dup');
    expect(kinds).toContain('lore-empty');
    expect(kinds).toContain('lore-no-keys');
  });

  it('给了全书正文才判"孤立条目"', () => {
    repo.createLore(db, projectId, { kind: 'place', title: '废驿站', keys: ['驿站'], trigger: 'key', body: 'y' });
    const base = { chapterIdx: 1, states: [], threads: [], summaries: [], lore: repo.listLore(db, projectId) };
    expect(checkHealth(base).some((i) => i.kind === 'lore-no-hit')).toBe(false);
    expect(checkHealth({ ...base, fullText: '他进了城，没有去驿站。' }).some((i) => i.kind === 'lore-no-hit')).toBe(false);
    expect(checkHealth({ ...base, fullText: '他进了城。' }).some((i) => i.kind === 'lore-no-hit')).toBe(true);
  });

  it('按级别计数，1 级排在最前', () => {
    repo.createThread(db, projectId, { title: '逾期', openedAt: 0, dueAt: 0 });
    repo.createLore(db, projectId, { kind: 'place', title: '没词', keys: [], trigger: 'auto', body: 'y' });
    const issues = checkHealth({
      chapterIdx: 2,
      states: [],
      threads: repo.listThreads(db, projectId),
      summaries: [],
      lore: repo.listLore(db, projectId),
    });
    expect(issues[0].level).toBe(1);
    expect(countByLevel(issues)['1']).toBeGreaterThanOrEqual(1);
  });
});
