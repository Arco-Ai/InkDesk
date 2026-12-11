import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, type App } from '../src/server/app.js';
import { openDb, migrate, snapshotNow } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';

/**
 * 第三轮收口：来源端口、豁免路由的简介、备份的 busy、残缺转义。
 *
 * 都是"上一轮以为已经堵住，实际上还留了一缝"的问题，所以这里全部起真服务
 * 或直接操作真库——纯函数断言证明不了接口真的按预期返回。
 */

/* --------------------------- 端口与残缺转义 --------------------------- */

describe('来源端口必须完全一致', () => {
  let strict: App;
  let dev: App;
  let strictBase: string;
  let devBase: string;

  beforeAll(async () => {
    strict = await startApp({ dataDir: mkdtempSync(join(tmpdir(), 'inkdesk-port-')), port: 0 });
    dev = await startApp({
      dataDir: mkdtempSync(join(tmpdir(), 'inkdesk-devport-')),
      port: 0,
      devVitePort: 5180,
    });
    strictBase = `http://127.0.0.1:${strict.port}`;
    devBase = `http://127.0.0.1:${dev.port}`;
  });
  afterAll(() => {
    strict.close();
    dev.close();
  });

  it('桌面版：本机别的端口也不许调', async () => {
    expect((await fetch(strictBase + '/api/health')).status).toBe(200);
    const other = await fetch(strictBase + '/api/health', {
      headers: { origin: 'http://127.0.0.1:65535' },
    });
    expect(other.status).toBe(403);
    const vite = await fetch(strictBase + '/api/health', {
      headers: { origin: 'http://127.0.0.1:5180' },
    });
    expect(vite.status).toBe(403);
  });

  it('开发版：只额外放行 5180，别的端口照样拒', async () => {
    expect(
      (await fetch(devBase + '/api/health', { headers: { origin: 'http://127.0.0.1:5180' } })).status,
    ).toBe(200);
    expect(
      (await fetch(devBase + '/api/health', { headers: { origin: 'http://127.0.0.1:65535' } })).status,
    ).toBe(403);
  });

  it('残缺的百分号转义返回 400，不是 500', async () => {
    const r = await fetch(devBase + '/api/projects/%E4');
    expect(r.status).toBe(400);
    const body = (await r.json()) as { error: string };
    expect(body.error).toMatch(/残缺的转义/);
  });
});

/* --------------------------- 豁免路由的简介 --------------------------- */

describe('上锁书的简介不从来路不明的出口漏出去', () => {
  let app: App;
  let base: string;
  let id: string;
  const SECRET = '这段简介只有解锁后才该看到';

  beforeAll(async () => {
    app = await startApp({ dataDir: mkdtempSync(join(tmpdir(), 'inkdesk-brief-')), port: 0 });
    base = `http://127.0.0.1:${app.port}`;
    const j = async (p: string, init?: RequestInit) =>
      (
        await fetch(base + p, {
          ...init,
          headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
        })
      ).json() as Promise<Record<string, any>>;

    const made = await j('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: '上锁的那本', synopsis: SECRET }),
    });
    id = made.project.id;
    // 先确认前提：没锁的时候接口照给简介
    const open = await j(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify({ favorite: true }) });
    expect(open.project.synopsis).toBe(SECRET);

    await j(`/api/projects/${id}/lock`, { method: 'POST', body: JSON.stringify({ password: '1234' }) });
  });
  afterAll(() => app.close());

  const patch = async (body: unknown) =>
    (
      await fetch(`${base}/api/projects/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json() as Promise<{ project: { synopsis: string } }>;

  it('收藏 / 取消收藏返回的作品信息里没有简介', async () => {
    expect((await patch({ favorite: false })).project.synopsis).toBe('');
    expect((await patch({ favorite: true })).project.synopsis).toBe('');
  });

  it('上锁那一刻返回的作品信息里也没有简介', async () => {
    const made = await fetch(`${base}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '第二本', synopsis: SECRET }),
    });
    const { project } = (await made.json()) as { project: { id: string } };
    const locked = await fetch(`${base}/api/projects/${project.id}/lock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: '1234' }),
    });
    const out = (await locked.json()) as { project: { synopsis: string } };
    expect(out.project.synopsis).toBe('');
  });

  it('回收站恢复上锁的书，返回值里也没有简介', async () => {
    const unlocked = await fetch(`${base}/api/projects/${id}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: '1234' }),
    });
    const { token } = (await unlocked.json()) as { token: string };
    const deleted = await fetch(`${base}/api/projects/${id}`, {
      method: 'DELETE',
      headers: { 'x-unlock': token },
    });
    expect(deleted.status).toBe(200);

    const restored = await fetch(`${base}/api/trash/${id}/restore`, { method: 'POST' });
    expect(restored.status).toBe(200);
    const out = (await restored.json()) as { project: { synopsis: string } };
    expect(out.project.synopsis).toBe('');
  });
});

/* ------------------------------ 备份的 busy ------------------------------ */

describe('WAL 合并失败就不做备份', () => {
  it('有别的连接占着日志：退出快照直接抛，不写半截文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-busy-'));
    const db = openDb(join(dir, 'inkdesk.db'));
    db.sql.exec('PRAGMA busy_timeout = 50'); // 别让 busy 等满默认的 5 秒
    migrate(db, { backupDir: join(dir, 'backups') });
    repo.createProject(db, { title: '刚写的书' }, SCHEMA_VERSION);

    const other = openDb(join(dir, 'inkdesk.db'));
    other.sql.exec('BEGIN');
    other.get('SELECT COUNT(*) AS n FROM projects');
    try {
      expect(() => snapshotNow(db, join(dir, 'backups'), 'test')).toThrow(/WAL 合并失败/);
      expect(readdirSync(join(dir, 'backups')).filter((f) => f.includes('-test.db'))).toEqual([]);
    } finally {
      other.sql.exec('ROLLBACK');
      other.close();
      db.close();
    }
  });

  it('迁移前快照同理：合并不成就不动表结构', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-busy2-'));
    const db = openDb(join(dir, 'inkdesk.db'));
    db.sql.exec('PRAGMA busy_timeout = 50');
    migrate(db, { backupDir: join(dir, 'backups') });
    // 造一个"还差 v9 没迁"的状态
    db.sql.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
    const before = existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')).length : 0;

    const other = openDb(join(dir, 'inkdesk.db'));
    other.sql.exec('BEGIN');
    other.get('SELECT COUNT(*) AS n FROM projects');
    try {
      expect(() => migrate(db, { backupDir: join(dir, 'backups') })).toThrow(/WAL 合并失败/);
      expect(existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')).length : 0).toBe(before);
    } finally {
      other.sql.exec('ROLLBACK');
      other.close();
      db.close();
    }
  });
});
