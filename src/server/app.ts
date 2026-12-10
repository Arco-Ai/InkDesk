import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync, createReadStream, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { openDb, migrate, snapshotNow, type Db } from './db/index.js';
import * as repo from './db/repo.js';
import { SCHEMA_VERSION } from './db/schema.js';
import { normalizePatch, overrideMap, readComposeSettings, resolveSettings, SETTINGS_SPEC } from '../shared/settings.js';
import { parseBeats, toBeats } from '../core/beats/parse.js';
import { compose } from '../core/pipeline/compose.js';
import { toMarkdown, toPlainText, stats } from '../core/export/markdown.js';
import { buildContext } from './services/context.js';
import { deriveBeats, generateBubble } from './services/generate.js';
import type { Turn } from '../shared/types.js';

export interface AppOptions {
  dataDir: string;
  port: number;
  /** 生产模式的静态目录（dist/renderer）；开发模式传空 */
  staticDir?: string;
}

export interface App {
  close(): void;
  port: number;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, bad) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      data += c;
      if (data.length > 20 * 1024 * 1024) bad(new Error('请求体过大'));
    });
    req.on('end', () => ok(data));
    req.on('error', bad);
  });
}

async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'JSON 解析失败');
  }
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(text);
}

/** 密钥落盘。M0 是明文，Electron 的 safeStorage 到打包时再接 */
interface Secrets {
  apiKey?: string;
}

export function startApp(opts: AppOptions): Promise<App> {
  mkdirSync(opts.dataDir, { recursive: true });
  mkdirSync(join(opts.dataDir, 'backups'), { recursive: true });
  mkdirSync(join(opts.dataDir, 'exports'), { recursive: true });

  const dbFile = join(opts.dataDir, 'inkdesk.db');
  const db: Db = openDb(dbFile);
  migrate(db, { backupDir: join(opts.dataDir, 'backups') });

  const secretsFile = join(opts.dataDir, 'secrets.json');
  const readSecrets = (): Secrets => {
    if (!existsSync(secretsFile)) return {};
    try {
      return JSON.parse(readFileSync(secretsFile, 'utf8')) as Secrets;
    } catch {
      return {};
    }
  };
  const apiKeyOf = (): string | null => process.env.INKDESK_API_KEY || readSecrets().apiKey || null;

  const resolvedFor = (projectId?: string) => resolveSettings(repo.listSettings(db, projectId));

  const routes: {
    method: string;
    pattern: RegExp;
    handler: (m: RegExpMatchArray, req: IncomingMessage, res: ServerResponse) => Promise<void> | void;
  }[] = [];

  const route = (
    method: string,
    pattern: RegExp,
    handler: (m: RegExpMatchArray, req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
  ) => routes.push({ method, pattern, handler });

  /* ----------------------------- 基础 ----------------------------- */

  route('GET', /^\/api\/health$/, (_m, _req, res) => {
    sendJson(res, 200, { ok: true, schemaVersion: SCHEMA_VERSION, dataDir: opts.dataDir });
  });

  route('GET', /^\/api\/bootstrap$/, (_m, _req, res) => {
    const projects = repo.listProjects(db);
    sendJson(res, 200, {
      projects: projects.map((p) => ({
        ...p,
        chapterCount: repo.listChapters(db, p.id).length,
      })),
      hasKey: Boolean(apiKeyOf()),
      demoAvailable: true,
      settingsSpec: SETTINGS_SPEC,
      dataDir: opts.dataDir,
    });
  });

  /* ----------------------------- 作品 ----------------------------- */

  route('POST', /^\/api\/projects$/, async (m, req, res) => {
    const body = await jsonBody(req);
    const { project, chapter, scene } = repo.createProject(
      db,
      {
        title: String(body.title ?? '无题'),
        synopsis: body.synopsis ? String(body.synopsis) : '',
        pov: body.pov ? String(body.pov) : undefined,
      },
      SCHEMA_VERSION,
    );
    sendJson(res, 200, { project, chapter, scene });
  });

  route('PATCH', /^\/api\/projects\/([^/]+)$/, async (m, req, res) => {
    const body = await jsonBody(req);
    repo.renameProject(db, m[1], {
      title: body.title === undefined ? undefined : String(body.title),
      synopsis: body.synopsis === undefined ? undefined : String(body.synopsis),
      pov: body.pov === undefined ? undefined : String(body.pov),
    });
    sendJson(res, 200, { project: repo.getProject(db, m[1]) });
  });

  route('DELETE', /^\/api\/projects\/([^/]+)$/, (m, _req, res) => {
    repo.deleteProject(db, m[1]);
    sendJson(res, 200, { ok: true });
  });

  /** 左边栏要的整棵树：卷 → 章 → 场景，一次给全，避免点一层查一次 */
  route('GET', /^\/api\/projects\/([^/]+)\/tree$/, (m, _req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    const chapters = repo.listChapters(db, project.id).map((c) => ({
      ...c,
      scenes: repo.listScenes(db, c.id).map((s) => ({
        ...s,
        chars: repo.listBlocks(db, s.id).filter((b) => b.kind === 'prose').reduce((n, b) => n + b.text.length, 0),
      })),
    }));
    sendJson(res, 200, { project, chapters });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/chapters$/, async (m, req, res) => {
    const body = await jsonBody(req);
    const volumes = repo.listVolumes(db, m[1]);
    const volume = volumes[volumes.length - 1] ?? repo.createVolume(db, { projectId: m[1] });
    const chapter = repo.createChapter(db, { volumeId: volume.id, title: body.title ? String(body.title) : undefined });
    const scene = repo.createScene(db, { chapterId: chapter.id });
    sendJson(res, 200, { chapter, scene });
  });

  /* ----------------------------- 场景 ----------------------------- */

  route('GET', /^\/api\/scenes\/([^/]+)$/, (m, _req, res) => {
    const scene = repo.getScene(db, m[1]);
    if (!scene) throw new HttpError(404, '场景不存在');
    const blocks = repo.listBlocks(db, scene.id, { includeRetracted: true });
    const turns = repo.listTurns(db, scene.id).map((t) => ({ ...t, beats: repo.listBeats(db, t.id) }));
    const chapter = repo.getChapter(db, scene.chapterId);
    const chapterId = chapter?.id ?? '';
    void chapterId;
    sendJson(res, 200, { scene, blocks, turns });
  });

  route('GET', /^\/api\/scenes\/([^/]+)\/versions$/, (m, _req, res) => {
    sendJson(res, 200, { versions: repo.listVersions(db, m[1]) });
  });

  route('POST', /^\/api\/versions\/([^/]+)\/restore$/, (m, _req, res) => {
    repo.restoreVersion(db, m[1]);
    sendJson(res, 200, { ok: true });
  });

  /**
   * 一轮的开始：存原话 → 解析要点 → 建概要块。
   *
   * 概要不进成稿，但它必须留档：它是"当初想写什么"的唯一记录，
   * 也是重跑时的不变量（换一版不能重新解析要点，否则换的是故事）。
   */
  route('POST', /^\/api\/scenes\/([^/]+)\/turn$/, async (m, req, res) => {
    const body = await jsonBody(req);
    const scene = repo.getScene(db, m[1]);
    if (!scene) throw new HttpError(404, '场景不存在');

    const brief = String(body.brief ?? '').trim();
    if (!brief) throw new HttpError(400, '概要不能为空');

    const mode = body.mode === 'prose' ? 'prose' : 'brief';
    const projectId = String(body.projectId ?? '');
    const settings = readComposeSettings(resolvedFor(projectId));
    const targetWords = Number(body.targetWords ?? settings.targetWords);
    const strength = (['strict', 'balanced', 'free'] as const).includes(body.strength as never)
      ? (body.strength as Turn['strength'])
      : settings.strength;
    const segmentsRaw = Number(body.segments ?? settings.segments);
    const segments = (segmentsRaw >= 3 ? 3 : segmentsRaw >= 2 ? 2 : 1) as 1 | 2 | 3;

    const turnId = crypto.randomUUID();
    const ctrl = new AbortController();
    const derived = await deriveBeats({
      brief,
      mode,
      apiKey: apiKeyOf(),
      settings: { baseUrl: settings.baseUrl, model: settings.model },
      signal: ctrl.signal,
    });
    const parsed = parseBeats(derived.raw, 6);
    const drafts =
      derived.by === 'model' && parsed.beats.length
        ? parsed
        : { beats: roughSplit(brief), issues: ['按行粗略切分（没接模型）'] };

    const turn = repo.createTurn(db, {
      id: turnId,
      sceneId: scene.id,
      mode,
      input: brief,
      strength,
      segments,
      targetWords,
      briefBlockId: null,
      model: settings.model,
      params: null,
    });

    const beats = toBeats(drafts.beats, () => crypto.randomUUID());
    repo.replaceBeats(db, turn.id, beats);

    // 概要块：role=user，kind=brief。气泡视图里看得见，正文和导出里消失
    const briefBlock = repo.appendBlock(db, {
      sceneId: scene.id,
      role: 'user',
      kind: 'brief',
      text: brief,
      turnId: turn.id,
    });
    db.run('UPDATE turns SET briefBlockId = ? WHERE id = ?', briefBlock.id, turn.id);

    sendJson(res, 200, {
      turn: repo.getTurn(db, turn.id),
      beats: repo.listBeats(db, turn.id),
      issues: [...drafts.issues, ...(derived.error ? [derived.error] : [])],
      by: derived.by,
      briefBlockId: briefBlock.id,
    });
  });

  /** 改要点：改一条 chip 重跑整段，比改三百字快十倍 */
  route('PATCH', /^\/api\/turns\/([^/]+)\/beats$/, async (m, req, res) => {
    const body = await jsonBody(req);
    const turn = repo.getTurn(db, m[1]);
    if (!turn) throw new HttpError(404, '轮次不存在');
    const list = Array.isArray(body.beats) ? body.beats : [];
    const beats = list
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
      .map((x, i) => ({
        id: String(x.id ?? crypto.randomUUID()),
        idx: i,
        text: String(x.text ?? '').trim(),
        kind: (x.kind as never) ?? undefined,
        must: x.must === true,
        landed: 'unknown' as const,
      }))
      .filter((x) => x.text);
    repo.replaceBeats(db, turn.id, beats);
    sendJson(res, 200, { beats: repo.listBeats(db, turn.id) });
  });

  /** 生成：SSE。事件按 turnId 走，一次请求一条流，不需要额外订阅 */
  route('POST', /^\/api\/turns\/([^/]+)\/generate$/, async (m, req, res) => {
    const turn = repo.getTurn(db, m[1]);
    if (!turn) throw new HttpError(404, '轮次不存在');
    const body = await jsonBody(req);
    const projectId = String(body.projectId ?? '');

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });

    const ctrl = new AbortController();
    req.on('close', () => ctrl.abort());

    const key = apiKeyOf();
    try {
      for await (const ev of generateBubble({
        db,
        projectId,
        sceneId: turn.sceneId,
        turnId: turn.id,
        apiKey: key,
        demo: !key,
        signal: ctrl.signal,
        demoDelayMs: 12,
      })) {
        res.write(`data: ${JSON.stringify(ev)}\n\n`);
      }
    } catch (e) {
      res.write(`data: ${JSON.stringify({ t: 'error', stage: 'server', message: (e as Error).message, retryable: false })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  });

  route('POST', /^\/api\/turns\/([^/]+)\/accept$/, (m, _req, res) => {
    repo.setTurnAccepted(db, m[1], true);
    sendJson(res, 200, { ok: true });
  });

  /** 丢弃：不删块，只标记。换到第三版时想找回第一版，是常规动作 */
  route('POST', /^\/api\/turns\/([^/]+)\/discard$/, async (m, req, res) => {
    const body = await jsonBody(req);
    const turn = repo.getTurn(db, m[1]);
    if (!turn) throw new HttpError(404, '轮次不存在');
    const blocks = repo.listBlocks(db, turn.sceneId, { includeRetracted: true }).filter((b) => b.turnId === turn.id);
    for (const b of blocks) if (b.kind === 'prose') repo.setBlockRetracted(db, b.id, body.retracted !== false);
    repo.setTurnAccepted(db, turn.id, false);
    sendJson(res, 200, { ok: true });
  });

  route('PATCH', /^\/api\/blocks\/([^/]+)$/, async (m, req, res) => {
    const body = await jsonBody(req);
    if (typeof body.text === 'string') repo.updateBlockText(db, m[1], body.text);
    sendJson(res, 200, { ok: true });
  });

  /* ----------------------------- 设置 ----------------------------- */

  route('GET', /^\/api\/settings$/, (m, req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const projectId = url.searchParams.get('projectId') ?? undefined;
    const rows = repo.listSettings(db, projectId);
    const resolved = resolveSettings(rows);
    sendJson(res, 200, {
      values: resolved.values,
      source: resolved.source,
      issues: resolved.issues,
      overrides: overrideMap(rows),
    });
  });

  route('POST', /^\/api\/settings$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const scope = body.scope === 'project' ? 'project' : 'app';
    const refId = scope === 'project' ? String(body.projectId ?? '') : '';
    if (scope === 'project' && !refId) throw new HttpError(400, '项目级设置需要 projectId');
    const patch = (body.patch ?? {}) as Record<string, unknown>;
    const { entries, issues } = normalizePatch(patch);
    repo.upsertSettings(
      db,
      entries.map((e) => ({ scope, refId, key: e.key, value: e.value, inherit: e.inherit })),
    );
    const rows = repo.listSettings(db, refId || undefined);
    const resolved = resolveSettings(rows);
    sendJson(res, 200, { values: resolved.values, source: resolved.source, issues: [...issues, ...resolved.issues] });
  });

  route('POST', /^\/api\/secrets$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const apiKey = String(body.apiKey ?? '').trim();
    writeFileSync(secretsFile, JSON.stringify({ apiKey }, null, 2), 'utf8');
    sendJson(res, 200, { hasKey: Boolean(apiKey) });
  });

  /* ----------------------------- 管线预览 ----------------------------- */

  /** 不给模型也能看：这一轮到底会送什么、每段多少 token、有没有被砍 */
  route('GET', /^\/api\/pipeline$/, (m, req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sceneId = url.searchParams.get('sceneId');
    const turnId = url.searchParams.get('turnId');
    if (!sceneId) throw new HttpError(400, '需要 sceneId');
    const scene = repo.getScene(db, sceneId);
    if (!scene) throw new HttpError(404, '场景不存在');
    const turn = turnId ? repo.getTurn(db, turnId) : repo.listTurns(db, sceneId).slice(-1)[0];
    if (!turn) throw new HttpError(404, '还没有任何一轮，先写一句概要');

    const projectId = url.searchParams.get('projectId') ?? '';
    const { ctx, settings } = buildContext(db, { projectId, sceneId, turn });
    const composed = compose(ctx, { contextWindow: settings.contextWindow });
    sendJson(res, 200, {
      segments: composed.segments,
      inputTokens: composed.inputTokens,
      outputReserve: composed.outputReserve,
      contextWindow: composed.contextWindow,
      degradeLevel: composed.degradeLevel,
      dropped: composed.dropped,
      warnings: composed.warnings,
      fits: composed.fits,
      system: composed.system,
      user: composed.messages.find((x) => x.role === 'user')?.content ?? '',
    });
  });

  /* ----------------------------- 导出 ----------------------------- */

  route('GET', /^\/api\/projects\/([^/]+)\/export$/, (m, req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const format = url.searchParams.get('format') ?? 'txt';
    const tree = repo.loadExportProject(db, m[1]);
    if (!tree) throw new HttpError(404, '作品不存在');
    const name = (tree.title || '未命名').replace(/[\\/:*?"<>|]/g, '_');

    let body: string;
    let ext: string;
    let type: string;
    if (format === 'md' || format === 'markdown') {
      body = toMarkdown(tree, { indent: url.searchParams.get('indent') === '1' });
      ext = 'md';
      type = 'text/markdown; charset=utf-8';
    } else {
      body = toPlainText(tree, { indent: url.searchParams.get('indent') === '1' });
      ext = 'txt';
      type = 'text/plain; charset=utf-8';
    }
    // 同时落一份到 exports/，用户找不着下载目录时还有第二处
    writeFileSync(join(opts.dataDir, 'exports', `${name}.${ext}`), body, 'utf8');
    res.writeHead(200, {
      'content-type': type,
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.${ext}`)}`,
    });
    res.end(body);
  });

  route('GET', /^\/api\/projects\/([^/]+)\/stats$/, (m, _req, res) => {
    const tree = repo.loadExportProject(db, m[1]);
    if (!tree) throw new HttpError(404, '作品不存在');
    sendJson(res, 200, { stats: stats(tree) });
  });

  /* ----------------------------- 静态资源 ----------------------------- */

  const serveStatic = (pathname: string, res: ServerResponse): boolean => {
    if (!opts.staticDir) return false;
    const root = resolve(opts.staticDir);
    const file = resolve(join(root, pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')));
    if (!file.startsWith(root)) return false;
    const target = existsSync(file) && statSync(file).isFile() ? file : join(root, 'index.html');
    if (!existsSync(target)) return false;
    res.writeHead(200, { 'content-type': MIME[extname(target)] ?? 'application/octet-stream' });
    createReadStream(target).pipe(res);
    return true;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (serveStatic(url.pathname, res)) return;
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('墨台引擎已启动。界面在开发模式下由 Vite 提供。');
        return;
      }
      for (const r of routes) {
        const match = url.pathname.match(r.pattern);
        if (!match) continue;
        if (r.method !== req.method) continue;
        await r.handler(match, req, res);
        return;
      }
      sendJson(res, 404, { error: `没有这个接口：${req.method} ${url.pathname}` });
    } catch (e) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = e instanceof HttpError ? e.status : 500;
      sendJson(res, status, { error: (e as Error).message });
    }
  });

  return new Promise((ok) => {
    server.listen(opts.port, '127.0.0.1', () => {
      ok({
        port: opts.port,
        close() {
          try {
            snapshotNow(db, join(opts.dataDir, 'backups'), 'exit');
          } catch {
            /* 备份失败不该挡住退出 */
          }
          server.close();
          db.close();
        },
      });
    });
  });
}

/**
 * 没接模型时的兜底切分：按行 / 按句号切，最多 6 条。
 *
 * 它不聪明，但比"没有要点"好得多——要点清单本身逼用户先想清楚
 * 这一场要干什么，这个价值不依赖模型。
 */
function roughSplit(brief: string): { text: string; kind: 'action'; must: boolean }[] {
  const byLine = brief
    .split(/\n+/)
    .map((s) => s.replace(/^\s*(?:[-*·]|\d+[.、)])\s*/, '').trim())
    .filter(Boolean);
  const items = byLine.length > 1 ? byLine : brief.split(/(?<=[。；;])/).map((s) => s.trim()).filter(Boolean);
  return items.slice(0, 6).map((text) => ({ text: text.replace(/[。；;]$/, ''), kind: 'action' as const, must: false }));
}
