import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, type App } from '../src/server/app.js';
import { chatOnce, streamChat, ProviderError } from '../src/server/services/providers.js';

/**
 * 第二轮修复的验证：超时、CRLF、彻底删除的口令、拆场的书级配置。
 *
 * 和 guard.test.ts 分开：那边盯的是"门收不收"，这边盯的是"活会不会一直挂着"
 * ——两件事的失败方式完全不同（前者是被越权，后者是干等与白烧额度）。
 */

/** 动态端口有时候会发到 Node 的禁用端口上（6000、10080 一类），撞上就重开 */
const BLOCKED_PORTS = new Set([5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080]);

const listenSafe = async (server: Server): Promise<number> => {
  for (let i = 0; i < 10; i++) {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
    const port = (server.address() as { port: number }).port;
    if (!BLOCKED_PORTS.has(port)) return port;
    await new Promise<void>((ok) => server.close(() => ok()));
  }
  throw new Error('拿不到可用端口');
};

/* --------------------------- 调用层：超时 --------------------------- */

describe('模型调用不会再无限挂着', () => {
  /** 接了连接但什么都不说：典型的"上游卡住" */
  const silent = async (): Promise<{ port: number; close: () => void }> => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      // 不 end，也不写正文
    });
    const port = await listenSafe(server);
    return { port, close: () => server.close() };
  };

  it('一次性调用到点就抛，而不是一直等', async () => {
    const up = await silent();
    try {
      const t0 = Date.now();
      await expect(
        chatOnce({
          baseUrl: `http://127.0.0.1:${up.port}`,
          apiKey: 'k',
          model: 'm',
          messages: [{ role: 'user', content: 'ping' }],
          timeoutMs: 120,
        }),
      ).rejects.toThrow(/没有响应/);
      // 真的到点就断了，不是靠外部把测试掐掉
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally {
      up.close();
    }
  });

  it('流式按"多久没新块"算：连上之后一块不发也算卡住', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': open\n\n');
      // 之后什么都不发
    });
    const port = await listenSafe(server);
    try {
      const take = async (): Promise<string> => {
        let text = '';
        for await (const c of streamChat({
          baseUrl: `http://127.0.0.1:${port}`,
          apiKey: 'k',
          model: 'm',
          messages: [{ role: 'user', content: 'ping' }],
          idleTimeoutMs: 120,
        })) {
          text += c.delta ?? '';
        }
        return text;
      };
      await expect(take()).rejects.toThrow(/没有任何响应/);
    } finally {
      server.close();
    }
  });

  it('流式不会被总时长砍掉：一直在出块的长活能跑完', async () => {
    // 总共约 400ms，但每块之间只有 60ms。按总时长卡就会误杀，按空闲算才对
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const tick = setInterval(() => {
        res.write(`data: {"choices":[{"delta":{"content":"字${n}"}}]}\n\n`);
        n += 1;
        if (n >= 5) {
          clearInterval(tick);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 60);
    });
    const port = await listenSafe(server);
    try {
      let text = '';
      for await (const c of streamChat({
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'ping' }],
        idleTimeoutMs: 200,
      })) {
        text += c.delta ?? '';
      }
      expect(text).toBe('字0字1字2字3字4');
    } finally {
      server.close();
    }
  });

  it('外部中止（人关掉页面）立刻停，不用等超时', async () => {
    const up = await silent();
    try {
      const ctrl = new AbortController();
      const p = chatOnce({
        baseUrl: `http://127.0.0.1:${up.port}`,
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 10_000,
        signal: ctrl.signal,
      });
      ctrl.abort();
      const err = (await p.catch((e: unknown) => e)) as Error;
      // 区分"我掐的"与"超时"：认错类型会让界面报一句误导人的话
      expect(err.name).toBe('AbortError');
    } finally {
      up.close();
    }
  });

  it('上游用 \\r\\n 分隔事件也能解析出正文（以前只认 \\n\\n）', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"雨声"}}]}\r\n\r\n');
      res.write('data: {"choices":[{"delta":{"content":"涌了进来"}}]}\r\n\r\n');
      res.end();
    });
    const port = await listenSafe(server);
    try {
      let text = '';
      for await (const c of streamChat({
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'ping' }],
      })) {
        text += c.delta ?? '';
      }
      expect(text).toBe('雨声涌了进来');
    } finally {
      server.close();
    }
  });

  it('超时抛的是可重试的 ProviderError，界面能照着措辞提示', async () => {
    const up = await silent();
    try {
      const err = (await chatOnce({
        baseUrl: `http://127.0.0.1:${up.port}`,
        apiKey: 'k',
        model: 'm',
        messages: [{ role: 'user', content: 'ping' }],
        timeoutMs: 120,
      }).catch((e: unknown) => e)) as ProviderError;
      expect(err).toBeInstanceOf(ProviderError);
      expect(err.retryable).toBe(true);
    } finally {
      up.close();
    }
  });
});

/* --------------------------- 真服务：锁与删除 --------------------------- */

describe('真服务：锁仍然管得到回收站与管线', () => {
  let app: App;
  let base: string;
  let projectId: string;
  let sceneId: string;
  let token: string;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-hard-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;
    const j = async (p: string, init?: RequestInit): Promise<unknown> =>
      (
        await fetch(base + p, {
          ...init,
          headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
        })
      ).json();

    const made = (await j('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: '上锁的书', synopsis: '这一句是作者写的，锁着就不该给出去' }),
    })) as { project: { id: string }; scene: { id: string } };
    projectId = made.project.id;
    sceneId = made.scene.id;
    await j(`/api/scenes/${sceneId}/turn`, {
      method: 'POST',
      body: JSON.stringify({ brief: '他推门进去。', projectId }),
    });
    await j(`/api/projects/${projectId}/lock`, { method: 'POST', body: JSON.stringify({ password: '1234' }) });
    token = ((await j(`/api/projects/${projectId}/unlock`, {
      method: 'POST',
      body: JSON.stringify({ password: '1234' }),
    })) as { token: string }).token;
  });
  afterAll(() => app.close());

  it('管线预览吐的是完整 system + user，上锁时必须挡住', async () => {
    const r = await fetch(`${base}/api/pipeline?sceneId=${sceneId}&projectId=${projectId}`);
    expect(r.status).toBe(423);
  });

  it('带令牌就能看管线（正常功能没被砍）', async () => {
    const r = await fetch(`${base}/api/pipeline?sceneId=${sceneId}&projectId=${projectId}`, {
      headers: { 'x-unlock': token },
    });
    expect(r.status).toBe(200);
  });

  it('书架上锁着的书：标题照给，简介不往外给', async () => {
    const boot = (await (await fetch(`${base}/api/bootstrap`)).json()) as {
      projects: { id: string; title: string; synopsis: string; locked: boolean }[];
    };
    const p = boot.projects.find((x) => x.id === projectId);
    expect(p?.title).toBe('上锁的书');
    expect(p?.locked).toBe(true);
    expect(p?.synopsis).toBe('');
  });

  it('彻底删除上锁的书要口令：不给口令删不掉', async () => {
    // 先软删（删进回收站这一步本来就要令牌）
    const soft = await fetch(`${base}/api/projects/${projectId}?force=1`, {
      method: 'DELETE',
      headers: { 'x-unlock': token },
    });
    expect([200, 204]).toContain(soft.status);

    // 软删成功后锁仍然在，跨回回收站那条路不验口令就是开了后门
    const del = await fetch(`${base}/api/trash/${projectId}`, { method: 'DELETE' });
    expect(del.status).toBe(403);

    const wrong = await fetch(`${base}/api/trash/${projectId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: '0000' }),
    });
    expect(wrong.status).toBe(403);

    // 书还在：两次都该是"没删成"
    const trash = (await (await fetch(`${base}/api/trash`)).json()) as { projects: { id: string }[] };
    expect(trash.projects.some((p) => p.id === projectId)).toBe(true);

    const ok = await fetch(`${base}/api/trash/${projectId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: '1234' }),
    });
    expect(ok.status).toBe(200);
    const after = (await (await fetch(`${base}/api/trash`)).json()) as { projects: { id: string }[] };
    expect(after.projects.some((p) => p.id === projectId)).toBe(false);
  });

  it('回收站里的书也照样遮蔽简介', async () => {
    const j = (p: string, init?: RequestInit) =>
      fetch(base + p, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
    const made = (await (
      await j('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ title: '锁着又被删的书', synopsis: '回收站里也不该露出这一句' }),
      })
    ).json()) as { project: { id: string }; scene: { id: string } };
    const pid = made.project.id;
    await j(`/api/projects/${pid}/lock`, { method: 'POST', body: JSON.stringify({ password: '1234' }) });
    // 软删这条路上锁也要令牌，否则拿到的是 423，书根本没进回收站
    const tok = ((await (
      await j(`/api/projects/${pid}/unlock`, { method: 'POST', body: JSON.stringify({ password: '1234' }) })
    ).json()) as { token: string }).token;
    await j(`/api/projects/${pid}?force=1`, { method: 'DELETE', headers: { 'x-unlock': tok } });

    const trash = (await (await j('/api/trash')).json()) as {
      projects: { id: string; title: string; synopsis: string }[];
    };
    const row = trash.projects.find((p) => p.id === pid);
    expect(row?.title).toBe('锁着又被删的书');
    expect(row?.synopsis).toBe('');
  });
});

/* --------------------------- 真服务：拆场按书取配置 --------------------------- */

describe('拆场用的是这本书的提供商，不是全局那个', () => {
  let app: App;
  let base: string;
  let dir: string;
  let seenA = 0;
  let seenB = 0;

  /** 假上游：只记自己被调用了几次，返回一份能解析的拆场结果 */
  const fakeUpstream = async (): Promise<{ url: string; close: () => void; hits: () => number }> => {
    let hits = 0;
    const server = createServer((req, res) => {
      hits += 1;
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '1. 雨夜来客' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        );
      });
    });
    const port = await listenSafe(server);
    return { url: `http://127.0.0.1:${port}`, close: () => server.close(), hits: () => hits };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'inkdesk-plan-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;
  });
  afterAll(() => app.close());

  it('本书指定了端点，拆场就走那个端点', async () => {
    const a = await fakeUpstream();
    const b = await fakeUpstream();
    const post = async (p: string, body: unknown): Promise<unknown> =>
      (
        await fetch(base + p, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json();

    // 两家提供商，各指一个假上游
    await post('/api/providers', { id: 'pa', name: 'A', baseUrl: a.url, models: ['ma'], apiKey: 'ka' });
    await post('/api/providers', { id: 'pb', name: 'B', baseUrl: b.url, models: ['mb'], apiKey: 'kb' });

    const made = (await post('/api/projects', { title: '按书的书' })) as {
      project: { id: string };
      chapter: { id: string };
    };
    const projectId = made.project.id;
    const chapterId = made.chapter.id;

    // 全局指向 B，本书指向 A
    await post('/api/settings', { scope: 'app', patch: { 'model.provider': 'pb' } });
    await post('/api/settings', { scope: 'project', projectId, patch: { 'model.provider': 'pa' } });

    await post(`/api/chapters/${chapterId}/plan`, { brief: '这一章：雨夜里来了一个人' });

    expect(a.hits()).toBeGreaterThan(0);
    expect(b.hits()).toBe(0);
    a.close();
    b.close();
  });
});
