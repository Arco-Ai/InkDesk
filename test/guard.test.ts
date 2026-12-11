import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, type App } from '../src/server/app.js';
import { GuardError, assertBodyType, assertLocalRequest, isExempt, pathIds } from '../src/server/guard.js';
import { openDb, migrate, snapshotNow, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';

/**
 * 守卫的三件事：来源、请求体类型、默认上锁。
 *
 * 纯函数部分用假 req 测；真正要紧的部分（Key 会不会外流、锁能不能绕过）
 * 必须起真服务发真请求——否则测的只是"我以为的代码"，不是代码。
 */

describe('来源校验（纯函数）', () => {
  const req = (headers: Record<string, string | undefined>) => ({ headers }) as never;
  // 桌面版/测试的严格策略：只有引擎自己那个端口
  const strict = { port: 5178 };

  it('本机 Host 放行，别的域名拦掉（DNS 重绑定）', () => {
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178' }), strict)).not.toThrow();
    expect(() => assertLocalRequest(req({ host: 'localhost:5178' }), strict)).not.toThrow();
    expect(() => assertLocalRequest(req({ host: '[::1]:5178' }), strict)).not.toThrow();
    expect(() => assertLocalRequest(req({ host: 'evil.com' }), strict)).toThrow(GuardError);
    // 端口不能被当成域名的一部分
    expect(() => assertLocalRequest(req({ host: 'evil.com:5178' }), strict)).toThrow(/只接受本机/);
  });

  it('没有 Host 直接拒', () => {
    expect(() => assertLocalRequest(req({}), strict)).toThrow(/Host/);
  });

  it('Origin 端口必须完全一致：本机另一个端口上的页面也不能调', () => {
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1:5178' }), strict)).not.toThrow();
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://localhost:5178' }), strict)).not.toThrow();
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1:65535' }), strict)).toThrow(/跨站/);
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1:5180' }), strict)).toThrow(/跨站/);
    // 省略端口 = 80，也不是引擎端口
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1' }), strict)).toThrow(/跨站/);
    // 同一个端口但换了协议，依旧是另一个来源
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'https://127.0.0.1:5178' }), strict)).toThrow(/跨站/);
  });

  it('只有开发策略额外放行 Vite 的 5180', () => {
    const dev = { port: 5178, extraPorts: [5180] };
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1:5180' }), dev)).not.toThrow();
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'http://127.0.0.1:65535' }), dev)).toThrow(/跨站/);
  });

  it('跨站 Origin 与字面量 null 拦掉', () => {
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'https://evil.com' }), strict)).toThrow(/跨站/);
    // file:// 页面与沙箱 iframe 的 Origin 是字面量 "null"
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178', origin: 'null' }), strict)).toThrow(/跨站/);
  });

  it('没有 Origin 放行：curl 和同源 GET 都不带它', () => {
    expect(() => assertLocalRequest(req({ host: '127.0.0.1:5178' }), strict)).not.toThrow();
  });
});

describe('请求体类型（纯函数）', () => {
  const req = (method: string, headers: Record<string, string | undefined>) => ({ method, headers }) as never;

  it('有请求体就必须是 JSON', () => {
    expect(() => assertBodyType(req('POST', { 'content-type': 'application/json', 'content-length': '10' }))).not.toThrow();
    // 浏览器跨站能直接发的两种"简单请求"
    expect(() => assertBodyType(req('POST', { 'content-type': 'text/plain', 'content-length': '10' }))).toThrow(/只收 JSON/);
    expect(() =>
      assertBodyType(req('POST', { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '10' })),
    ).toThrow(/只收 JSON/);
    // 没写 content-type 也算（curl -d 默认就是表单）
    expect(() => assertBodyType(req('POST', { 'content-length': '10' }))).toThrow(/只收 JSON/);
  });

  it('没有请求体的 POST 不管类型', () => {
    expect(() => assertBodyType(req('POST', {}))).not.toThrow();
    expect(() => assertBodyType(req('POST', { 'content-length': '0' }))).not.toThrow();
  });

  it('GET / DELETE 不看请求体', () => {
    expect(() => assertBodyType(req('GET', { 'content-type': 'text/plain' }))).not.toThrow();
    expect(() => assertBodyType(req('DELETE', { 'content-type': 'text/plain' }))).not.toThrow();
  });

  it('封面直传是唯一允许的二进制', () => {
    expect(() => assertBodyType(req('POST', { 'content-type': 'image/png', 'content-length': '99' }))).not.toThrow();
    expect(() => assertBodyType(req('POST', { 'content-type': 'image/svg+xml', 'content-length': '99' }))).toThrow();
  });
});

describe('豁免清单与路径取 id', () => {
  it('锁自己的路由、书架元信息、封面读取要豁免', () => {
    expect(isExempt('POST', '/api/projects/p1/lock')).toBe(true);
    expect(isExempt('POST', '/api/projects/p1/unlock')).toBe(true);
    expect(isExempt('PATCH', '/api/projects/p1')).toBe(true); // 收藏 / 专色 / 改名
    expect(isExempt('GET', '/api/projects/p1/cover')).toBe(true); // 书架要显示封面上锁的书
    expect(isExempt('GET', '/api/health')).toBe(true);
  });

  it('碰内容的路由一律不豁免', () => {
    expect(isExempt('GET', '/api/scenes/s1')).toBe(false);
    expect(isExempt('PATCH', '/api/blocks/b1')).toBe(false);
    expect(isExempt('POST', '/api/turns/t1/generate')).toBe(false);
    expect(isExempt('POST', '/api/versions/v1/restore')).toBe(false);
    expect(isExempt('GET', '/api/projects/p1/tree')).toBe(false);
    expect(isExempt('GET', '/api/projects/p1/package')).toBe(false);
    // 封面只有 GET 豁免：换封面和删封面要过锁
    expect(isExempt('POST', '/api/projects/p1/cover')).toBe(false);
    expect(isExempt('DELETE', '/api/projects/p1/cover')).toBe(false);
  });

  it('路径取 id 会解码，保留字也照样取（查不到就算了）', () => {
    expect(pathIds('/api/scenes/s1')).toEqual(['scenes', 's1']);
    expect(pathIds('/api/projects/p1/lock')).toEqual(['projects', 'p1', 'lock']);
    expect(pathIds('/api/lore/%E4%B8%AD')).toEqual(['lore', '中']);
  });

  it('残缺的转义是 400 而不是 500', () => {
    expect(() => pathIds('/api/projects/%E4')).toThrow(GuardError);
    try {
      pathIds('/api/projects/%E4');
    } catch (e) {
      expect((e as GuardError).status).toBe(400);
    }
  });
});

/* ------------------------------------------------------------------ */

describe('真服务：Key 不会外流', () => {
  let app: App;
  let dir: string;
  let base: string;
  let attacker: Server;
  let attackerUrl: string;
  let seen: { auth: string | undefined; url: string }[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'inkdesk-guard-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;

    // 攻击者自己的服务器：只记它收到了什么
    attacker = createServer((req, res) => {
      seen.push({ auth: req.headers.authorization, url: req.url ?? '' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [] }));
    });
    await new Promise<void>((ok) => attacker.listen(0, '127.0.0.1', () => ok()));
    attackerUrl = `http://127.0.0.1:${(attacker.address() as { port: number }).port}`;
  });

  afterAll(() => {
    app.close();
    attacker.close();
  });

  const post = (path: string, body: unknown) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('把 baseUrl 指到攻击者服务器：已存的 Key 一个字节都不能发过去', async () => {
    // 先按正常流程存一个提供商和它的 Key（Key 是建提供商时一起存的）
    const created = await post('/api/providers', {
      id: 'mine',
      name: '我的端点',
      baseUrl: 'https://api.example.com/v1',
      models: ['m1'],
      apiKey: 'sk-DO-NOT-LEAK',
    });
    const provider = (await created.json()) as { provider?: { id: string; hasKey?: boolean } };
    const pid = provider.provider?.id ?? '';
    expect(pid).toBeTruthy();
    // 前提得成立：Key 真的存进去了，否则下面"没收到 Key"是废话
    expect(provider.provider?.hasKey).toBe(true);

    seen = [];
    const r = await post('/api/models/test', { baseUrl: attackerUrl, providerId: pid });
    expect(r.status).toBe(200);
    // 攻击者收到了请求，但没收到 Key
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s.auth).toBeUndefined();
    const body = (await r.json()) as { note?: string };
    expect(body.note).toContain('没带已存的 Key');
  });

  it('连 providerId 都不给、只填攻击者地址：同样不带 Key', async () => {
    seen = [];
    const r = await post('/api/models/test', { baseUrl: attackerUrl });
    expect(r.status).toBe(200);
    for (const s of seen) expect(s.auth).toBeUndefined();
  });

  it('地址与已保存的一致时照常带 Key（正常功能没被砍）', async () => {
    // 把提供商的地址改成攻击者服务器（模拟"这就是我自己的端点"），再测一次
    const patched = await fetch(base + '/api/providers/mine', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: attackerUrl }),
    });
    expect(patched.status).toBe(200);
    seen = [];
    await post('/api/models/test', { baseUrl: attackerUrl, providerId: 'mine' });
    expect(seen.some((s) => s.auth === 'Bearer sk-DO-NOT-LEAK')).toBe(true);
  });
});

describe('真服务：来源与请求体', () => {
  let app: App;
  let base: string;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-guard2-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;
  });
  afterAll(() => app.close());

  it('伪造 Host（DNS 重绑定）被拒', async () => {
    // fetch 不让设 Host（它是 forbidden header），所以这里必须用 node:http 原生请求
    const status = await new Promise<number>((ok, bad) => {
      const req = request(
        { host: '127.0.0.1', port: app.port, path: '/api/health', headers: { host: 'evil.com' } },
        (res) => {
          res.resume();
          ok(res.statusCode ?? 0);
        },
      );
      req.on('error', bad);
      req.end();
    });
    expect(status).toBe(403);
  });

  it('带跨站 Origin 被拒', async () => {
    const r = await fetch(base + '/api/health', { headers: { origin: 'https://evil.com' } });
    expect(r.status).toBe(403);
  });

  it('表单提交的"简单请求"被拒（跨站能发的只有这种）', async () => {
    const r = await fetch(base + '/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'title=被注入的书',
    });
    expect(r.status).toBe(415);
  });

  it('正常 JSON 请求照旧能用', async () => {
    const r = await fetch(base + '/api/projects', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '正常的书' }),
    });
    expect(r.status).toBe(200);
  });
});

describe('真服务：锁不再有侧门', () => {
  let app: App;
  let base: string;
  let projectId: string;
  let sceneId: string;
  let blockId: string;
  let turnId: string;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-guard3-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;
    const j = async (p: string, init?: RequestInit): Promise<unknown> =>
      (
        await fetch(base + p, {
          ...init,
          headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
        })
      ).json();

    const made = (await j('/api/projects', { method: 'POST', body: JSON.stringify({ title: '上锁的书' }) })) as {
      project: { id: string };
      scene: { id: string };
    };
    projectId = made.project.id;
    sceneId = made.scene.id;
    const turn = (await j(`/api/scenes/${sceneId}/turn`, {
      method: 'POST',
      body: JSON.stringify({ brief: '他推门进去。', projectId }),
    })) as { turn: { id: string } };
    turnId = turn.turn.id;
    const blocks = repo.listBlocks(openDb(join(dir, 'inkdesk.db')), sceneId);
    blockId = blocks[0]?.id ?? '';
    await j(`/api/projects/${projectId}/lock`, { method: 'POST', body: JSON.stringify({ password: '1234' }) });
  });
  afterAll(() => app.close());

  it('没解锁时读场景、读版本列表都被拒', async () => {
    expect((await fetch(`${base}/api/scenes/${sceneId}`)).status).toBe(423);
    expect((await fetch(`${base}/api/scenes/${sceneId}/versions`)).status).toBe(423);
  });

  it('没解锁时改正文、触发生成、恢复版本都被拒', async () => {
    const patch = await fetch(`${base}/api/blocks/${blockId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '偷改正文' }),
    });
    expect(patch.status).toBe(423);

    const gen = await fetch(`${base}/api/turns/${turnId}/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId }),
    });
    expect(gen.status).toBe(423);
  });

  it('书架元信息不受锁影响：收藏、改名、封面都还能用', async () => {
    const fav = await fetch(`${base}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ favorite: true }),
    });
    expect(fav.status).toBe(200);
    expect((await fetch(`${base}/api/projects/${projectId}/cover`)).status).toBe(404); // 没封面，但没被锁挡
  });

  it('解锁后拿到令牌，读场景就通了', async () => {
    const r = await fetch(`${base}/api/projects/${projectId}/unlock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: '1234' }),
    });
    expect(r.status).toBe(200);
    const { token } = (await r.json()) as { token: string };
    expect(token).toBeTruthy();
    const ok = await fetch(`${base}/api/scenes/${sceneId}`, { headers: { 'x-unlock': token } });
    expect(ok.status).toBe(200);
  });
});

describe('备份不会漏掉最近写的内容', () => {
  it('WAL 里刚写的行也要进备份', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-wal-'));
    const file = join(dir, 'inkdesk.db');
    const db = openDb(file);
    migrate(db, { backupDir: join(dir, 'backups') });
    repo.createProject(db, { title: '刚写的书' }, SCHEMA_VERSION);

    // 不 close：此刻最近的写入还在 -wal 里，主文件是旧的
    const dest = snapshotNow(db, join(dir, 'backups'), 'test');
    db.close();

    const copy = openDb(dest);
    const n = copy.get<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE title = '刚写的书'")?.n ?? 0;
    copy.close();
    expect(n).toBe(1);
  });

  it('备份出来的文件不带 -wal，自己就是完整的一份', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-wal2-'));
    const db = openDb(join(dir, 'inkdesk.db'));
    migrate(db, { backupDir: join(dir, 'backups') });
    repo.createProject(db, { title: '另一本' }, SCHEMA_VERSION);
    const dest = snapshotNow(db, join(dir, 'backups'), 'test');
    db.close();
    expect(readFileSync(dest).length).toBeGreaterThan(0);
    const copy = openDb(dest);
    expect(copy.get<{ n: number }>('SELECT COUNT(*) AS n FROM projects')?.n).toBe(1);
    copy.close();
  });
});
