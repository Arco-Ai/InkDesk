import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { AttemptLimiter, MIN_PASSWORD, makeLockHash, verifyLockHash } from '../src/server/services/lock.js';

let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'inkdesk-lock-'));
  db = openDb(join(dir, 'inkdesk.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('口令哈希', () => {
  it('同一个口令配同一个盐能验过，配别的盐验不过', () => {
    const a = makeLockHash('laoyecha-2026');
    expect(verifyLockHash('laoyecha-2026', a)).toBe(true);
    expect(verifyLockHash('laoyecha-2027', a)).toBe(false);
    expect(verifyLockHash('laoyecha-2026', null)).toBe(false);
  });

  it('同一个口令两次上锁落出不同的盐与摘要（不会被彩虹表批量命中）', () => {
    const a = makeLockHash('same-password');
    const b = makeLockHash('same-password');
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(verifyLockHash('same-password', b)).toBe(true);
  });

  it('短于下限的口令直接拒绝，而不是悄悄放宽', () => {
    expect(() => makeLockHash('abc')).toThrow();
    expect(() => makeLockHash('abcd')).not.toThrow();
    expect(MIN_PASSWORD).toBe(4);
  });

  it('库里存的摘要被截断/改坏时验不过，而不是抛异常', () => {
    const lock = makeLockHash('good-password');
    expect(verifyLockHash('good-password', { salt: lock.salt, hash: 'deadbeef' })).toBe(false);
    expect(verifyLockHash('good-password', { salt: lock.salt, hash: '不是十六进制' })).toBe(false);
  });
});

describe('次数限制', () => {
  it('错到上限后进入冷却，冷却期内不再让试', () => {
    const lim = new AttemptLimiter();
    for (let i = 0; i < 5; i += 1) {
      expect(lim.waitFor('p1')).toBe(0);
      lim.fail('p1');
    }
    expect(lim.waitFor('p1')).toBeGreaterThan(0);
    // 别的书不受影响：这不是全局锁
    expect(lim.waitFor('p2')).toBe(0);
  });

  it('成功一次就把计数清零，前面错的那几次不算账', () => {
    const lim = new AttemptLimiter();
    for (let i = 0; i < 4; i += 1) lim.fail('p1');
    lim.ok('p1');
    for (let i = 0; i < 4; i += 1) {
      lim.fail('p1');
      expect(lim.waitFor('p1')).toBe(0);
    }
  });
});

describe('作品锁落库', () => {
  it('v4 之后 projects 表真的有那三列', () => {
    const cols = db.all<{ name: string }>('PRAGMA table_info(projects)').map((c) => c.name);
    expect(cols).toContain('locked');
    expect(cols).toContain('lockSalt');
    expect(cols).toContain('lockHash');
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(4);
  });

  it('上锁、读回、解除，一条路走完', () => {
    const { project } = repo.createProject(db, { title: '锁着的书' }, SCHEMA_VERSION);
    expect(repo.getProject(db, project.id)!.locked).toBe(false);
    expect(repo.getLock(db, project.id)).toBeNull();

    repo.setLock(db, project.id, makeLockHash('kaimen-1234'));
    expect(repo.getProject(db, project.id)!.locked).toBe(true);
    const lock = repo.getLock(db, project.id);
    expect(lock).not.toBeNull();
    expect(verifyLockHash('kaimen-1234', lock)).toBe(true);

    repo.clearLock(db, project.id);
    expect(repo.getProject(db, project.id)!.locked).toBe(false);
    expect(repo.getLock(db, project.id)).toBeNull();
  });

  it('上锁不动 updatedAt：锁一本书不该把它顶到「最近编辑」第一位', () => {
    const { project } = repo.createProject(db, { title: '排序' }, SCHEMA_VERSION);
    const before = repo.getProject(db, project.id)!.updatedAt;
    repo.setLock(db, project.id, makeLockHash('bukaishi-11'));
    expect(repo.getProject(db, project.id)!.updatedAt).toBe(before);
  });

  it('只有标志位没有摘要时按没锁处理（否则口令永远验不过，书就打不开了）', () => {
    const { project } = repo.createProject(db, { title: '半把锁' }, SCHEMA_VERSION);
    db.run('UPDATE projects SET locked = 1 WHERE id = ?', project.id);
    expect(repo.getLock(db, project.id)).toBeNull();
  });

  it('书架卡片带 locked，但**不带**盐和摘要', () => {
    const { project } = repo.createProject(db, { title: '不泄漏' }, SCHEMA_VERSION);
    repo.setLock(db, project.id, makeLockHash('bu-xielou-9'));
    const card = repo.listProjectCards(db).find((c) => c.id === project.id)!;
    expect(card.locked).toBe(true);
    expect(Object.keys(card)).not.toContain('lockHash');
    expect(Object.keys(card)).not.toContain('lockSalt');
    // 整份书架 JSON 里也不该出现摘要与盐的原始值
    const lock = repo.getLock(db, project.id)!;
    const json = JSON.stringify(repo.listProjectCards(db));
    expect(json).not.toContain(lock.hash);
    expect(json).not.toContain(lock.salt);
  });
});
