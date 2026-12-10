import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { resolveSettings } from '../src/shared/settings.js';
import { toPlainText } from '../src/core/export/markdown.js';

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'inkdesk-db-'));
  db = openDb(join(dir, 'inkdesk.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('迁移', () => {
  it('首次建库把版本推到最新', () => {
    const v = db.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
    expect(v).toBe(SCHEMA_VERSION);
  });

  it('重复迁移是空操作（不会重复建表报错）', () => {
    const r = migrate(db, { backupDir: join(dir, 'backups') });
    expect(r.applied).toEqual([]);
  });
});

describe('作品 / 章 / 场景', () => {
  it('新建作品自带一卷一章一场，光标能直接落进去', () => {
    const { project, chapter, scene } = repo.createProject(db, { title: '青崖' }, SCHEMA_VERSION);
    expect(project.title).toBe('青崖');
    expect(repo.listVolumes(db, project.id)).toHaveLength(1);
    expect(repo.listChapters(db, project.id)).toHaveLength(1);
    expect(chapter.title).toBeNull();
    // 章名留空是有意的：导出时标题由序号生成，存"第一章"会变成"第一章 第一章"
    expect(repo.firstSceneOfProject(db, project.id)!.id).toBe(scene.id);
  });

  it('软删后不出现在列表里，但数据还在', () => {
    const { project } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    repo.deleteProject(db, project.id);
    expect(repo.listProjects(db)).toHaveLength(0);
    expect(repo.getProject(db, project.id)).toBeDefined();
  });

  it('场景按 idx 排序', () => {
    const { chapter } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    repo.createScene(db, { chapterId: chapter.id });
    repo.createScene(db, { chapterId: chapter.id });
    expect(repo.listScenes(db, chapter.id).map((s) => s.idx)).toEqual([0, 1, 2]);
  });
});

describe('气泡', () => {
  it('追加时自动续 idx', () => {
    const { scene } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    repo.appendBlock(db, { sceneId: scene.id, role: 'user', kind: 'brief', text: '他推门进去' });
    const b2 = repo.appendBlock(db, { sceneId: scene.id, role: 'ai', kind: 'prose', text: '雨落下来。' });
    expect(b2.idx).toBe(1);
    expect(repo.listBlocks(db, scene.id)).toHaveLength(2);
  });

  it('丢弃候选只是改标记：默认列表里看不到，但捞得回来', () => {
    const { scene } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    const b = repo.appendBlock(db, { sceneId: scene.id, role: 'ai', kind: 'prose', text: '写坏了' });
    repo.setBlockRetracted(db, b.id, true);
    expect(repo.listBlocks(db, scene.id)).toHaveLength(0);
    expect(repo.listBlocks(db, scene.id, { includeRetracted: true })).toHaveLength(1);
  });
});

describe('要点', () => {
  it('整批替换后按 idx 读回，landed 默认 unknown', () => {
    const { scene } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    const turn = repo.createTurn(db, {
      sceneId: scene.id,
      mode: 'brief',
      input: '他推门进去',
      strength: 'balanced',
      segments: 1,
      targetWords: 5000,
      briefBlockId: null,
      model: null,
      params: null,
    });
    repo.replaceBeats(db, turn.id, [
      { id: 'b1', idx: 0, text: '他推门', kind: 'action', must: false },
      { id: 'b2', idx: 1, text: '师父不答', kind: 'action', must: true },
    ]);
    const beats = repo.listBeats(db, turn.id);
    expect(beats.map((b) => b.text)).toEqual(['他推门', '师父不答']);
    expect(beats[1].must).toBe(true);
    expect(beats.every((b) => b.landed === 'unknown')).toBe(true);
  });
});

describe('配置', () => {
  it('存取一圈后能解析出三级结果', () => {
    const { project } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    repo.upsertSetting(db, 'app', '', 'generate.targetWords', 3000, false);
    repo.upsertSetting(db, 'project', project.id, 'generate.strength', 'free', false);
    repo.upsertSetting(db, 'project', project.id, 'page.fontSize', 20, true);
    const rows = repo.listSettings(db, project.id);
    const r = resolveSettings(rows);
    expect(r.values['generate.targetWords']).toBe(3000);
    expect(r.values['generate.strength']).toBe('free');
    // inherit=1 的行不该生效
    expect(r.values['page.fontSize']).toBe(17);
  });
});

describe('版本', () => {
  it('快照后改动，回退能把块整批还原', () => {
    const { scene } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    repo.appendBlock(db, { sceneId: scene.id, role: 'ai', kind: 'prose', text: '原文' });
    const vid = repo.snapshotScene(db, scene.id, '生成前');
    repo.appendBlock(db, { sceneId: scene.id, role: 'ai', kind: 'prose', text: '新增' });
    expect(repo.listBlocks(db, scene.id)).toHaveLength(2);

    repo.restoreVersion(db, vid);
    const after = repo.listBlocks(db, scene.id);
    expect(after).toHaveLength(1);
    expect(after[0].text).toBe('原文');
    expect(repo.listVersions(db, scene.id)[0].count).toBe(1);
  });
});

describe('导出树', () => {
  it('概要不进成稿，正文按章拼好', () => {
    const { project, scene } = repo.createProject(db, { title: '青崖', synopsis: '守观人' }, SCHEMA_VERSION);
    repo.appendBlock(db, { sceneId: scene.id, role: 'user', kind: 'brief', text: '他推门，问剑' });
    repo.appendBlock(db, { sceneId: scene.id, role: 'ai', kind: 'prose', text: '他推开门,雨声涌了进来.' });
    const tree = repo.loadExportProject(db, project.id)!;
    const txt = toPlainText(tree);
    expect(txt).toContain('青崖');
    expect(txt).toContain('他推开门，雨声涌了进来。');
    expect(txt).not.toContain('问剑');
  });
});

describe('用量', () => {
  it('同一轮多次调用能汇总出成本', () => {
    const { project, scene } = repo.createProject(db, { title: 'A' }, SCHEMA_VERSION);
    void project;
    const turn = repo.createTurn(db, {
      sceneId: scene.id,
      mode: 'brief',
      input: 'x',
      strength: 'balanced',
      segments: 1,
      targetWords: 5000,
      briefBlockId: null,
      model: 'deepseek-chat',
      params: null,
    });
    for (let i = 0; i < 3; i++) {
      repo.recordInvocation(db, {
        turnId: turn.id,
        segmentIdx: i,
        ts: Date.now(),
        role: 'draft',
        model: 'deepseek-chat',
        promptTokens: 1000,
        completionTokens: 500,
        cachedTokens: 0,
        cost: 0.01,
        latency: 3000,
        finishReason: 'stop',
        ok: true,
        error: null,
      });
    }
    const sum = repo.sumInvocationForTurn(db, turn.id);
    expect(sum).toEqual({ prompt: 3000, completion: 1500, cost: 0.03 });
  });
});
