import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { isProjectPackage } from '../src/shared/package.js';

let db: Db;
let projectId: string;
let sceneId: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-pkg-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  const made = repo.createProject(db, { title: '打包测试' }, SCHEMA_VERSION);
  projectId = made.project.id;
  sceneId = made.scene.id;
});

/** 造一本"什么都有"的书：正文、轮次、要点、设定、记忆、MOD、存档 */
function seedBook() {
  const turn = repo.createTurn(db, {
    sceneId,
    mode: 'brief',
    input: '他推门进去，问起那把剑',
    strength: 'balanced',
    segments: 1,
    targetWords: 800,
    briefBlockId: null,
    model: null,
    params: null,
  });
  const brief = repo.appendBlock(db, { sceneId, role: 'user', kind: 'brief', text: turn.input, turnId: turn.id });
  db.run('UPDATE turns SET briefBlockId = ? WHERE id = ?', brief.id, turn.id);
  repo.replaceBeats(db, turn.id, [
    { id: 'b1', idx: 0, text: '他开口问剑', kind: 'action', must: true, landed: 'ok' },
    { id: 'b2', idx: 1, text: '师父不答', kind: 'action', must: false, landed: 'unknown' },
  ] as never);
  repo.appendBlock(db, { sceneId, role: 'ai', kind: 'prose', text: '他推开门，雨声涌了进来。', turnId: turn.id });
  repo.setTurnAccepted(db, turn.id, true);

  repo.createLore(db, projectId, {
    kind: 'character',
    title: '师父',
    keys: ['师父'],
    trigger: 'key',
    body: '青崖观住持',
    priority: 5,
    enabled: true,
  });
  repo.addState(db, projectId, { name: '师父', state: '在擦剑', chapterIdx: 0, alive: true });
  repo.createThread(db, projectId, { title: '那把剑', detail: '第 3 章要收', openedAt: 0, dueAt: 3 });
  repo.upsertSummary(db, { projectId, sceneId, chapterIdx: 0, text: '他推门进去问剑。', source: 'local' });
  repo.createMod(db, projectId, {
    name: '冷硬',
    prompt: '短句。',
    claims: ['style'],
    params: [{ key: 'w', label: '字数', kind: 'number', value: 100 }],
    presets: { suffix: '不要内心独白' },
    scope: { sceneId },
  });
  repo.createProjectSnapshot(db, projectId, { label: '动大改之前' });
  repo.upsertSetting(db, 'project', projectId, 'writing.prefix', '保持冷硬', false);

  return turn;
}

describe('分享包', () => {
  it('认得出什么是包、什么不是', () => {
    expect(isProjectPackage({ format: 'inkdesk', version: 1, project: {}, volumes: [] })).toBe(true);
    expect(isProjectPackage({ format: 'inkdesk-mod', version: 1 })).toBe(false);
    expect(isProjectPackage(null)).toBe(false);
    expect(isProjectPackage('{"format":"inkdesk"}')).toBe(false);
  });

  it('导出的包带着全部家当', () => {
    seedBook();
    const pkg = repo.exportProjectPackage(db, projectId);
    expect(pkg.format).toBe('inkdesk');
    expect(pkg.project.title).toBe('打包测试');
    expect(pkg.volumes[0].chapters[0].scenes[0].blocks).toHaveLength(2);
    expect(pkg.volumes[0].chapters[0].scenes[0].turns[0].beats).toHaveLength(2);
    expect(pkg.lore).toHaveLength(1);
    expect(pkg.states).toHaveLength(1);
    expect(pkg.threads).toHaveLength(1);
    expect(pkg.summaries).toHaveLength(1);
    expect(pkg.mods).toHaveLength(1);
    expect(pkg.snapshots).toHaveLength(1);
    expect(pkg.settings['writing.prefix']).toBe('保持冷硬');
  });

  it('导入之后是另一本书：内容一样，id 全换了', () => {
    const turn = seedBook();
    const pkg = repo.exportProjectPackage(db, projectId);
    const copy = repo.importProjectPackage(db, pkg);

    expect(copy.id).not.toBe(projectId);
    expect(copy.title).toBe('打包测试');

    const scenes = repo.listChapters(db, copy.id).flatMap((c) => repo.listScenes(db, c.id));
    expect(scenes).toHaveLength(1);
    const blocks = repo.listBlocks(db, scenes[0].id);
    expect(blocks.map((b) => b.text)).toEqual(['他推门进去，问起那把剑', '他推开门，雨声涌了进来。']);
    expect(blocks[1].turnId).not.toBe(turn.id);
    expect(blocks[1].turnId).not.toBeNull();

    const turns = repo.listTurns(db, scenes[0].id);
    expect(turns).toHaveLength(1);
    expect(turns[0].accepted).toBe(true);
    // 概要块跟着轮次一起回来了
    expect(turns[0].briefBlockId).toBe(blocks[0].id);
    expect(repo.listBeats(db, turns[0].id).map((b) => b.text)).toEqual(['他开口问剑', '师父不答']);
  });

  it('设定、记忆、MOD、存档都跟着进来', () => {
    seedBook();
    const copy = repo.importProjectPackage(db, repo.exportProjectPackage(db, projectId));

    expect(repo.listLore(db, copy.id).map((e) => e.title)).toEqual(['师父']);
    expect(repo.listStates(db, copy.id).map((s) => s.state)).toEqual(['在擦剑']);
    expect(repo.listThreads(db, copy.id).map((t) => t.title)).toEqual(['那把剑']);
    expect(repo.listSummaries(db, copy.id).map((s) => s.text)).toEqual(['他推门进去问剑。']);
    expect(repo.listProjectSnapshots(db, copy.id).map((s) => s.label)).toEqual(['动大改之前']);

    const mods = repo.listMods(db, copy.id);
    expect(mods).toHaveLength(1);
    expect(mods[0].name).toBe('冷硬');
    expect(mods[0].presets.suffix).toBe('不要内心独白');
  });

  it('MOD 的作用域跟着场走，不是留着一个对不上的旧 id', () => {
    seedBook();
    const copy = repo.importProjectPackage(db, repo.exportProjectPackage(db, projectId));
    const scene = repo.listChapters(db, copy.id).flatMap((c) => repo.listScenes(db, c.id))[0];
    const mod = repo.listMods(db, copy.id)[0];
    expect(mod.scope.sceneId).toBe(scene.id);
    expect(mod.scope.sceneId).not.toBe(sceneId);
  });

  it('摘要挂到新场次上；场没了就丢掉这一条而不是报错', () => {
    seedBook();
    const pkg = repo.exportProjectPackage(db, projectId);
    pkg.summaries.push({ ...pkg.summaries[0], sceneId: '不存在的场', text: '孤儿摘要' });
    const copy = repo.importProjectPackage(db, pkg);
    expect(repo.listSummaries(db, copy.id).map((s) => s.text)).toEqual(['他推门进去问剑。']);
  });

  it('块的先后看 idx，不看数组顺序：手工把包弄乱也照样还原', () => {
    seedBook();
    const pkg = repo.exportProjectPackage(db, projectId);
    // 手工把包里的顺序弄乱：导入端必须按出现顺序重建
    pkg.volumes[0].chapters[0].scenes[0].blocks.reverse();
    const copy = repo.importProjectPackage(db, pkg);
    const scene = repo.listChapters(db, copy.id).flatMap((c) => repo.listScenes(db, c.id))[0];
    expect(repo.listBlocks(db, scene.id).map((b) => b.text)).toEqual([
      '他推门进去，问起那把剑',
      '他推开门，雨声涌了进来。',
    ]);
  });

  it('只导 inherit 的设置不带：那是"沿用全局"，带到别人机器上没有意义', () => {
    repo.upsertSetting(db, 'project', projectId, 'writing.prefix', '保持冷硬', false);
    repo.upsertSetting(db, 'project', projectId, 'writing.suffix', '不要了', true);
    const pkg = repo.exportProjectPackage(db, projectId);
    expect(pkg.settings['writing.prefix']).toBe('保持冷硬');
    expect('writing.suffix' in pkg.settings).toBe(false);
  });

  it('原书不受影响：导入是新增，不是搬走', () => {
    seedBook();
    const before = repo.listBlocks(db, sceneId).length;
    repo.importProjectPackage(db, repo.exportProjectPackage(db, projectId));
    expect(repo.listBlocks(db, sceneId)).toHaveLength(before);
    expect(repo.listProjectCards(db).filter((p) => p.title === '打包测试')).toHaveLength(2);
  });
});
