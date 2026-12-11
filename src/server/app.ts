import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readdirSync, writeFileSync, createReadStream, statSync, unlinkSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { openDb, migrate, snapshotNow, type Db } from './db/index.js';
import * as repo from './db/repo.js';
import { SCHEMA_VERSION } from './db/schema.js';
import { normalizePatch, overrideMap, readComposeSettings, resolveSettings, SETTINGS_SPEC } from '../shared/settings.js';
import { parseBeats, roughBeats, toBeats } from '../core/beats/parse.js';
import { compose } from '../core/pipeline/compose.js';
import { toMarkdown, toPlainText, stats } from '../core/export/markdown.js';
import { buildEpub } from '../core/export/epub.js';
import { buildContext } from './services/context.js';
import { parseImported } from './services/docparse.js';
import { deriveBeats, generateBubble } from './services/generate.js';
import { ConfigError, ProviderRegistry, type SecretCodec } from './services/provider-registry.js';
import { GuardError, assertBodyType, assertLocalRequest, isExempt, pathIds } from './guard.js';
import { isLoreKind, isLoreTrigger, splitKeys } from '../shared/lore.js';
import { localSummary, pickDigest, pickStates, pickThreads } from '../core/memory/pick.js';
import { checkHealth } from '../core/health/check.js';
import { buildScenePlanPrompt, planFromRaw } from '../core/plan/scenes.js';
import { diffSnapshot } from '../core/archive/snapshot.js';
import { chatOnce } from './services/providers.js';
import { isThreadStatus } from '../shared/memory.js';
import { isAccent } from '../shared/accent.js';
import { activeMods, detectConflicts, modTokens, unresolvedVars } from '../core/mods/stack.js';
import {
  isModPackage,
  type ModEntry,
  type ModInput,
  type ModPackage,
  type ModPresets,
  type ModScope,
} from '../shared/mods.js';
import { isProjectPackage } from '../shared/package.js';
import {
  applyReplacement,
  buildRewritePrompt,
  cleanRewriteOutput,
  localRewrite,
  type RewriteAction,
} from '../core/rewrite/actions.js';
import { buildReviewPrompt, localReview, parseReview, type ReviewIssue } from '../core/rewrite/review.js';
import {
  cancelJob,
  isStalled,
  jobSummary,
  newJob,
  progress,
  resetForResume,
  type AgentJob,
} from '../core/agent/job.js';
import { runJob } from './services/agent.js';
import { projectStyle } from './services/style.js';
import {
  changeDataDir,
  DataDirError,
  homeDir,
  inspectTarget,
  readPointer,
  resolveDataDir,
  samePath,
  type ChangeResult,
  type ResolvedDataDir,
} from './datadir.js';
import type { LoreInput } from './db/repo.js';
import { AttemptLimiter, makeLockHash, MIN_PASSWORD, verifyLockHash } from './services/lock.js';
import type { Turn } from '../shared/types.js';

export interface AppOptions {
  dataDir: string;
  port: number;
  /** 生产模式的静态目录（dist/renderer）；开发模式传空 */
  staticDir?: string;
  /**
   * 开发模式的界面端口（Vite 默认 5180），只有它会额外获准发请求。
   * 桌面版不要传：Origin 端口必须和引擎实际监听的端口完全一致。
   */
  devVitePort?: number;
  /** 启动时解析出来的"库在哪、为什么在那"。不传就按默认位置现算 */
  dataDirInfo?: ResolvedDataDir;
  /** 桌面版给的"重启自己"。没有它，界面只能让人手动重启 */
  onRestart?: () => void;
  /**
   * 密钥的加解密后端（桌面版传 safeStorage）。
   *
   * 不传就明文存 secrets.json——浏览器开发形态只能这样。
   * 传了之后写入的是加密文件；用不带编解码器的形态去打开那座库时，
   * 密钥读不出来但**不会被覆盖**（见 ProviderRegistry.setKey）。
   */
  secretCodec?: SecretCodec;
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

/**
 * 设定条目的入参归一。
 *
 * keys 两种写法都收（数组、或者逗号顿号混写的字符串）：
 * 表单里是一个输入框，用户不会记得我们规定用哪个分隔符。
 * partial=true 时，没传的字段一律 undefined，交给 repo 区分"清空"与"没动"。
 */
function loreInput(body: Record<string, unknown>, opts?: { partial?: boolean }): LoreInput {
  const out: LoreInput = { title: '' };
  if (body.title !== undefined) out.title = String(body.title);
  else if (!opts?.partial) out.title = '';
  if (body.kind !== undefined) out.kind = isLoreKind(body.kind) ? body.kind : 'setting';
  if (body.trigger !== undefined) out.trigger = isLoreTrigger(body.trigger) ? body.trigger : 'auto';
  if (body.keys !== undefined) {
    out.keys = Array.isArray(body.keys)
      ? body.keys.map((k) => String(k).trim()).filter(Boolean)
      : splitKeys(String(body.keys));
  }
  if (body.body !== undefined) out.body = String(body.body);
  if (body.priority !== undefined) out.priority = Number(body.priority) || 0;
  if (body.enabled !== undefined) out.enabled = Boolean(body.enabled);
  return opts?.partial ? stripEmpty(out) : out;
}

function stripEmpty(o: LoreInput): LoreInput {
  const r: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) r[k] = v;
  return r as LoreInput;
}

/** 目录递归大小：只用来显示"谁在吃盘"，不需要精确到字节 */
function dirSize(dir: string, depth = 0): number {
  if (depth > 3 || !existsSync(dir)) return 0;
  let total = 0;
  let items: import('node:fs').Dirent[] = [];
  try {
    items = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const it of items) {
    const p = join(dir, it.name);
    try {
      total += it.isDirectory() ? dirSize(p, depth + 1) : statSync(p).size;
    } catch {
      // 单个文件读不到就跳过：算占用不该因为一个坏文件整页打不开
    }
  }
  return total;
}

/**
 * 只数这一层的文件。
 *
 * 数据目录根下除了库文件，还放着 backups / covers / exports 三个子目录，
 * 以及 Electron 自己的 Cache、GPUCache、ShaderCache。整目录递归会把子目录算两遍，
 * 还会把浏览器缓存算成"数据库与设置"——所以根目录这一项只数文件。
 */
function topFilesSize(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  try {
    for (const it of readdirSync(dir, { withFileTypes: true })) {
      if (it.isDirectory()) continue;
      try {
        total += statSync(join(dir, it.name)).size;
      } catch {
        // 单个文件读不到就跳过
      }
    }
  } catch {
    return 0;
  }
  return total;
}

/** 收原始字节（封面图）。上限 8 MB，超过就断——封面不该是原始照片 */
function readRaw(req: IncomingMessage, limit = 8 * 1024 * 1024): Promise<Buffer> {
  return new Promise((ok, bad) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        bad(new HttpError(413, '图片太大了（上限 8 MB）'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks)));
    req.on('error', bad);
  });
}

/** 封面只收这三种。不收 svg：它能带脚本，而封面是要被 <img> 渲染的 */
const COVER_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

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

export function startApp(opts: AppOptions): Promise<App> {
  mkdirSync(opts.dataDir, { recursive: true });
  mkdirSync(join(opts.dataDir, 'backups'), { recursive: true });
  mkdirSync(join(opts.dataDir, 'exports'), { recursive: true });

  const dbFile = join(opts.dataDir, 'inkdesk.db');
  const db: Db = openDb(dbFile);
  migrate(db, { backupDir: join(opts.dataDir, 'backups') });

  const secretsFile = join(opts.dataDir, 'secrets.json');
  const resolvedFor = (projectId?: string) => resolveSettings(repo.listSettings(db, projectId));
  const registry = new ProviderRegistry(db, secretsFile, opts.secretCodec);

  /**
   * 解锁令牌。
   *
   * 解一次锁管两小时，只活在这个进程的内存里：不落盘、不进 URL、刷新页面就没了。
   * 它代表的是「此刻坐在这台电脑前的人是作者」，而不是一个需要保管的凭证。
   *
   * 为什么要令牌而不是让前端自己记「已解锁」：那样 `GET /tree` 就是完全公开的，
   * 任何一段页面里的脚本（甚至只是地址栏）都能把整本书拉走。令牌至少让
   * 「读全文」这件事必须先过一道口令校验。
   */
  const tokens = new Map<string, { projectId: string; exp: number }>();
  const TOKEN_TTL = 2 * 60 * 60 * 1000;
  const limiter = new AttemptLimiter();

  const issueToken = (projectId: string): string => {
    const t = crypto.randomUUID();
    tokens.set(t, { projectId, exp: Date.now() + TOKEN_TTL });
    return t;
  };

  const dropTokens = (projectId: string): void => {
    for (const [t, v] of tokens) if (v.projectId === projectId) tokens.delete(t);
  };

  const unlocked = (projectId: string, req: IncomingMessage): boolean => {
    const t = String(req.headers['x-unlock'] ?? '');
    const rec = tokens.get(t);
    if (!rec || rec.projectId !== projectId) return false;
    if (rec.exp < Date.now()) {
      tokens.delete(t);
      return false;
    }
    return true;
  };

  /** 上着锁又没令牌，就是 423：这个状态码本来就是为「资源被锁」造的 */
  const assertUnlocked = (projectId: string, req: IncomingMessage): void => {
    if (repo.getLock(db, projectId) && !unlocked(projectId, req)) {
      throw new HttpError(423, '这本书上着锁，先解锁再打开');
    }
  };

  /** 拆口令：次数限制与校验放一处，三条锁路由共用同一套说法 */
  const checkPassword = (projectId: string, password: string): void => {
    const wait = limiter.waitFor(projectId);
    if (wait > 0) throw new HttpError(429, `错得太频繁，${Math.ceil(wait / 1000)} 秒后再试`);
    const lock = repo.getLock(db, projectId);
    if (!verifyLockHash(password, lock)) {
      limiter.fail(projectId);
      throw new HttpError(403, '口令不对');
    }
    limiter.ok(projectId);
  };

  /**
   * 「人还在不在」的开关。
   *
   * 看 res 而不是 req：请求体早就读完了，req 的 close 在请求正常结束时也会来一次，
   * 拿它当中止信号就会出现「刚读完 body 就把自己的活掐了」。
   * 只有 res 还没写完就被关，才说明人真的走了（关页面、切书、退出）。
   *
   * 接上它的用处：批量改写不再一段一段烧额度、生成中的请求会立刻停、上游卡住时有超时兜底。
   */
  const clientGone = (res: ServerResponse): AbortController => {
    const ctrl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ctrl.abort();
    });
    return ctrl;
  };

  // 空库（含从 M0 升级上来的）把旧的单套配置搬成一个内置提供商。
  // 不做这一步，升级后界面是一片空的提供商列表，而配置其实还在 settings 里躺着。
  {
    const legacy = readComposeSettings(resolvedFor());
    registry.seedFromLegacy({ provider: legacy.provider, baseUrl: legacy.baseUrl, model: legacy.model });
  }

  /**
   * 当前该用哪个端点。
   *
   * model.provider 存的是提供商 id，不是品牌名——品牌名会和显示名一起变，
   * 而 id 是主键。指向失效时 registry 会落到内置那一个（不报错：报错就打不开设置页）。
   */
  const current = (projectId?: string) => {
    const settings = readComposeSettings(resolvedFor(projectId));
    const active = registry.resolveActiveId(settings.provider);
    const provider = active.id ? registry.get(active.id, active.id) : null;
    const apiKey = process.env.INKDESK_API_KEY || (active.id ? registry.keyOf(active.id) : '');
    return {
      settings,
      provider,
      providerId: active.id,
      /** 设置里指的那个 id 已经不存在了，调用方该把 model.provider 改写回 active.id */
      healed: active.healed,
      baseUrl: provider?.baseUrl || settings.baseUrl,
      model: settings.model || provider?.models[0] || '',
      apiKey,
      /** 本机端点不需要 Key；有 Key 也不算 demo */
      demo: !apiKey && (!provider || provider.needsKey),
    };
  };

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

  /**
   * 上锁的书在书架上给什么。
   *
   * 标题和封面照给——否则书架上那本书连个解锁入口都没有。
   * 简介不给：它是作者写的内容，和正文同级，不是"这本书存在"这种元信息。
   * 只在出口抹，库里存的还是原文——抹在数据层的话，解锁之后还得写回去。
   */
  const publicCard = <T extends { id: string; synopsis: string }>(p: T): T =>
    repo.getLock(db, p.id) ? { ...p, synopsis: '' } : p;

  /** 所有把整本作品回给界面的出口都走这里：收藏、恢复、上锁，都别漏 */
  const publicProject = (id: string) => {
    const p = repo.getProject(db, id);
    return p ? publicCard(p) : p;
  };

  route('GET', /^\/api\/bootstrap$/, (_m, _req, res) => {
    // 书架上那个状态点问的是"现在真能生成吗"，所以要看激活端点而不是某个全局 Key
    const now = current();
    sendJson(res, 200, {
      projects: repo.listProjectCards(db).map(publicCard),
      hasKey: !now.demo,
      provider: now.provider
        ? { id: now.provider.id, name: now.provider.name, model: now.model }
        : null,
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
    // 收藏与「打开过」不碰 updatedAt：它们不是编辑，不该改变「最近编辑」的顺序
    if (typeof body.favorite === 'boolean') repo.setFavorite(db, m[1], body.favorite);
    if (body.opened === true) repo.markOpened(db, m[1]);
    // 专色只认名单里的 id；传 null 是"改回按书名自动算"
    if (body.accent !== undefined) {
      repo.setProjectAccent(db, m[1], isAccent(body.accent) ? body.accent : null);
    }
    sendJson(res, 200, { project: publicProject(m[1]) });
  });

  route('DELETE', /^\/api\/projects\/([^/]+)$/, (m, req, res) => {
    // 锁着还能随手删，那这把锁就只是个图标
    assertUnlocked(m[1], req);
    repo.deleteProject(db, m[1]);
    sendJson(res, 200, { ok: true });
  });

  /* ------------------------------- 设定库 ------------------------------- */

  /**
   * 设定读的是正文的"世界"，所以跟 tree / export 一样受锁保护。
   * 否则锁住一本书，设定库照样能翻——等于给正文开了个侧门。
   */
  route('GET', /^\/api\/projects\/([^/]+)\/lore$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    sendJson(res, 200, { entries: repo.listLore(db, project.id) });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/lore$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const input = loreInput(await jsonBody(req));
    if (!(input.title ?? '').trim()) throw new HttpError(400, '条目得有标题');
    if (input.trigger !== 'always' && !(input.keys ?? []).length) {
      throw new HttpError(400, '关键词/检索档至少要有一个触发词，否则永远不会被带进去');
    }
    sendJson(res, 201, { entry: repo.createLore(db, project.id, input) });
  });

  route('PATCH', /^\/api\/lore\/([^/]+)$/, async (m, req, res) => {
    const cur = repo.getLore(db, m[1]);
    if (!cur) throw new HttpError(404, '条目不存在');
    assertUnlocked(cur.projectId, req);
    const patch = loreInput(await jsonBody(req), { partial: true });
    sendJson(res, 200, { entry: repo.updateLore(db, cur.id, patch) });
  });

  route('DELETE', /^\/api\/lore\/([^/]+)$/, (m, req, res) => {
    const cur = repo.getLore(db, m[1]);
    if (!cur) throw new HttpError(404, '条目不存在');
    assertUnlocked(cur.projectId, req);
    repo.deleteLore(db, cur.id);
    sendJson(res, 200, { ok: true });
  });

  /* ------------------------------ 导入资料 ------------------------------ */

  /** 上锁的书，资料也受保护：大纲和前文跟正文同级，不该从这条侧门漏出去 */
  route('GET', /^\/api\/projects\/([^/]+)\/references$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    // 目录里只给元信息，不给全文：清单要轻，点开某一份才读正文
    const docs = repo.listReferences(db, project.id).map(({ text, ...meta }) => meta);
    sendJson(res, 200, { docs });
  });

  route('GET', /^\/api\/references\/([^/]+)$/, (m, req, res) => {
    const doc = repo.getReference(db, m[1]);
    if (!doc) throw new HttpError(404, '资料不存在');
    assertUnlocked(doc.projectId, req);
    sendJson(res, 200, { doc });
  });

  /**
   * 导入：文件在渲染层读成 base64 传过来，引擎负责解 docx / txt。
   * 走 JSON body 而不是 multipart：省一个依赖，20MB 上限足够一份大纲。
   */
  route('POST', /^\/api\/projects\/([^/]+)\/references$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const name = String(body.name ?? '').trim();
    if (!name) throw new HttpError(400, '文件名不能为空');
    if (typeof body.b64 !== 'string' || !body.b64) throw new HttpError(400, '文件内容为空');
    let buf: Buffer;
    try {
      buf = Buffer.from(body.b64, 'base64');
    } catch {
      throw new HttpError(400, '文件解码失败');
    }
    if (!buf.length) throw new HttpError(400, '文件内容为空');
    let parsed: { text: string; kind: 'docx' | 'txt' };
    try {
      parsed = parseImported(name, buf);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const kind = body.kind === 'previous' || body.kind === 'outline' ? body.kind : 'reference';
    const doc = repo.createReference(db, project.id, { name, kind, text: parsed.text });
    sendJson(res, 201, { doc });
  });

  route('DELETE', /^\/api\/references\/([^/]+)$/, (m, req, res) => {
    const doc = repo.getReference(db, m[1]);
    if (!doc) throw new HttpError(404, '资料不存在');
    assertUnlocked(doc.projectId, req);
    repo.deleteReference(db, doc.id);
    sendJson(res, 200, { ok: true });
  });

  /**
   * 把资料整份注入正文，当"已经写好的上文"用——不再是分段式的一堆小卡。
   *
   * 整份资料做一个 block 写进去，原文换行原样保留（在正文里是一篇连贯文章，
   * 不是被空行切开的碎片）。role='note'：不冒充 AI 写的，也不进要点落地判定，
   * 但 kind='prose' 让它进 buildContext 的上文链，作者/模型从这段末尾接着写。
   * 落点由用户挑（最前 / 最后 / 某块之后）。资料正文与场景正文同级受锁保护。
   */
  route('POST', /^\/api\/references\/([^/]+)\/inject$/, async (m, req, res) => {
    const doc = repo.getReference(db, m[1]);
    if (!doc) throw new HttpError(404, '资料不存在');
    assertUnlocked(doc.projectId, req);
    const body = await jsonBody(req);
    const sceneId = String(body.sceneId ?? '');
    const scene = repo.getScene(db, sceneId);
    if (!scene) throw new HttpError(404, '场景不存在');
    if (repo.projectIdOfScene(db, sceneId) !== doc.projectId)
      throw new HttpError(400, '资料与目标场景不属于同一本作品');

    // 整份就是一个块：去掉首尾空白，中间的段落换行原样留着
    const text = doc.text.trim();
    if (!text) throw new HttpError(400, '这份资料是空的，没有可注入的内容');
    // 整篇上文上限放宽到 10 万字；进 prompt 时只取末尾 600 字作「上文」，不会撑爆
    const MAX = 100000;
    if ([...text].length > MAX) throw new HttpError(400, `这份资料超过 ${MAX} 字，请先精简`);

    const validPos = body.pos === 'start' || body.pos === 'end' || (typeof body.pos === 'string' && body.pos.startsWith('after:'));
    const pos = validPos ? String(body.pos) : 'end';
    // 重新注入 = 替换这一场的上文：先清掉旧的注入块（可能是老版本切出来的碎片），
    // 再整份插进去。这样从旧版升级后重新注入一次，就能把碎片合成一整段。
    repo.clearInjectedBlocks(db, sceneId);
    const blocks = repo.insertBlocksAt(db, sceneId, [{ role: 'note' as const, kind: 'prose' as const, text }], pos);
    sendJson(res, 201, { blocks, chars: [...text].length });
  });

  /* ------------------------------ 存档（M3） ------------------------------ */

  route('GET', /^\/api\/projects\/([^/]+)\/snapshots$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    sendJson(res, 200, { snapshots: repo.listProjectSnapshots(db, project.id) });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/snapshots$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const snap = repo.createProjectSnapshot(db, project.id, {
      label: body.label === undefined ? undefined : String(body.label),
      reason: 'manual',
    });
    sendJson(res, 201, { snapshot: snap });
  });

  /** 与"现在"对比：作者要的是"我这次改了哪几段"，不是两份 JSON 的 diff */
  route('GET', /^\/api\/snapshots\/([^/]+)\/diff$/, (m, req, res) => {
    const snap = repo.getProjectSnapshot(db, m[1]);
    if (!snap) throw new HttpError(404, '快照不存在');
    assertUnlocked(snap.meta.projectId, req);
    const now = repo.projectSnapshotData(db, snap.meta.projectId);
    sendJson(res, 200, { diff: diffSnapshot(snap.data, now), snapshot: snap.meta });
  });

  route('POST', /^\/api\/snapshots\/([^/]+)\/restore$/, (m, req, res) => {
    const snap = repo.getProjectSnapshot(db, m[1]);
    if (!snap) throw new HttpError(404, '快照不存在');
    assertUnlocked(snap.meta.projectId, req);
    // 恢复之前先给"现在"留一份：恢复本身是最容易让人后悔的操作
    const safety = repo.createProjectSnapshot(db, snap.meta.projectId, {
      label: '恢复前自动备份',
      reason: 'pre-restore',
    });
    const result = repo.restoreProjectSnapshot(db, snap.meta.projectId, snap.meta.id);
    sendJson(res, 200, { ...result, safetySnapshotId: safety.id });
  });

  route('DELETE', /^\/api\/snapshots\/([^/]+)$/, (m, req, res) => {
    const snap = repo.getProjectSnapshot(db, m[1]);
    if (!snap) throw new HttpError(404, '快照不存在');
    assertUnlocked(snap.meta.projectId, req);
    repo.deleteProjectSnapshot(db, snap.meta.id);
    sendJson(res, 200, { ok: true });
  });

  /* ------------------------------ 回收站 ------------------------------ */

  route('GET', /^\/api\/trash$/, (_m, _req, res) => {
    sendJson(res, 200, { projects: repo.listDeletedProjectCards(db).map(publicCard) });
  });

  route('POST', /^\/api\/trash\/([^/]+)\/restore$/, (m, _req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project || project.deletedAt === null) throw new HttpError(404, '回收站里没有这本');
    repo.restoreProject(db, project.id);
    sendJson(res, 200, { project: publicProject(project.id) });
  });

  /**
   * 彻底删除：从库里真的抹掉，不可恢复。
   *
   * 上着锁的书要口令。锁存在书本身那三列上，书进了回收站锁并没有跟着消失；
   * 「删到回收站要口令、从回收站彻底删不要」等于给锁留了一道后门——
   * 而彻底删除恰恰是唯一不可逆的那一步。
   */
  route('DELETE', /^\/api\/trash\/([^/]+)$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project || project.deletedAt === null) throw new HttpError(404, '回收站里没有这本');
    if (repo.getLock(db, project.id)) {
      const body = await jsonBody(req);
      checkPassword(project.id, String(body.password ?? ''));
    }
    repo.purgeProject(db, project.id);
    sendJson(res, 200, { ok: true });
  });

  /* ------------------------------ 存储位置 ------------------------------ */

  /**
   * 换位置这件事的三条规矩，界面上全靠这个 payload 把话说清楚：
   * 只复制不搬动、重启才生效、环境变量说了算的时候不让改。
   */
  let pendingDir: ChangeResult | null = null;

  const dirInfo = (): ResolvedDataDir =>
    opts.dataDirInfo ?? {
      dataDir: opts.dataDir,
      home: homeDir(),
      source: process.env.INKDESK_DATA ? 'env' : 'default',
      pointer: null,
      warning: null,
    };

  const dataDirPayload = () => {
    const info = dirInfo();
    return {
      dataDir: opts.dataDir,
      home: info.home,
      source: info.source,
      /** 环境变量指定的：界面上改不动，改了也不生效 */
      locked: info.source === 'env',
      pointer: info.pointer,
      warning: info.warning,
      /** 改完了还没重启：引擎手里攥着的还是旧库 */
      pending: pendingDir
        ? { dataDir: pendingDir.dataDir, previous: pendingDir.previous, mode: pendingDir.mode }
        : null,
      restartable: Boolean(opts.onRestart),
    };
  };

  const libraryBusy = (): boolean => {
    if (runningProjects.size > 0) return true;
    return jobOrder.some((id) => {
      const j = jobs.get(id);
      return j !== undefined && (j.status === 'queued' || j.status === 'running');
    });
  };

  route('GET', /^\/api\/data-dir$/, (_m, _req, res) => {
    sendJson(res, 200, dataDirPayload());
  });

  /** 只读探测：目标目录能不能用、该复制还是该指向。界面上每敲一个路径就问一次 */
  route('POST', /^\/api\/data-dir\/inspect$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const info = inspectTarget(String(body.target ?? ''), opts.dataDir);
    const pointer = dirInfo().pointer;
    if (info.mode === 'point' && pointer?.previous && samePath(pointer.previous, info.path)) {
      info.reason = `这是你上次换走之前的那座库，里面是旧数据。${info.reason}`;
    }
    sendJson(res, 200, { info, busy: libraryBusy() });
  });

  route('POST', /^\/api\/data-dir$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    if (dirInfo().source === 'env') {
      throw new HttpError(409, '当前作品库由环境变量 INKDESK_DATA 指定，改这里不会生效');
    }
    // 一次只改一处：连着改两次，第一次那座新库就成了没人认领的孤儿
    if (pendingDir) {
      throw new HttpError(409, `已经改到 ${pendingDir.dataDir} 了，重启之后才生效；想再改请先重启`);
    }
    const mode = body.mode === 'point' ? 'point' : 'copy';
    pendingDir = changeDataDir({
      db,
      current: opts.dataDir,
      home: dirInfo().home,
      target: String(body.target ?? ''),
      mode,
      busy: libraryBusy(),
    });
    sendJson(res, 200, { result: pendingDir, ...dataDirPayload() });
  });

  /** 桌面版：改完位置点一下就重启。命令行形态没有这回事，界面会让人手动重启 */
  route('POST', /^\/api\/restart$/, (_m, _req, res) => {
    if (!opts.onRestart) throw new HttpError(501, '当前不是桌面版，没法自己重启：请手动重启墨台');
    sendJson(res, 200, { ok: true });
    setTimeout(() => opts.onRestart?.(), 300);
  });

  /* ------------------------------ 磁盘占用 ------------------------------ */

  /** 备份会攒到几个 G，界面上得能看出来——否则"为什么我的盘满了"没人答得上来 */
  route('GET', /^\/api\/storage$/, (_m, _req, res) => {
    const dirs = ['', 'backups', 'covers', 'exports'].map((sub) => {
      const p = sub ? join(opts.dataDir, sub) : opts.dataDir;
      return { name: sub || 'data', bytes: sub ? dirSize(p) : topFilesSize(p) };
    });
    sendJson(res, 200, { dirs, total: dirs.reduce((n, d) => n + d.bytes, 0) });
  });

  /* ------------------------------ MOD 栈（M4） ------------------------------ */

  /**
   * 列表带"这一场到底生效没"：作用域是 MOD 最容易被误解的地方，
   * 只给一份静态列表，用户会以为"我明明开了它"。
   */
  route('GET', /^\/api\/projects\/([^/]+)\/mods$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sceneId = url.searchParams.get('sceneId');
    const all = repo.listMods(db, project.id);
    const pos = sceneId ? repo.scenePosition(db, sceneId) : null;
    const at = pos ?? { volumeId: null, chapterId: null, sceneId: null };
    const active = activeMods(all, at);
    const vars = {
      pov: project.pov,
      title: project.title,
      chapter: sceneId ? repo.chapterIdxOfScene(db, sceneId) + 1 : 1,
    };
    sendJson(res, 200, {
      mods: all.map((x) => ({
        ...x,
        active: active.some((a) => a.id === x.id),
        tokens: modTokens(x, vars),
        unresolved: unresolvedVars(x, vars),
      })),
      conflicts: detectConflicts(active),
      tokens: active.reduce((n, x) => n + modTokens(x, vars), 0),
      /** 没传 sceneId 时是"整本书视角"：作用域里的条目一律不生效 */
      scoped: Boolean(pos),
    });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/mods$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const input = modInput(body);
    if (!input.name?.trim() && !input.prompt?.trim()) {
      throw new HttpError(400, '至少给个名字或写一句提示词');
    }
    const mod = repo.createMod(db, project.id, { ...input, source: input.source ?? 'local' });
    sendJson(res, 201, { mod });
  });

  /** 「存为 MOD」：把当前这本书的配置整体打包成一个 MOD */
  route('POST', /^\/api\/projects\/([^/]+)\/mods\/from-config$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const name = String(body.name ?? '').trim();
    if (!name) throw new HttpError(400, '给这个 MOD 起个名字');
    const settings = readComposeSettings(resolvedFor(project.id));
    const presets: ModPresets = {};
    if (settings.prefix.trim()) presets.prefix = settings.prefix;
    if (settings.suffix.trim()) presets.suffix = settings.suffix;
    if (project.pov) presets.pov = project.pov;
    if (typeof settings.temperature === 'number') presets.temperature = settings.temperature;
    if (typeof settings.topP === 'number') presets.topP = settings.topP;

    const lore = body.includeLore
      ? repo.listEnabledLore(db, project.id).map((e) => ({
          kind: e.kind,
          title: e.title,
          keys: e.keys,
          trigger: e.trigger,
          body: e.body,
          priority: e.priority,
          enabled: true,
        }))
      : [];

    const mod = repo.createMod(db, project.id, {
      name,
      desc: String(body.desc ?? ''),
      // 提示词留空：这类 MOD 的内容全在 presets / lore 里，编一段说明就够了
      prompt: '',
      claims: project.pov ? ['pov'] : [],
      params: [],
      presets,
      lore,
      source: 'config',
    });
    sendJson(res, 201, { mod });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/mods\/import$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const pkg = (body.package ?? body) as unknown;
    if (!isModPackage(pkg)) throw new HttpError(400, '这不是一个 MOD 包（缺 format / name / prompt）');
    const mod = repo.createMod(db, project.id, {
      ...modInput(pkg as unknown as Record<string, unknown>),
      name: pkg.name,
      desc: pkg.desc ?? '',
      prompt: pkg.prompt,
      source: 'import',
    });
    sendJson(res, 201, { mod });
  });

  route('PATCH', /^\/api\/mods\/([^/]+)$/, async (m, req, res) => {
    const cur = repo.getMod(db, m[1]);
    if (!cur) throw new HttpError(404, 'MOD 不存在');
    assertUnlocked(cur.projectId, req);
    const body = await jsonBody(req);
    const mod = repo.updateMod(db, cur.id, modInput(body));
    sendJson(res, 200, { mod });
  });

  route('DELETE', /^\/api\/mods\/([^/]+)$/, (m, req, res) => {
    const cur = repo.getMod(db, m[1]);
    if (!cur) throw new HttpError(404, 'MOD 不存在');
    assertUnlocked(cur.projectId, req);
    repo.deleteMod(db, cur.id);
    sendJson(res, 200, { ok: true });
  });

  route('POST', /^\/api\/mods\/([^/]+)\/move$/, async (m, req, res) => {
    const cur = repo.getMod(db, m[1]);
    if (!cur) throw new HttpError(404, 'MOD 不存在');
    assertUnlocked(cur.projectId, req);
    const body = await jsonBody(req);
    const dir = body.dir === 'up' ? 'up' : 'down';
    sendJson(res, 200, { mod: repo.moveMod(db, cur.id, dir) });
  });

  route('GET', /^\/api\/mods\/([^/]+)\/export$/, (m, req, res) => {
    const cur = repo.getMod(db, m[1]);
    if (!cur) throw new HttpError(404, 'MOD 不存在');
    assertUnlocked(cur.projectId, req);
    sendJson(res, 200, { package: modPackage(cur), name: `${cur.name}.inkdesk-mod.json` });
  });

  /* --------------------------- .inkdesk 分享包 --------------------------- */

  route('GET', /^\/api\/projects\/([^/]+)\/package$/, (m, req, res) => {
    // 分享包里是整本书，锁着当然不能导
    assertUnlocked(m[1], req);
    const pkg = repo.exportProjectPackage(db, m[1]);
    const name = `${(pkg.project.title || '未命名').replace(/[\\/:*?"<>|]/g, '_')}.inkdesk`;
    sendJson(res, 200, { package: pkg, name });
  });

  route('POST', /^\/api\/projects\/import$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const pkg = (body.package ?? body) as unknown;
    if (!isProjectPackage(pkg)) throw new HttpError(400, '这不是 .inkdesk 作品包');
    const project = repo.importProjectPackage(db, pkg);
    sendJson(res, 201, { project });
  });

  /* ------------------------- 划词改写 / 审稿修稿 ------------------------- */

  /**
   * 改写提案。
   *
   * 只出提案，不落库：正文一个字都不动。接受走 /api/blocks/:id/apply-rewrite，
   * 那里会先给这一场存一份版本再改——"改坏了能回"要覆盖改写这条路。
   */
  route('POST', /^\/api\/rewrite$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const projectId = String(body.projectId ?? '');
    const blockId = String(body.blockId ?? '');
    const text = String(body.text ?? '').trim();
    const action = String(body.action ?? 'polish') as RewriteAction;
    if (!blockId || !text) throw new HttpError(400, '先选中要改的那几句');
    const block = repo.getBlock(db, blockId);
    if (!block) throw new HttpError(404, '这一段不存在');
    assertUnlocked(projectId || (repo.projectIdOfScene(db, block.sceneId) ?? ''), req);

    const project = projectId ? repo.getProject(db, projectId) : undefined;
    const ep = current(projectId || undefined);

    let after = '';
    let by: 'model' | 'local' = 'local';
    let note = '';

    if (ep.apiKey) {
      try {
        const p = buildRewritePrompt({
          action,
          text,
          context: block.text,
          hint: body.hint === undefined ? undefined : String(body.hint),
          pov: project?.pov,
        });
        const r = await chatOnce({
          baseUrl: ep.baseUrl,
          apiKey: ep.apiKey,
          model: ep.model,
          messages: [
            { role: 'system', content: p.system },
            { role: 'user', content: p.user },
          ],
          temperature: 0.5,
          maxTokens: Math.min(4000, Math.max(600, text.length * 4)),
          signal: clientGone(res).signal,
        });
        after = cleanRewriteOutput(r.text);
        if (after) by = 'model';
        else note = '模型没给出可用的改写';
      } catch (e) {
        note = `模型没接上：${(e as Error).message}`;
      }
    }

    if (by === 'local') {
      const local = localRewrite(action, text);
      after = local.text;
      note = note ? `${note}；${local.note}` : local.note;
    }

    sendJson(res, 200, {
      proposal: {
        blockId,
        action,
        before: text,
        after,
        by,
        note,
        /** 没改动就不必让人点接受 */
        changed: after.trim() !== text.trim(),
      },
    });
  });

  /** 接受提案：先存版本，再把原句换成新句。找不到原句就拒绝，不覆盖 */
  route('POST', /^\/api\/blocks\/([^/]+)\/apply-rewrite$/, async (m, req, res) => {
    const block = repo.getBlock(db, m[1]);
    if (!block) throw new HttpError(404, '这一段不存在');
    const projectId = repo.projectIdOfScene(db, block.sceneId) ?? '';
    assertUnlocked(projectId, req);
    const body = await jsonBody(req);
    const before = String(body.before ?? '');
    const after = String(body.after ?? '');
    const next = applyReplacement(block.text, before, after);
    if (next === null) {
      throw new HttpError(409, '原句在正文里找不到了（可能刚改过）。重新选一次再改。');
    }
    const versionId = repo.snapshotScene(db, block.sceneId, '改写前');
    repo.updateBlockText(db, block.id, next);
    sendJson(res, 200, { block: repo.getBlock(db, block.id), versionId });
  });

  /**
   * 批量改写：一章里的每一段都按同一个动作过一遍。
   *
   * 仍然只出提案，一个字都不落库；接受走 apply-rewrite（先存版本再改）。
   * 一次最多 12 段：这是同步请求，段数再多会撞上请求超时。
   */
  route('POST', /^\/api\/chapters\/([^/]+)\/batch-rewrite$/, async (m, req, res) => {
    const chapter = repo.getChapter(db, m[1]);
    if (!chapter) throw new HttpError(404, '章不存在');
    const projectId = repo.projectIdOfChapter(db, chapter.id) ?? '';
    assertUnlocked(projectId, req);

    const body = await jsonBody(req);
    const action = String(body.action ?? 'polish') as RewriteAction;
    const sceneId = body.sceneId ? String(body.sceneId) : '';
    const scenes = repo.listScenes(db, chapter.id).filter((s) => !sceneId || s.id === sceneId);
    const blocks = scenes
      .flatMap((s) => repo.listBlocks(db, s.id))
      .filter((b) => b.kind === 'prose' && !b.retracted && b.text.trim());
    if (!blocks.length) throw new HttpError(400, '这一章还没有正文');

    const limit = Math.max(1, Math.min(12, Number(body.limit) || 12));
    const targets = blocks.slice(0, limit);
    const ep = current(projectId || undefined);
    const project = repo.getProject(db, projectId);

    const proposals: Record<string, unknown>[] = [];
    const ctrl = clientGone(res);
    let stopped = false;
    for (const b of targets) {
      // 人走了就别再一段一段烧额度：这里最多 12 次调用，每次都是真金白银
      if (ctrl.signal.aborted) {
        stopped = true;
        break;
      }
      let after = '';
      let by: 'model' | 'local' = 'local';
      let note = '';

      if (ep.apiKey) {
        try {
          const p = buildRewritePrompt({ action, text: b.text, context: '', pov: project?.pov });
          const r = await chatOnce({
            baseUrl: ep.baseUrl,
            apiKey: ep.apiKey,
            model: ep.model,
            messages: [
              { role: 'system', content: p.system },
              { role: 'user', content: p.user },
            ],
            temperature: 0.5,
            maxTokens: Math.min(4000, Math.max(600, b.text.length * 4)),
            signal: ctrl.signal,
          });
          after = cleanRewriteOutput(r.text);
          if (after) by = 'model';
          else note = '模型没给出可用的改写';
        } catch (e) {
          note = `模型没接上：${(e as Error).message}`;
        }
      }
      if (by === 'local') {
        const local = localRewrite(action, b.text);
        after = local.text;
        note = note ? `${note}；${local.note}` : local.note;
      }

      proposals.push({
        blockId: b.id,
        action,
        before: b.text,
        after,
        by,
        note,
        changed: after.trim() !== b.text.trim(),
      });
    }

    sendJson(res, 200, {
      proposals,
      skipped: Math.max(0, blocks.length - targets.length),
      stopped,
      by: proposals.some((p) => p.by === 'model') ? 'model' : 'local',
    });
  });

  /** 章级审稿：出问题清单，不改一个字 */
  route('POST', /^\/api\/chapters\/([^/]+)\/review$/, async (m, req, res) => {
    const chapter = repo.getChapter(db, m[1]);
    if (!chapter) throw new HttpError(404, '章不存在');
    const projectId = repo.projectIdOfChapter(db, chapter.id) ?? '';
    assertUnlocked(projectId, req);

    const blocks = repo
      .listScenes(db, chapter.id)
      .flatMap((s) => repo.listBlocks(db, s.id))
      .filter((b) => b.kind === 'prose' && !b.retracted && b.text.trim())
      .map((b) => ({ id: b.id, text: b.text }));

    if (blocks.length === 0) throw new HttpError(400, '这一章还没有正文');

    const ep = current(projectId || undefined);
    let issues: ReviewIssue[] = [];
    let by: 'model' | 'local' = 'local';
    let note = '';

    if (ep.apiKey) {
      try {
        const p = buildReviewPrompt({ title: chapter.title ?? '未命名章', blocks });
        const r = await chatOnce({
          baseUrl: ep.baseUrl,
          apiKey: ep.apiKey,
          model: ep.model,
          messages: [
            { role: 'system', content: p.system },
            { role: 'user', content: p.user },
          ],
          temperature: 0.3,
          maxTokens: 1600,
          signal: clientGone(res).signal,
        });
        issues = parseReview(r.text, blocks);
        if (issues.length) by = 'model';
        else note = '模型没给出可用的意见';
      } catch (e) {
        note = `模型没接上：${(e as Error).message}`;
      }
    }

    if (by === 'local') {
      issues = localReview(blocks);
      note = note ? `${note}；现在只做了本地检查（重复句、超长段）` : '没有接模型：只做了本地检查（重复句、超长段）';
    }

    sendJson(res, 200, { issues, by, note, blocks: blocks.length });
  });

  /* ---------------------------- 拆场（M2.5） ---------------------------- */

  /**
   * 拆场：把"这一章要写什么"拆成若干场。
   *
   * 有 Key 就让模型拆，没有就按行切——两条路都返回同一个形状。
   * 只出草案，不落库：场名与每场概要作者要能改，改完再落。
   */
  route('POST', /^\/api\/chapters\/([^/]+)\/plan$/, async (m, req, res) => {
    const chapter = repo.getChapter(db, m[1]);
    if (!chapter) throw new HttpError(404, '章不存在');
    const body = await jsonBody(req);
    const brief = String(body.brief ?? '').trim();
    if (!brief) throw new HttpError(400, '先写一句"这一章要发生什么"');
    const count = Math.max(0, Math.min(12, Number(body.count) || 0));
    const wordsPerScene = Number(body.wordsPerScene) || 0;

    // 「按书切换提供商」在这条路上也得生效：以前这里取的是全局作用域，
    // 本书指定了别的端点，拆场却还在用全局那一个。
    const projectId = repo.projectIdOfChapter(db, chapter.id) ?? '';
    const ep = current(projectId || undefined);
    let raw = '';
    let modelError: string | undefined;
    if (ep.apiKey) {
      try {
        const p = buildScenePlanPrompt(brief, { count, wordsPerScene });
        const r = await chatOnce({
          baseUrl: ep.baseUrl,
          apiKey: ep.apiKey,
          model: ep.model,
          messages: [
            { role: 'system', content: p.system },
            { role: 'user', content: p.user },
          ],
          temperature: 0.4,
          maxTokens: 900,
          signal: clientGone(res).signal,
        });
        raw = r.text;
      } catch (e) {
        modelError = (e as Error).message;
      }
    }

    const plan = planFromRaw(raw, brief, { count, modelFailed: modelError });
    sendJson(res, 200, { ...plan, wordsPerScene: wordsPerScene || null });
  });

  /** 落库：建场 + 每场一个带概要的轮次。人确认每场时用的就是这些 turn */
  route('POST', /^\/api\/chapters\/([^/]+)\/plan\/apply$/, async (m, req, res) => {
    const chapter = repo.getChapter(db, m[1]);
    if (!chapter) throw new HttpError(404, '章不存在');
    const body = await jsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length) throw new HttpError(400, '一场都没有');
    const targetWords = Number(body.targetWords) || 800;

    const made = db.tx(() =>
      items.map((it) => {
        const raw = it as Record<string, unknown>;
        const scene = repo.createScene(db, {
          chapterId: chapter.id,
          title: String(raw.title ?? '').slice(0, 40) || undefined,
        });
        const turn = repo.createTurn(db, {
          sceneId: scene.id,
          mode: 'brief',
          input: String(raw.brief ?? ''),
          strength: 'balanced',
          segments: 1,
          targetWords,
          briefBlockId: null,
          model: null,
          params: null,
        });
        return { sceneId: scene.id, turnId: turn.id, title: scene.title, brief: turn.input };
      }),
    );
    sendJson(res, 201, { scenes: made });
  });

  /* -------------------------------- 记忆 -------------------------------- */

  /** 记忆的三个来源一次给全：界面上一屏就能看清"这一章他是什么状态、哪条线该收" */
  route('GET', /^\/api\/projects\/([^/]+)\/memory$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sceneId = url.searchParams.get('sceneId');
    const chapterIdx = sceneId
      ? repo.chapterIdxOfScene(db, sceneId)
      : Math.max(0, ...repo.listSummaries(db, project.id).map((s) => s.chapterIdx));
    const states = repo.listStates(db, project.id);
    const threads = repo.listThreads(db, project.id);
    const summaries = repo.listSummaries(db, project.id);
    sendJson(res, 200, {
      chapterIdx,
      states,
      threads,
      summaries,
      // 这一章实际会被带进去的那几条，直接算好给界面，避免前端再实现一遍规则
      current: {
        characters: pickStates(states, chapterIdx),
        digest: pickDigest(summaries, chapterIdx),
        threads: pickThreads(threads, chapterIdx),
      },
    });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/states$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const name = String(body.name ?? '').trim();
    const state = String(body.state ?? '').trim();
    if (!name) throw new HttpError(400, '得写是谁');
    if (!state) throw new HttpError(400, '得写这一刻他是什么状态');
    const chapterIdx =
      body.chapterIdx !== undefined
        ? Number(body.chapterIdx)
        : body.sceneId
          ? repo.chapterIdxOfScene(db, String(body.sceneId))
          : 0;
    sendJson(res, 201, { state: repo.addState(db, project.id, { name, state, chapterIdx, alive: body.alive !== false }) });
  });

  route('DELETE', /^\/api\/states\/([^/]+)$/, (m, req, res) => {
    const row = db.get<{ projectId: string }>('SELECT projectId FROM character_states WHERE id = ?', m[1]);
    if (!row) throw new HttpError(404, '快照不存在');
    assertUnlocked(row.projectId, req);
    repo.deleteState(db, m[1]);
    sendJson(res, 200, { ok: true });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/threads$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const body = await jsonBody(req);
    const title = String(body.title ?? '').trim();
    if (!title) throw new HttpError(400, '线索得有个名字');
    const openedAt =
      body.openedAt !== undefined
        ? Number(body.openedAt)
        : body.sceneId
          ? repo.chapterIdxOfScene(db, String(body.sceneId))
          : 0;
    const dueAt =
      body.dueAt === undefined || body.dueAt === null || body.dueAt === '' ? null : Number(body.dueAt);
    sendJson(res, 201, {
      thread: repo.createThread(db, project.id, { title, detail: String(body.detail ?? ''), openedAt, dueAt }),
    });
  });

  route('PATCH', /^\/api\/threads\/([^/]+)$/, async (m, req, res) => {
    const row = db.get<{ projectId: string }>('SELECT projectId FROM threads WHERE id = ?', m[1]);
    if (!row) throw new HttpError(404, '线索不存在');
    assertUnlocked(row.projectId, req);
    const body = await jsonBody(req);
    const sceneId = body.sceneId ? String(body.sceneId) : null;
    const next = repo.updateThread(db, m[1], {
      title: body.title === undefined ? undefined : String(body.title),
      detail: body.detail === undefined ? undefined : String(body.detail),
      status: isThreadStatus(body.status) ? body.status : undefined,
      dueAt: body.dueAt === undefined ? undefined : body.dueAt === null || body.dueAt === '' ? null : Number(body.dueAt),
      // 收线记在第几章：体检要说"第 3 章埋的、第 9 章收的"
      resolvedAt: sceneId ? repo.chapterIdxOfScene(db, sceneId) : undefined,
    });
    sendJson(res, 200, { thread: next });
  });

  route('DELETE', /^\/api\/threads\/([^/]+)$/, (m, req, res) => {
    const row = db.get<{ projectId: string }>('SELECT projectId FROM threads WHERE id = ?', m[1]);
    if (!row) throw new HttpError(404, '线索不存在');
    assertUnlocked(row.projectId, req);
    repo.deleteThread(db, m[1]);
    sendJson(res, 200, { ok: true });
  });

  /** 重算本地摘要。不调模型：摘要要快、要免费、要能随手重来 */
  route('POST', /^\/api\/scenes\/([^/]+)\/summary$/, async (m, req, res) => {
    const scene = repo.getScene(db, m[1]);
    if (!scene) throw new HttpError(404, '场景不存在');
    const pid = repo.projectIdOfScene(db, scene.id);
    if (!pid) throw new HttpError(404, '场景不属于任何作品');
    assertUnlocked(pid, req);
    const body = await jsonBody(req).catch(() => ({}) as Record<string, unknown>);
    const prose = repo
      .listBlocks(db, scene.id)
      .filter((b) => b.kind === 'prose' && !b.retracted)
      .map((b) => b.text)
      .join('\n');
    if (!prose.trim()) throw new HttpError(400, '这一场还没有成稿，没有可摘的内容');
    const text = localSummary(prose, Number(body.chars) > 0 ? Number(body.chars) : 220);
    sendJson(res, 200, {
      summary: repo.upsertSummary(db, {
        projectId: pid,
        sceneId: scene.id,
        chapterIdx: repo.chapterIdxOfScene(db, scene.id),
        text,
        source: 'local',
      }),
    });
  });

  /* -------------------------------- 体检 -------------------------------- */

  route('GET', /^\/api\/projects\/([^/]+)\/health$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const sceneId = url.searchParams.get('sceneId') ?? '';
    const chapterIdx = sceneId ? repo.chapterIdxOfScene(db, sceneId) : 0;
    const issues = checkHealth({
      chapterIdx,
      states: repo.listStates(db, project.id),
      threads: repo.listThreads(db, project.id),
      summaries: repo.listSummaries(db, project.id),
      lore: repo.listLore(db, project.id),
    });
    sendJson(res, 200, { issues, chapterIdx });
  });

  /* -------------------------------- 锁 -------------------------------- */

  route('POST', /^\/api\/projects\/([^/]+)\/lock$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    const body = await jsonBody(req);
    const password = String(body.password ?? '');
    if (password.length < MIN_PASSWORD) throw new HttpError(400, `口令至少 ${MIN_PASSWORD} 位`);
    // 已上锁的书改口令要先给旧口令，否则「上锁」就成了任何能点到这本书的人都能覆盖的装饰
    if (repo.getLock(db, project.id)) checkPassword(project.id, String(body.current ?? ''));
    repo.setLock(db, project.id, makeLockHash(password));
    dropTokens(project.id);
    sendJson(res, 200, { project: publicProject(project.id) });
  });

  route('POST', /^\/api\/projects\/([^/]+)\/unlock$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    if (!repo.getLock(db, project.id)) {
      // 本来就没锁：给个 ok，别让「解锁」变成一个会失败的按钮
      sendJson(res, 200, { token: null, locked: false });
      return;
    }
    checkPassword(project.id, String((await jsonBody(req)).password ?? ''));
    sendJson(res, 200, { token: issueToken(project.id), locked: true });
  });

  route('DELETE', /^\/api\/projects\/([^/]+)\/lock$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    if (repo.getLock(db, project.id)) {
      // 去锁要口令。忘记口令请见 docs：数据没有加密，可以用数据库工具清掉三列
      checkPassword(project.id, String((await jsonBody(req)).password ?? ''));
      repo.clearLock(db, project.id);
      dropTokens(project.id);
    }
    sendJson(res, 200, { project: publicProject(project.id) });
  });

  /* ----------------------------- 封面 ----------------------------- */

  const coverDir = join(opts.dataDir, 'covers');

  const dropCoverFile = (name: string | null): void => {
    if (!name) return;
    try {
      unlinkSync(join(coverDir, name));
    } catch {
      /* 文件已经不在了不算错误 */
    }
  };

  route('GET', /^\/api\/projects\/([^/]+)\/cover$/, (m, _req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project?.cover) throw new HttpError(404, '这本书还没有封面');
    const file = join(coverDir, project.cover);
    if (!existsSync(file)) throw new HttpError(404, '封面文件不见了');
    const ext = extname(file).slice(1);
    res.writeHead(200, {
      'content-type': ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg',
      // 文件名带时间戳，换了封面 URL 就换，所以可以长期缓存
      'cache-control': 'public, max-age=31536000, immutable',
    });
    createReadStream(file).pipe(res);
  });

  route('POST', /^\/api\/projects\/([^/]+)\/cover$/, async (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const ext = COVER_EXT[mime];
    if (!ext) throw new HttpError(415, '只收 png / jpeg / webp 图片');
    const buf = await readRaw(req);
    if (buf.length < 64) throw new HttpError(400, '图片是空的');

    mkdirSync(coverDir, { recursive: true });
    const name = `${project.id}-${Date.now()}.${ext}`;
    writeFileSync(join(coverDir, name), buf);
    dropCoverFile(project.cover);
    repo.setCover(db, project.id, name);
    sendJson(res, 200, { project: publicProject(project.id) });
  });

  route('DELETE', /^\/api\/projects\/([^/]+)\/cover$/, (m, _req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    dropCoverFile(project.cover);
    repo.setCover(db, project.id, null);
    sendJson(res, 200, { project: publicProject(project.id) });
  });

  /** 左边栏要的整棵树：卷 → 章 → 场景，一次给全，避免点一层查一次 */
  route('GET', /^\/api\/projects\/([^/]+)\/tree$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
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
    assertUnlocked(m[1], req);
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
    const now = current(projectId);
    const targetWords = Number(body.targetWords ?? settings.targetWords);
    const strength = (['strict', 'balanced', 'free'] as const).includes(body.strength as never)
      ? (body.strength as Turn['strength'])
      : settings.strength;
    const segmentsRaw = Number(body.segments ?? settings.segments);
    const segments = (segmentsRaw >= 3 ? 3 : segmentsRaw >= 2 ? 2 : 1) as 1 | 2 | 3;

    const turnId = crypto.randomUUID();
    const ctrl = clientGone(res);
    const derived = await deriveBeats({
      brief,
      mode,
      apiKey: now.demo ? null : now.apiKey,
      settings: { baseUrl: now.baseUrl, model: now.model },
      signal: ctrl.signal,
    });
    const parsed = parseBeats(derived.raw, 6);
    const drafts =
      derived.by === 'model' && parsed.beats.length
        ? parsed
        : { beats: roughBeats(brief), issues: ['按行粗略切分（没接模型）'] };

    const turn = repo.createTurn(db, {
      id: turnId,
      sceneId: scene.id,
      mode,
      input: brief,
      strength,
      segments,
      targetWords,
      briefBlockId: null,
      model: now.model,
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

    const ctrl = clientGone(res);

    const now = current(projectId);
    try {
      for await (const ev of generateBubble({
        db,
        projectId,
        sceneId: turn.sceneId,
        turnId: turn.id,
        apiKey: now.demo ? null : now.apiKey,
        endpoint: { baseUrl: now.baseUrl, model: now.model },
        providerId: now.providerId,
        demo: now.demo,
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
    // 接受即落一条摘要草稿：滚动摘要最怕"事后忘了补"，
    // 顺手写一条替换掉旧成本就行了
    const turn = repo.getTurn(db, m[1]);
    if (turn) {
      const scene = repo.getScene(db, turn.sceneId);
      const pid = scene ? repo.projectIdOfScene(db, scene.id) : null;
      const prose = repo
        .listBlocks(db, turn.sceneId)
        .filter((b) => b.kind === 'prose' && !b.retracted)
        .map((b) => b.text)
        .join('\n');
      if (scene && pid && prose.trim()) {
        const text = localSummary(prose);
        if (text) {
          repo.upsertSummary(db, {
            projectId: pid,
            sceneId: scene.id,
            chapterIdx: repo.chapterIdxOfScene(db, scene.id),
            text,
            source: 'local',
          });
        }
      }
    }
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

  /**
   * 块内局部替换：框选一段文字，改写成新文字或直接删掉（replacement=''）。
   *
   * start/end 是 JS 字符串下标（按 UTF-16 code unit，跟浏览器 Selection 的偏移一致）。
   * 只认注入的资料块（role='note'）——AI 产出的正文不走这条直改口，
   * 它的改动仍走「改写提案 → 人接受」那条链，避免把 AI 正文悄悄抹掉。
   * 既有块被别人改短导致越界时返回 409，让前端重新取一次全文再算偏移。
   */
  route('PATCH', /^\/api\/blocks\/([^/]+)\/splice$/, async (m, req, res) => {
    const block = repo.getBlock(db, m[1]);
    if (!block) throw new HttpError(404, '正文块不存在');
    if (block.role !== 'note') throw new HttpError(403, '只能局部修改注入的资料块');
    const projectId = repo.projectIdOfScene(db, block.sceneId);
    if (!projectId) throw new HttpError(404, '场景不存在');
    assertUnlocked(projectId, req);
    const body = await jsonBody(req);
    const start = Number(body.start);
    const end = Number(body.end);
    const replacement = typeof body.replacement === 'string' ? body.replacement : '';
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start)
      throw new HttpError(400, '选区下标不合法');
    const text = block.text;
    if (end > text.length) throw new HttpError(409, '正文已经变了，请重新框选');
    const next = text.slice(0, start) + replacement + text.slice(end);
    repo.updateBlockText(db, block.id, next);
    sendJson(res, 200, { ok: true, text: next });
  });

  /**
   * 删除注入的资料块：只认 role='note' 的块，AI 写出来的正文一个都不许从这里漏走。
   * 删完不重排 idx——idx 有空洞不影响 ORDER BY，也不影响 seamTail 取最后一段。
   */
  route('DELETE', /^\/api\/blocks\/([^/]+)$/, (m, req, res) => {
    const block = repo.getBlock(db, m[1]);
    if (!block) throw new HttpError(404, '正文块不存在');
    if (block.role !== 'note') throw new HttpError(403, '只能删除注入的资料块');
    const projectId = repo.projectIdOfScene(db, block.sceneId);
    if (!projectId) throw new HttpError(404, '场景不存在');
    assertUnlocked(projectId, req);
    repo.deleteBlock(db, block.id);
    sendJson(res, 200, { ok: true });
  });

  /* ----------------------------- 设置 ----------------------------- */

  route('GET', /^\/api\/settings$/, (m, req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // 空串要当"没有项目"：书架页没有当前作品，也得能拿到全局设置
    const projectId = url.searchParams.get('projectId') || undefined;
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
    // 必须把 overrides 一起回传：少了它，界面保存一次之后所有「已改 / 恢复」标记都会消失
    sendJson(res, 200, {
      values: resolved.values,
      source: resolved.source,
      issues: [...issues, ...resolved.issues],
      overrides: overrideMap(rows),
    });
  });

  /* --------------------------- 模型提供商 --------------------------- */

  /**
   * 提供商是账号级的：Ky 和端点属于"我这台机器"，不属于某一本书。
   * 所以列表永远是全局的，只有「当前用哪个」这一件事下放到 settings 的 model.provider。
   */
  const providerPayload = (projectId?: string) => {
    const now = current(projectId);
    return {
      providers: registry.list(now.providerId),
      activeId: now.providerId,
      model: now.model,
      demo: now.demo,
      issues: now.healed ? [`模型提供商 ${now.settings.provider} 已不存在，已改用 ${now.providerId}`] : [],
    };
  };

  /** model.provider 指空了就顺手改回来，别让下一次请求重新踩一遍 */
  const persistActive = () => {
    const now = current();
    if (now.healed && now.providerId) {
      repo.upsertSettings(db, [
        { scope: 'app', refId: '', key: 'model.provider', value: now.providerId, inherit: false },
      ]);
    }
  };

  route('GET', /^\/api\/providers$/, (m, req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    sendJson(res, 200, providerPayload(url.searchParams.get('projectId') || undefined));
  });

  route('POST', /^\/api\/providers$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const made = registry.create(body);

    // 当前那个还没配好、新建这个却能用了 —— 直接换过去。
    // 用户刚填完 Key 就发现还要再点一次「设为当前」，那是界面在跟自己较劲。
    const before = current();
    const activate = before.demo && made.hasKey;
    if (activate) {
      const patch = [
        { scope: 'app' as const, refId: '', key: 'model.provider', value: made.id, inherit: false },
      ];
      // 新这家不认识当前模型名时顺手换掉：否则第一次生成就是一次注定 404 的请求
      if (made.models[0] && !made.models.includes(before.model)) {
        patch.push({ scope: 'app' as const, refId: '', key: 'model.model', value: made.models[0], inherit: false });
      }
      repo.upsertSettings(db, patch);
    }
    sendJson(res, 200, { provider: made, activated: activate, ...providerPayload() });
  });

  route('PATCH', /^\/api\/providers\/([^/]+)$/, async (m, req, res) => {
    const body = await jsonBody(req);
    const saved = registry.update(decodeURIComponent(m[1]), body);
    sendJson(res, 200, { provider: saved, ...providerPayload() });
  });

  route('DELETE', /^\/api\/providers\/([^/]+)$/, (m, _req, res) => {
    const out = registry.remove(decodeURIComponent(m[1]));
    persistActive();
    sendJson(res, 200, { ...out, ...providerPayload() });
  });

  /**
   * 换一本书用它。切换只改设置，不动提供商本身。
   * 模型名一起带上：换到另一家还留着上一家的模型名，第一次生成必然 404。
   */
  route('POST', /^\/api\/providers\/([^/]+)\/activate$/, async (m, req, res) => {
    const body = await jsonBody(req).catch(() => ({}) as Record<string, unknown>);
    const id = decodeURIComponent(m[1]);
    const p = registry.get(id, id);
    if (!p) throw new HttpError(404, '这家提供商不存在');

    const patch = [
      { scope: 'app' as const, refId: '', key: 'model.provider', value: p.id, inherit: false },
    ];
    const wanted = typeof body.model === 'string' ? body.model.trim() : '';
    const model = wanted || p.models[0] || '';
    if (model) patch.push({ scope: 'app' as const, refId: '', key: 'model.model', value: model, inherit: false });
    repo.upsertSettings(db, patch);

    sendJson(res, 200, providerPayload());
  });

  /**
   * 试一下这套配置能不能用。
   *
   * 先 GET /models（便宜、不花 token，还能顺手把可选模型列出来）；
   * 有的端点不实现 /models，就退一步发一次 max_tokens:1 的对话——
   * 花掉几个 token，但"能不能真出字"这件事只有真发一次才知道。
   */
  route('POST', /^\/api\/models\/test$/, async (_m, req, res) => {
    const body = await jsonBody(req);
    const baseUrl = String(body.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!baseUrl) throw new HttpError(400, '接口地址是空的');

    /**
     * 已存的 Key 只发给"它本来所属的那个地址"。
     *
     * 以前这里是 `body.apiKey || keyOf(providerId) || current().apiKey`：
     * baseUrl 由请求体随便填，Key 却从库里兜底取——于是任何能向本机发请求的
     * 网页，只要 POST 一个自己的地址，就能把当前启用提供商的 Key 拿走。
     * （守卫拦掉了跨站请求，但这是第二道：即使守卫被绕过，Key 也不会外流。）
     *
     * 现在：只有 baseUrl 与该提供商已保存的地址一致，才允许用已存的 Key。
     * 地址对不上就是"用户想试一个新端点"，那他得自己把 Key 填进来。
     */
    const norm = (u: string): string => u.trim().replace(/\/+$/, '').toLowerCase();
    const want = norm(baseUrl);
    let key = String(body.apiKey ?? '').trim();
    let keyNote = '';
    if (!key) {
      const saved = body.providerId ? registry.get(String(body.providerId)) : null;
      const active = current();
      if (saved && norm(saved.baseUrl) === want) key = registry.keyOf(String(body.providerId));
      else if (norm(active.baseUrl) === want) key = active.apiKey;
      else keyNote = '这个地址和已保存的不一样，所以没带已存的 Key——要试它请自己填一遍';
    }

    const model = String(body.model ?? '').trim();
    const headers: Record<string, string> = { accept: 'application/json' };
    if (key) headers.authorization = `Bearer ${key}`;
    const started = Date.now();

    const describe = (status: number, text: string): string => {
      if (status === 401 || status === 403) return `Key 不被接受（${status}）`;
      if (status === 404) return `接口地址不对（404）——baseUrl 不该带 /chat/completions`;
      return `${status}：${text.slice(0, 160).replace(/\s+/g, ' ')}`;
    };

    try {
      const r = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(15000) });
      const text = await r.text();
      if (r.ok) {
        let models: string[] = [];
        try {
          const j = JSON.parse(text) as { data?: { id?: unknown }[]; models?: { name?: unknown }[] };
          // OpenAI 兼容端点给 data[].id；Ollama 给 models[].name
          models = (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
          if (!models.length) models = (j.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean);
        } catch {
          /* 有的端点回 200 但不是 JSON，能连上就算过 */
        }
        sendJson(res, 200, {
          ok: true,
          via: 'models',
          latencyMs: Date.now() - started,
          models: models.sort(),
          message: model && models.length && !models.includes(model) ? `连上了，但列表里没有 ${model}` : '连上了',
          note: keyNote || undefined,
        });
        return;
      }

      // 401 直接报，别再往下试（再发一次也只是再被拒一次）
      if (r.status === 401 || r.status === 403) {
        sendJson(res, 200, { ok: false, via: 'models', latencyMs: Date.now() - started, models: [], message: describe(r.status, text), note: keyNote || undefined });
        return;
      }

      if (!model) {
        sendJson(res, 200, {
          ok: false,
          via: 'models',
          latencyMs: Date.now() - started,
          models: [],
          message: `${describe(r.status, text)}；填上模型名可以再试一次`,
          note: keyNote || undefined,
        });
        return;
      }

      const c = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false }),
        signal: AbortSignal.timeout(30000),
      });
      const cText = await c.text();
      sendJson(res, 200, {
        ok: c.ok,
        via: 'chat',
        latencyMs: Date.now() - started,
        models: [],
        message: c.ok ? '连上了（用一次极小的对话验的）' : describe(c.status, cText),
        note: keyNote || undefined,
      });
    } catch (e) {
      const err = e as Error;
      const msg = err.name === 'TimeoutError' ? '15 秒没回应，地址或网络不通' : err.message;
      sendJson(res, 200, { ok: false, via: 'none', latencyMs: Date.now() - started, models: [], message: msg, note: keyNote || undefined });
    }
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
    // 这条要自己补锁：它走 query 而不是路径，分发处反查不到归属作品。
    // 而它吐的是完整的 system + user，等于把正文和记忆摊开——最不该漏的一条。
    assertUnlocked(repo.projectIdOfScene(db, sceneId) ?? '', req);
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
    // 导出就是整本正文，锁着当然不能导
    assertUnlocked(m[1], req);
    const url = new URL(req.url ?? '/', 'http://localhost');
    const format = url.searchParams.get('format') ?? 'txt';
    const tree = repo.loadExportProject(db, m[1]);
    if (!tree) throw new HttpError(404, '作品不存在');
    const name = (tree.title || '未命名').replace(/[\\/:*?"<>|]/g, '_');
    const indent = url.searchParams.get('indent') === '1';

    // epub 走二进制：它是个 zip，不能当字符串写，也不能再过一遍 utf8 编码
    if (format === 'epub') {
      const bytes = buildEpub(tree, {
        template: url.searchParams.get('template') ?? undefined,
        author: url.searchParams.get('author') ?? undefined,
        sceneHeadings: url.searchParams.get('scenes') === '1',
      });
      const file = `${name}.epub`;
      writeFileSync(join(opts.dataDir, 'exports', file), bytes);
      res.writeHead(200, {
        'content-type': 'application/epub+zip',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file)}`,
      });
      res.end(Buffer.from(bytes));
      return;
    }

    let body: string;
    let ext: string;
    let type: string;
    if (format === 'md' || format === 'markdown') {
      body = toMarkdown(tree, { indent });
      ext = 'md';
      type = 'text/markdown; charset=utf-8';
    } else {
      body = toPlainText(tree, { indent });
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

  /* ------------------------- 多角色同台（M6） ------------------------- */

  /**
   * 同一场让几个写法各写一版，并排比较。
   *
   * 候选一律**先标成丢弃**：笔轨每写完一版都会把正文落成块，
   * 三版同时在场里，导出与气泡都会变成一稿三份。
   * 所以先把它们都收起来，作者挑中哪一版再放哪一版出来。
   *
   * 一次请求串行写完（上限 3 个角色、每场 2000 字）：再长会撞上 Node 的
   * 请求超时。要写更长的同台，走编排（那里是任务队列，不怕挂）。
   */
  route('POST', /^\/api\/scenes\/([^/]+)\/cast$/, async (m, req, res) => {
    const scene = repo.getScene(db, m[1]);
    if (!scene) throw new HttpError(404, '场景不存在');
    const projectId = repo.projectIdOfScene(db, scene.id) ?? '';
    assertUnlocked(projectId, req);

    const body = await jsonBody(req);
    const brief = String(body.brief ?? '').trim();
    if (!brief) throw new HttpError(400, '先写一句"这一场要发生什么"');
    const cast = (Array.isArray(body.cast) ? body.cast : [])
      .map((c) => ({ name: String((c as Record<string, unknown>)?.name ?? '').trim(), persona: String((c as Record<string, unknown>)?.persona ?? '').trim() }))
      .filter((c) => c.name)
      .slice(0, 3);
    if (cast.length < 2) throw new HttpError(400, '至少两个角色才叫同台');
    const targetWords = Math.max(200, Math.min(2000, Number(body.targetWords) || 800));

    const ctrl = clientGone(res);
    const now = current(projectId);

    const derived = await deriveBeats({
      brief,
      mode: 'brief',
      apiKey: now.demo ? null : now.apiKey,
      settings: { baseUrl: now.baseUrl, model: now.model },
      signal: ctrl.signal,
    });
    const parsed = parseBeats(derived.raw, 6);
    const drafts = derived.by === 'model' && parsed.beats.length ? parsed.beats : roughBeats(brief);

    const candidates: Record<string, unknown>[] = [];
    for (const c of cast) {
      const turn = repo.createTurn(db, {
        sceneId: scene.id,
        mode: 'brief',
        input: brief,
        strength: 'balanced',
        segments: 1,
        targetWords,
        briefBlockId: null,
        model: now.model,
        params: null,
      });
      repo.replaceBeats(db, turn.id, toBeats(drafts, () => crypto.randomUUID()));
      const briefBlock = repo.appendBlock(db, { sceneId: scene.id, role: 'user', kind: 'brief', text: brief, turnId: turn.id });
      db.run('UPDATE turns SET briefBlockId = ? WHERE id = ?', briefBlock.id, turn.id);

      let blockId = '';
      let chars = 0;
      let error = '';
      for await (const ev of generateBubble({
        db,
        projectId,
        sceneId: scene.id,
        turnId: turn.id,
        apiKey: now.demo ? null : now.apiKey,
        endpoint: { baseUrl: now.baseUrl, model: now.model },
        providerId: now.providerId,
        demo: now.demo,
        signal: ctrl.signal,
        demoDelayMs: 0,
        extraSuffix: `【这一版的写法 · ${c.name}】${c.persona || '（作者没写具体要求）'}`,
      })) {
        if (ev.t === 'error') error = ev.message;
        if (ev.t === 'done') {
          blockId = ev.blockId;
          chars = ev.chars;
        }
      }
      if (blockId) repo.setBlockRetracted(db, blockId, true);
      candidates.push({
        name: c.name,
        persona: c.persona,
        turnId: turn.id,
        blockId,
        chars,
        error,
        text: blockId ? (repo.getBlock(db, blockId)?.text ?? '') : '',
      });
    }

    sendJson(res, 200, { candidates, demo: now.demo });
  });

  /** 挑一版：选中的放出来，其余的保持丢弃；都不选就是全丢 */
  route('POST', /^\/api\/scenes\/([^/]+)\/cast\/pick$/, async (m, req, res) => {
    const scene = repo.getScene(db, m[1]);
    if (!scene) throw new HttpError(404, '场景不存在');
    const projectId = repo.projectIdOfScene(db, scene.id) ?? '';
    assertUnlocked(projectId, req);

    const body = await jsonBody(req);
    const blockIds = (Array.isArray(body.blockIds) ? body.blockIds : []).map(String);
    const keep = body.keep ? String(body.keep) : '';
    if (keep && !blockIds.includes(keep)) throw new HttpError(400, '要留的那一版不在候选里');

    db.tx(() => {
      for (const id of blockIds) repo.setBlockRetracted(db, id, id !== keep);
      if (keep) {
        const block = repo.getBlock(db, keep);
        if (block?.turnId) repo.setTurnAccepted(db, block.turnId, true);
      }
    });
    repo.touchProject(db, projectId);
    sendJson(res, 200, { ok: true, kept: keep || null });
  });

  /* --------------------------- 风格学习（M6） --------------------------- */

  /**
   * 把这本书已经写出来的正文统计成一张文风卡。
   *
   * 只读、不过模型：句长、段长、对白密度、标点习惯都是数得出来的，
   * 没必要花钱让模型"感觉"一遍——它感觉出来的多半是"克制、有画面感"这种废话。
   * 取的正文字范围和导出完全一致，所以统计的就是读者看到的那批字。
   */
  route('GET', /^\/api\/projects\/([^/]+)\/style$/, (m, req, res) => {
    const project = repo.getProject(db, m[1]);
    if (!project) throw new HttpError(404, '作品不存在');
    assertUnlocked(project.id, req);
    const style = projectStyle(db, project.id);
    if (!style) throw new HttpError(404, '作品不存在');
    sendJson(res, 200, style);
  });

  /* ------------------------------ 编排（M5） ------------------------------ */

  /**
   * 任务队列。
   *
   * 只活在进程内存里，不落库：任务死了就死了，不留半截状态让人猜。
   * 而"写了一半"这件事本身是安全的——每一步都走笔轨，笔轨自己会先存版本，
   * 编排前还整本留了回退点。落库反而会多出一种"任务说完成了、库里其实没有"的错。
   *
   * 一本书同时只跑一个任务：两个任务同时写同一章会互相覆盖正文。
   */
  const jobs = new Map<string, AgentJob>();
  const jobOrder: string[] = [];
  const jobCtrls = new Map<string, AbortController>();
  const runningProjects = new Set<string>();

  const jobView = (job: AgentJob) => ({
    ...job,
    progress: progress(job),
    summary: jobSummary(job),
    stalled: isStalled(job, Date.now()),
  });

  const pump = (projectId: string): void => {
    if (runningProjects.has(projectId)) return;
    const next = jobOrder
      .map((id) => jobs.get(id))
      .find((j): j is AgentJob => j !== undefined && j.projectId === projectId && j.status === 'queued');
    if (!next) return;

    runningProjects.add(projectId);
    const ctrl = new AbortController();
    jobCtrls.set(next.id, ctrl);
    const now = current(projectId);
    void runJob(next, {
      db,
      endpoint: { baseUrl: now.baseUrl, model: now.model, apiKey: now.apiKey, demo: now.demo },
      signal: ctrl.signal,
      emit: (j) => {
        jobs.set(j.id, j);
      },
    }).finally(() => {
      jobCtrls.delete(next.id);
      runningProjects.delete(projectId);
      pump(projectId);
    });
  };

  const jobOf = (id: string, req: IncomingMessage): AgentJob => {
    const job = jobs.get(id);
    if (!job) throw new HttpError(404, '任务不存在（服务重启过的话，队列是空的）');
    assertUnlocked(job.projectId, req);
    return job;
  };

  /** 发一个任务：只排队，不等它跑完——一章要写几分钟，HTTP 不能挂着 */
  route('POST', /^\/api\/projects\/([^/]+)\/agent\/jobs$/, async (m, req, res) => {
    assertUnlocked(m[1], req);
    const body = await jsonBody(req);
    const chapterId = String(body.chapterId ?? '');
    const chapter = repo.getChapter(db, chapterId);
    if (!chapter) throw new HttpError(404, '章不存在');
    if (repo.projectIdOfChapter(db, chapter.id) !== m[1]) throw new HttpError(400, '这一章不属于这本书');
    const brief = String(body.brief ?? '').trim();
    if (!brief) throw new HttpError(400, '先写一句"这一章要发生什么"');

    const job = newJob({
      id: crypto.randomUUID(),
      projectId: m[1],
      chapterId: chapter.id,
      chapterTitle: chapter.title?.trim() || `第 ${chapter.idx + 1} 章`,
      brief,
      targetWords: Number(body.targetWords) || 800,
      count: Number(body.count) || 0,
      budget: Number(body.budget) || 0,
      autoFix: body.autoFix !== false,
      now: Date.now(),
    });
    jobs.set(job.id, job);
    jobOrder.push(job.id);
    pump(m[1]);
    sendJson(res, 201, { job: jobView(jobs.get(job.id)!) });
  });

  route('GET', /^\/api\/projects\/([^/]+)\/agent\/jobs$/, (m, req, res) => {
    assertUnlocked(m[1], req);
    const list = jobOrder
      .map((id) => jobs.get(id))
      .filter((j): j is AgentJob => j !== undefined && j.projectId === m[1])
      .reverse()
      .map(jobView);
    sendJson(res, 200, { jobs: list });
  });

  route('GET', /^\/api\/agent\/jobs\/([^/]+)$/, (m, req, res) => {
    sendJson(res, 200, { job: jobView(jobOf(m[1], req)) });
  });

  route('POST', /^\/api\/agent\/jobs\/([^/]+)\/cancel$/, (m, req, res) => {
    const job = jobOf(m[1], req);
    jobCtrls.get(job.id)?.abort();
    // 还在排队的没有控制器，直接标掉
    if (job.status === 'queued') jobs.set(job.id, cancelJob(job, Date.now()));
    sendJson(res, 200, { job: jobView(jobs.get(job.id)!) });
  });

  /** 续跑：只跑没做完的步骤。已完成的步骤不会重做（否则会重复写） */
  route('POST', /^\/api\/agent\/jobs\/([^/]+)\/resume$/, (m, req, res) => {
    const job = jobOf(m[1], req);
    if (job.status === 'running' || job.status === 'queued') throw new HttpError(409, '这个任务还在跑');
    if (job.status === 'cancelled') throw new HttpError(409, '已取消的任务不能续跑，重新发一个');
    const next = resetForResume(job, Date.now());
    jobs.set(next.id, next);
    pump(next.projectId);
    sendJson(res, 200, { job: jobView(jobs.get(next.id)!) });
  });

  /** 终审通过：把这次写出来的轮次都标成接受 */
  route('POST', /^\/api\/agent\/jobs\/([^/]+)\/accept$/, (m, req, res) => {
    const job = jobOf(m[1], req);
    if (job.status === 'running' || job.status === 'queued') throw new HttpError(409, '还在跑，写完再终审');
    let accepted = 0;
    db.tx(() => {
      for (const a of job.artifacts) {
        repo.setTurnAccepted(db, a.turnId, true);
        accepted += 1;
      }
    });
    repo.touchProject(db, job.projectId);
    sendJson(res, 200, { ok: true, accepted });
  });

  /**
   * 终审不通过：整章退回去。
   *
   * 顺序不能反：先删这次新建的场，再恢复快照。
   * 快照恢复是按"章序号 / 场序号"对齐的，它看不见旧快照里没有的场；
   * 反过来做，恢复会把旧文字写进马上要删掉的场，然后那些场被删掉——白恢复一场。
   */
  route('POST', /^\/api\/agent\/jobs\/([^/]+)\/reject$/, (m, req, res) => {
    const job = jobOf(m[1], req);
    if (job.status === 'running' || job.status === 'queued') throw new HttpError(409, '还在跑，先取消');
    if (!job.snapshotId) throw new HttpError(400, '这个任务没有回退点');

    let restored = { restored: 0, removed: 0, created: 0 };
    db.tx(() => {
      for (const a of job.artifacts) repo.deleteScene(db, a.sceneId);
      for (const id of job.memoryIds.states) repo.deleteState(db, id);
      for (const id of job.memoryIds.threads) repo.deleteThread(db, id);
      for (const id of job.memoryIds.resolved) repo.updateThread(db, id, { status: 'open', resolvedAt: null });
      restored = repo.restoreProjectSnapshot(db, job.projectId, job.snapshotId!);
    });
    repo.touchProject(db, job.projectId);
    sendJson(res, 200, { ok: true, scenes: job.artifacts.length, ...restored });
  });

  /** 内联 diff：这次编排相对于回退点改了什么，按场给 */
  route('GET', /^\/api\/agent\/jobs\/([^/]+)\/diff$/, (m, req, res) => {
    const job = jobOf(m[1], req);
    if (!job.snapshotId) throw new HttpError(400, '这个任务没有回退点');
    const before = repo.getProjectSnapshot(db, job.snapshotId);
    if (!before) throw new HttpError(404, '回退点已经不在了');
    const after = repo.projectSnapshotData(db, job.projectId);
    sendJson(res, 200, { diff: diffSnapshot(before.data, after, { linesPerScene: 8 }) });
  });

  /* ----------------------------- 静态资源 ----------------------------- */

  /**
   * 页面 CSP。
   *
   * 只在引擎自己发页面时加（生产形态）；开发模式下页面是 Vite 发的，
   * 它靠内联脚本做 HMR，加了会直接白屏。
   *
   * `style-src` 留着 'unsafe-inline'：打包后的样式是运行时插进来的 <style>，
   * 去掉它界面就没样式了。脚本没有这个豁免——'self' 足够。
   */
  const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

  const serveStatic = (pathname: string, res: ServerResponse): boolean => {
    if (!opts.staticDir) return false;
    const root = resolve(opts.staticDir);
    const file = resolve(join(root, pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')));
    if (!file.startsWith(root)) return false;
    const target = existsSync(file) && statSync(file).isFile() ? file : join(root, 'index.html');
    if (!existsSync(target)) return false;
    const type = MIME[extname(target)] ?? 'application/octet-stream';
    const isHtml = type.startsWith('text/html');
    res.writeHead(200, {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      ...(isHtml ? { 'content-security-policy': CSP } : {}),
    });
    createReadStream(target).pipe(res);
    return true;
  };

  /**
   * 这个 id 属于哪本书。
   *
   * 路径里任何一段都可能是资源 id（UUID），所以挨个查：先查作品本身，
   * 再查"挂在场景/作品下面的东西"。查不到就返回 null——说明这个 id 不是
   * 资源（是 `api`、`plan` 这种保留字），交给路由自己处理。
   *
   * 全部走主键/索引查询，本机 SQLite 上是一次请求几微秒的开销，
   * 换来的是"新加路由不用记得写 assertUnlocked"。
   */
  const ownerOf = (id: string): string | null => {
    if (!id || id.length > 64) return null;
    if (repo.getProject(db, id)) return id;
    const direct = (table: string): string | null =>
      db.get<{ projectId: string }>(`SELECT projectId FROM ${table} WHERE id = ?`, id)?.projectId ?? null;
    const viaScene = (table: string): string | null => {
      const row = db.get<{ sceneId: string }>(`SELECT sceneId FROM ${table} WHERE id = ?`, id);
      return row ? repo.projectIdOfScene(db, row.sceneId) : null;
    };
    return (
      direct('lore_entries') ??
      direct('reference_docs') ??
      direct('mods') ??
      direct('snapshots') ??
      direct('character_states') ??
      direct('threads') ??
      direct('summaries') ??
      repo.projectIdOfScene(db, id) ??
      repo.projectIdOfChapter(db, id) ??
      viaScene('blocks') ??
      viaScene('turns') ??
      viaScene('versions') ??
      jobs.get(id)?.projectId ??
      null
    );
  };

  /** 默认上锁：不在豁免清单里的路由，路径与查询串里的 id 都要过锁 */
  const guardLock = (url: URL, req: IncomingMessage): void => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (isExempt(method, url.pathname)) return;
    const ids = pathIds(url.pathname);
    for (const key of ['sceneId', 'projectId', 'chapterId', 'turnId']) {
      const v = url.searchParams.get(key);
      if (v) ids.push(v);
    }
    for (const id of ids) {
      const pid = ownerOf(id);
      if (pid && repo.getLock(db, pid) && !unlocked(pid, req)) {
        throw new HttpError(423, '这本书上着锁，先解锁再打开');
      }
    }
  };

  // port 传 0 时实际端口由系统分配，listen 回调里才能拿到；回调一定先于第一个请求
  let actualPort = opts.port;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (serveStatic(url.pathname, res)) return;
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('墨台引擎已启动。界面在开发模式下由 Vite 提供。');
        return;
      }
      // 三道横切守卫：来源 → 请求体类型 → 锁。都必须在进路由之前过完
      assertLocalRequest(req, {
        port: actualPort,
        extraPorts: opts.devVitePort === undefined ? [] : [opts.devVitePort],
      });
      assertBodyType(req);
      guardLock(url, req);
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
      const status =
        e instanceof HttpError
          ? e.status
          : e instanceof ConfigError
            ? e.status
            : e instanceof DataDirError
              ? e.status
              : e instanceof GuardError
                ? e.status
                : 500;
      sendJson(res, status, { error: (e as Error).message });
    }
  });

  return new Promise((ok) => {
    server.listen(opts.port, '127.0.0.1', () => {
      // port 传 0 时由系统分配，必须把实际端口回传，否则壳子不知道往哪儿开窗
      const addr = server.address();
      const actual = typeof addr === 'object' && addr ? addr.port : opts.port;
      actualPort = actual;
      ok({
        port: actual,
        close() {
          try {
            snapshotNow(db, join(opts.dataDir, 'backups'), 'exit');
          } catch (e) {
            // 不挡退出，但要说清楚这次没备份上——静默丢弃会让人误以为有后路
            console.warn(`退出备份没做成：${(e as Error).message}`);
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
 *
 * 实现已挪进 `core/beats/parse.ts` 的 `roughBeats`：编排（M5）与单轮生成
 * 共用一份，两处各写一套迟早会漂。
 */

/* ------------------------------ MOD 栈（M4） ------------------------------ */

/** MOD 的写入口：只认得出来的字段，其余一律丢掉（导入的包可能是手搓的 JSON） */
function modInput(body: Record<string, unknown>): ModInput {
  const out: ModInput = {};
  if (body.name !== undefined) out.name = String(body.name);
  if (body.desc !== undefined) out.desc = String(body.desc);
  if (body.prompt !== undefined) out.prompt = String(body.prompt);
  if (body.claims !== undefined) {
    out.claims = Array.isArray(body.claims) ? body.claims.map((c) => String(c).trim()).filter(Boolean) : [];
  }
  if (body.params !== undefined) {
    out.params = Array.isArray(body.params)
      ? body.params
          .map((p) => {
            const o = (p ?? {}) as Record<string, unknown>;
            const kind = o.kind === 'text' ? 'text' : 'number';
            return {
              key: String(o.key ?? '').trim(),
              label: String(o.label ?? o.key ?? '').trim(),
              kind: kind as 'number' | 'text',
              value: kind === 'text' ? String(o.value ?? '') : Number(o.value) || 0,
              min: o.min === undefined ? undefined : Number(o.min),
              max: o.max === undefined ? undefined : Number(o.max),
              step: o.step === undefined ? undefined : Number(o.step),
              hint: o.hint === undefined ? undefined : String(o.hint),
            };
          })
          .filter((p) => p.key)
      : [];
  }
  if (body.presets !== undefined) {
    const p = (body.presets ?? {}) as Record<string, unknown>;
    const presets: ModPresets = {};
    if (p.prefix !== undefined) presets.prefix = String(p.prefix);
    if (p.suffix !== undefined) presets.suffix = String(p.suffix);
    if (p.pov !== undefined) presets.pov = String(p.pov);
    if (p.temperature !== undefined) presets.temperature = Number(p.temperature);
    if (p.topP !== undefined) presets.topP = Number(p.topP);
    out.presets = presets;
  }
  if (body.lore !== undefined) {
    out.lore = Array.isArray(body.lore)
      ? body.lore.map((x) => {
          const o = (x ?? {}) as Record<string, unknown>;
          return {
            kind: String(o.kind ?? 'setting'),
            title: String(o.title ?? ''),
            keys: Array.isArray(o.keys) ? o.keys.map((k) => String(k).trim()).filter(Boolean) : [],
            trigger: String(o.trigger ?? 'auto'),
            body: String(o.body ?? ''),
            priority: Number(o.priority) || 0,
            enabled: o.enabled === undefined ? true : Boolean(o.enabled),
          };
        })
      : [];
  }
  if (body.scope !== undefined) {
    const s = (body.scope ?? {}) as Record<string, unknown>;
    const scope: ModScope = {};
    if (s.volumeId) scope.volumeId = String(s.volumeId);
    if (s.chapterId) scope.chapterId = String(s.chapterId);
    if (s.sceneId) scope.sceneId = String(s.sceneId);
    out.scope = scope;
  }
  if (body.idx !== undefined) out.idx = Number(body.idx) || 0;
  if (body.enabled !== undefined) out.enabled = Boolean(body.enabled);
  if (body.source !== undefined) out.source = String(body.source) as ModEntry['source'];
  return out;
}

/** 导出成单文件：给人看的字段名，不带 id / projectId / 时间戳 */
function modPackage(m: ModEntry): ModPackage {
  return {
    format: 'inkdesk-mod',
    version: 1,
    name: m.name,
    desc: m.desc,
    prompt: m.prompt,
    claims: m.claims,
    params: m.params,
    presets: m.presets,
    lore: m.lore,
  };
}
