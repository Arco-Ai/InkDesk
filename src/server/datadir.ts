import { homedir, platform } from 'node:os';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { openDb, type Db } from './db/index.js';
import { SCHEMA_VERSION } from './db/schema.js';

/**
 * 存储位置：默认在哪、怎么改、改完怎么生效。
 *
 * 一句话：**库可以搬，但"记着库在哪"的那张纸条永远留在默认位置。**
 *
 * 默认位置（`home`）是钉死的 ASCII 路径，它同时是 Electron 的 userData——
 * Chromium 的缓存目录不能有中文，钉死是必须的。作品库本身不挑路径，
 * 所以真正要"自由更改"的是库的位置，不是 home。
 *
 * 于是启动时的解析顺序是：
 *   1. `INKDESK_DATA` 环境变量 —— 调试与自动化用，界面上明说"由环境变量指定"；
 *   2. `home/data-dir.json` 指针 —— 作者在界面上改过位置；
 *   3. `home` 本身 —— 默认。
 *
 * 三条硬规矩，改位置这件事全靠它们兜底：
 *   - **只复制，不搬动**。旧位置一个字节都不删。要删，用户自己去删。
 *   - **先验后写指针**。复制完必须把新库打开数一遍，对不上就不写指针——
 *     宁可这次白干，也不能让下次启动指向一个坏库。
 *   - **重启才生效**。引擎手里攥着已打开的库和内存里的任务队列，热切换是自找麻烦。
 */

/** 库里到底有哪些东西。Chromium 的缓存目录（Cache、GPUCache…）不在此列，不跟着搬 */
const LIBRARY_FILES = ['inkdesk.db', 'inkdesk.db-wal', 'secrets.json'];
const LIBRARY_DIRS = ['backups', 'covers', 'exports'];

export interface DataDirPointer {
  version: 1;
  dataDir: string;
  /** 换位置之前那座库在哪。留着是为了让人反悔时知道去哪儿找 */
  previous: string | null;
  changedAt: string;
}

export type DataDirSource = 'env' | 'pointer' | 'default';

export interface ResolvedDataDir {
  dataDir: string;
  home: string;
  source: DataDirSource;
  pointer: DataDirPointer | null;
  /** 指针指向的目录不见了：退回默认位置，但必须让人看见 */
  warning: string | null;
}

export class DataDirError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** 默认位置。`INKDESK_HOME` 只给测试和排查用：让指针文件不落到真库上 */
export function homeDir(): string {
  if (process.env.INKDESK_HOME) return resolve(process.env.INKDESK_HOME);
  const appData =
    platform() === 'win32'
      ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : join(homedir(), '.config');
  return join(appData, 'InkDesk');
}

export function pointerFile(home: string): string {
  return join(home, 'data-dir.json');
}

export function readPointer(home: string): DataDirPointer | null {
  const file = pointerFile(home);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<DataDirPointer>;
    if (typeof raw.dataDir !== 'string' || !raw.dataDir.trim()) return null;
    return {
      version: 1,
      dataDir: resolve(raw.dataDir),
      previous: typeof raw.previous === 'string' ? raw.previous : null,
      changedAt: typeof raw.changedAt === 'string' ? raw.changedAt : '',
    };
  } catch {
    // 指针坏了当没有：退回默认位置，而不是把整个应用卡在启动阶段
    return null;
  }
}

export function writePointer(home: string, dataDir: string, previous: string | null): DataDirPointer {
  const pointer: DataDirPointer = {
    version: 1,
    dataDir: resolve(dataDir),
    previous,
    changedAt: new Date().toISOString(),
  };
  mkdirSync(home, { recursive: true });
  writeFileSync(pointerFile(home), `${JSON.stringify(pointer, null, 2)}\n`, 'utf8');
  return pointer;
}

/** 启动时用：环境变量 > 指针 > 默认 */
export function resolveDataDir(): ResolvedDataDir {
  const home = homeDir();
  if (process.env.INKDESK_DATA) {
    return {
      dataDir: resolve(process.env.INKDESK_DATA),
      home,
      source: 'env',
      pointer: readPointer(home),
      warning: null,
    };
  }
  const pointer = readPointer(home);
  if (pointer) {
    if (existsSync(pointer.dataDir)) {
      return { dataDir: pointer.dataDir, home, source: 'pointer', pointer, warning: null };
    }
    return {
      dataDir: home,
      home,
      source: 'default',
      pointer,
      warning: `上次把作品库换到了 ${pointer.dataDir}，但那个目录现在不见了，已退回默认位置。`,
    };
  }
  return { dataDir: home, home, source: 'default', pointer: null, warning: null };
}

/* ------------------------------ 目标目录检查 ------------------------------ */

export type SwitchMode = 'copy' | 'point' | 'blocked';

export interface TargetInfo {
  path: string;
  exists: boolean;
  /** copy=把现在的库复制过去；point=指向一座已有的库；blocked=不能这么改 */
  mode: SwitchMode;
  /** blocked 的原因，或 point 时要人看见的那句提醒 */
  reason: string;
  hasLibrary: boolean;
  /** 目标里那座库的规模（point 模式） */
  projects: number | null;
  userVersion: number | null;
  /** copy 模式要搬多少字节 / 目标盘还剩多少 */
  bytes: number;
  free: number | null;
  sameAsCurrent: boolean;
}

export function samePath(a: string, b: string): boolean {
  const x = resolve(a);
  const y = resolve(b);
  return platform() === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** a 是不是 b 的子孙目录（含相等）。搬库时两边互相包含都会出事：要么递归拷自己，要么把库拷进库里 */
function isInside(a: string, b: string): boolean {
  const rel = relative(resolve(b), resolve(a));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function isLibraryDir(dir: string): boolean {
  return existsSync(join(dir, 'inkdesk.db'));
}

function dirBytes(dir: string, depth = 0): number {
  if (depth > 6 || !existsSync(dir)) return 0;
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
      total += it.isDirectory() ? dirBytes(p, depth + 1) : statSync(p).size;
    } catch {
      /* 单个文件读不到就跳过：算大小不该因为一个坏文件整页打不开 */
    }
  }
  return total;
}

/** 要搬走的字节数：只有库里那几样，不含 Chromium 缓存 */
export function libraryBytes(dir: string): number {
  let total = 0;
  for (const f of LIBRARY_FILES) {
    const p = join(dir, f);
    if (existsSync(p)) {
      try {
        total += statSync(p).size;
      } catch {
        /* 忽略 */
      }
    }
  }
  for (const d of LIBRARY_DIRS) total += dirBytes(join(dir, d));
  return total;
}

/** 目标盘剩余空间。目标还不存在就往上找第一个存在的祖先目录 */
function freeBytes(target: string): number | null {
  let dir = resolve(target);
  for (let i = 0; i < 12; i++) {
    if (existsSync(dir)) break;
    const up = resolve(dir, '..');
    if (up === dir) return null;
    dir = up;
  }
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

function probeLibrary(dir: string): { projects: number; userVersion: number } | null {
  let db: Db | null = null;
  try {
    db = openDb(join(dir, 'inkdesk.db'));
    const row = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM projects');
    const ver = db.get<{ user_version: number }>('PRAGMA user_version');
    return { projects: Number(row?.n ?? 0), userVersion: Number(ver?.user_version ?? 0) };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function blocked(path: string, reason: string, extra: Partial<TargetInfo> = {}): TargetInfo {
  return {
    path,
    exists: existsSync(path),
    mode: 'blocked',
    reason,
    hasLibrary: false,
    projects: null,
    userVersion: null,
    bytes: 0,
    free: null,
    sameAsCurrent: false,
    ...extra,
  };
}

/**
 * 目标目录能不能用、该怎么用。
 *
 * 界面上每敲一个路径就调一次，所以它必须便宜而且不改动任何东西：
 * 只读、只探测，不建目录、不写文件。
 */
export function inspectTarget(target: string, current: string): TargetInfo {
  const raw = String(target ?? '').trim();
  if (!raw) return blocked('', '先填一个目录');
  const path = resolve(raw);

  if (samePath(path, current)) {
    return blocked(path, '这就是现在的位置', { sameAsCurrent: true });
  }
  if (isInside(path, current)) {
    return blocked(path, '不能放在当前作品库里面：那会把自己拷进自己');
  }
  if (isInside(current, path)) {
    return blocked(path, '当前位置在这个目录里面：换过去之后旧库会被包在新库里，备份会越滚越大');
  }
  if (existsSync(path) && !statSync(path).isDirectory()) {
    return blocked(path, '这是一个文件，不是目录');
  }

  const has = isLibraryDir(path);
  if (has) {
    const probe = probeLibrary(path);
    if (!probe) return blocked(path, '这个目录里有一座作品库，但打不开', { hasLibrary: true });
    if (probe.userVersion > SCHEMA_VERSION) {
      return blocked(path, `这座库比当前版本还新（v${probe.userVersion}），换过去会读不了`, {
        hasLibrary: true,
        projects: probe.projects,
        userVersion: probe.userVersion,
      });
    }
    return {
      path,
      exists: true,
      mode: 'point',
      reason: `这个目录里已经有一座作品库（${probe.projects} 本书）。选它会换成那座库，现在这座一个字都不会动。`,
      hasLibrary: true,
      projects: probe.projects,
      userVersion: probe.userVersion,
      bytes: 0,
      free: freeBytes(path),
      sameAsCurrent: false,
    };
  }

  const bytes = libraryBytes(current);
  const free = freeBytes(path);
  if (free !== null && free < bytes * 1.05) {
    return blocked(path, `这个盘只剩 ${fmtBytes(free)}，放不下 ${fmtBytes(bytes)} 的作品库`, {
      bytes,
      free,
    });
  }
  return {
    path,
    exists: existsSync(path),
    mode: 'copy',
    reason: existsSync(path) ? '这个目录是空的，可以把作品库复制过来' : '这个目录还不存在，会新建一个',
    hasLibrary: false,
    projects: null,
    userVersion: null,
    bytes,
    free,
    sameAsCurrent: false,
  };
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/* -------------------------------- 切换 -------------------------------- */

export interface ChangeInput {
  db: Db;
  current: string;
  home: string;
  target: string;
  /** 必须是 inspectTarget 给出的那个模式：防止"以为是复制，其实指向了别人的库" */
  mode: 'copy' | 'point';
  /** 有任务在跑就不换：复制期间库在写，拷出来的会是一份撕裂的库 */
  busy: boolean;
}

export interface ChangeResult {
  dataDir: string;
  previous: string;
  mode: 'copy' | 'point';
  bytes: number;
  files: number;
  projects: number;
  pointer: DataDirPointer;
}

function copyDir(from: string, to: string): number {
  let n = 0;
  mkdirSync(to, { recursive: true });
  for (const it of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, it.name);
    const dest = join(to, it.name);
    if (it.isDirectory()) {
      n += copyDir(src, dest);
    } else if (it.isFile()) {
      copyFileSync(src, dest);
      n++;
    }
  }
  return n;
}

function copyLibrary(from: string, to: string): { files: number; bytes: number } {
  mkdirSync(to, { recursive: true });
  let files = 0;
  for (const f of LIBRARY_FILES) {
    const src = join(from, f);
    if (!existsSync(src)) continue;
    copyFileSync(src, join(to, f));
    files++;
  }
  for (const d of LIBRARY_DIRS) {
    const src = join(from, d);
    if (existsSync(src)) files += copyDir(src, join(to, d));
  }
  return { files, bytes: libraryBytes(to) };
}

export function changeDataDir(input: ChangeInput): ChangeResult {
  const { db, current, home, mode, busy } = input;
  if (busy) throw new DataDirError(409, '有任务正在跑，等它结束再换位置');

  const info = inspectTarget(input.target, current);
  if (info.mode === 'blocked') throw new DataDirError(400, info.reason);
  if (info.mode !== mode) {
    throw new DataDirError(409, mode === 'point' ? '这个目录里没有作品库，不能直接指向它' : '这个目录里已经有一座作品库，要选它请用"指向已有的库"');
  }

  if (mode === 'copy') {
    // WAL 先折进主文件：否则拷过去的可能只是"截至上次检查点"的那一半
    try {
      db.sql.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      /* 折不进去也照拷：后面还要开库数一遍，对不上就不会写指针 */
    }
    const copied = copyLibrary(current, info.path);

    // 验：把新库打开数一遍。作品数或版本对不上，就是拷坏了
    const before = {
      projects: Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM projects')?.n ?? 0),
      userVersion: Number(db.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0),
    };
    const after = probeLibrary(info.path);
    if (!after) {
      throw new DataDirError(500, '复制完了，但新位置上的库打不开。指针没有改，还是原来那座库。');
    }
    if (after.projects !== before.projects || after.userVersion !== before.userVersion) {
      throw new DataDirError(
        500,
        `复制出来的新库对不上（书 ${after.projects}/${before.projects} 本，版本 v${after.userVersion}/v${before.userVersion}）。指针没有改，还是原来那座库。`,
      );
    }
    const pointer = writePointer(home, info.path, current);
    return {
      dataDir: info.path,
      previous: current,
      mode,
      bytes: copied.bytes,
      files: copied.files,
      projects: after.projects,
      pointer,
    };
  }

  const probe = probeLibrary(info.path);
  if (!probe) throw new DataDirError(500, '那座库打不开，指针没有改');
  const pointer = writePointer(home, info.path, current);
  return {
    dataDir: info.path,
    previous: current,
    mode,
    bytes: 0,
    files: 0,
    projects: probe.projects,
    pointer,
  };
}
