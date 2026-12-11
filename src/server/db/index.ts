import type { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { MIGRATIONS, SCHEMA_VERSION } from './schema.js';

/**
 * 用 createRequire 拿 node:sqlite，而不是静态 import。
 *
 * 两个原因：① 测试跑在 Vite 里，静态 import 'node:sqlite' 会被它去掉
 * `node:` 前缀去找 npm 包 "sqlite"，直接报模块不存在；② 这是内置模块，
 * 用 require 拿反而更明确地告诉打包器"别管我"。
 *
 * 打包成 CJS（桌面版）时没有 import.meta.url，得退回 __filename——
 * 两种形态都要能跑，所以这里分支判断而不是写死。
 */
const moduleUrl =
  typeof __filename === 'string' ? pathToFileURL(__filename).href : import.meta.url;
const nodeRequire = createRequire(moduleUrl);
const { DatabaseSync } = nodeRequire('node:sqlite') as { DatabaseSync: typeof DatabaseSyncCtor };


export type SqlValue = string | number | bigint | null | Uint8Array;

export interface Db {
  readonly file: string;
  readonly sql: InstanceType<typeof DatabaseSync>;
  all<T = Record<string, unknown>>(sql: string, ...params: SqlValue[]): T[];
  get<T = Record<string, unknown>>(sql: string, ...params: SqlValue[]): T | undefined;
  run(sql: string, ...params: SqlValue[]): void;
  /** 事务：抛异常自动回滚。repo 里凡是"多表一起改"都必须走它 */
  tx<T>(fn: () => T): T;
  close(): void;
}

export function openDb(file: string): Db {
  const sql = new DatabaseSync(file);
  // WAL：写作时界面在不停地读，生成在不停地写，不隔离会互相卡
  sql.exec('PRAGMA journal_mode = WAL');
  sql.exec('PRAGMA foreign_keys = ON');
  sql.exec('PRAGMA synchronous = NORMAL');
  sql.exec('PRAGMA busy_timeout = 5000');

  let depth = 0;
  const db: Db = {
    file,
    sql,
    all<T>(q: string, ...p: SqlValue[]): T[] {
      return sql.prepare(q).all(...p) as unknown as T[];
    },
    get<T>(q: string, ...p: SqlValue[]): T | undefined {
      return sql.prepare(q).get(...p) as unknown as T | undefined;
    },
    run(q: string, ...p: SqlValue[]): void {
      sql.prepare(q).run(...p);
    },
    tx<T>(fn: () => T): T {
      if (depth > 0) return fn(); // 嵌套事务并入外层，避免 SAVEPOINT 越写越乱
      depth++;
      sql.exec('BEGIN IMMEDIATE');
      try {
        const r = fn();
        sql.exec('COMMIT');
        return r;
      } catch (e) {
        try {
          sql.exec('ROLLBACK');
        } catch {
          /* 已经回滚过就算了 */
        }
        throw e;
      } finally {
        depth--;
      }
    },
    close() {
      sql.close();
    },
  };
  return db;
}

/**
 * 把 WAL 里的内容落回主库文件。
 *
 * 库是 WAL 模式：最近的写入先躺在 `inkdesk.db-wal` 里，主文件可能落后好几分钟。
 * 而备份是 `copyFileSync(db.file)` —— 只拷主文件。没落回去的那部分**不会进备份**，
 * 迁移前备份和退出备份都是这样，于是"出了问题按备份恢复"会悄悄丢掉最近写的内容。
 *
 * TRUNCATE 会把 wal 文件清空，所以复制出来的那个文件自己就是完整的一份，
 * 恢复时不需要再配一个 -wal。
 *
 * 失败就抛：宁可没有备份，也不要一份看起来是好的备份。
 *
 * 注意 `PRAGMA` 的 busy 不是异常——db.sql.exec 会照常返回成功，所以必须读返回的
 * busy 列。以前就是"exec 没抛 = 合并成功"，别人占着日志时照样复制，
 * 备份里缺最近写的内容，真要回滚时才发现。
 */
function checkpoint(db: Db): void {
  const r = db.get<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)');
  if (!r || r.busy !== 0) throw new Error('WAL 合并失败：还有连接占着日志');
}

export interface MigrateResult {
  from: number;
  to: number;
  applied: string[];
  backup: string | null;
}

/**
 * 迁移 + 迁移前快照。
 *
 * 快照必须在改表之前做，而且必须"先复制成功再动手"——迁移失败还能退回原库。
 * 这是唯一一类"做错了就从数据层面无法挽回"的操作，比任何功能都值得小心。
 */
export function migrate(db: Db, opts: { backupDir?: string; keep?: number } = {}): MigrateResult {
  const row = db.get<{ user_version: number }>('PRAGMA user_version');
  const from = row?.user_version ?? 0;
  const pending = MIGRATIONS.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  if (pending.length === 0) return { from, to: from, applied: [], backup: null };

  let backup: string | null = null;
  if (opts.backupDir && from > 0 && existsSync(db.file) && statSync(db.file).size > 0) {
    // 合并不成就整次迁移报错：没有可靠备份就不动表结构
    checkpoint(db);
    mkdirSync(opts.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backup = join(opts.backupDir, `${stamp}-before-v${pending[pending.length - 1].version}.db`);
    copyFileSync(db.file, backup);
    pruneBackups(opts.backupDir, opts.keep ?? 20);
  }

  const applied: string[] = [];
  db.tx(() => {
    for (const m of pending) {
      db.sql.exec(m.sql);
      db.sql.exec(`PRAGMA user_version = ${m.version}`);
      applied.push(`${m.version}_${m.name}`);
    }
  });

  return { from, to: SCHEMA_VERSION, applied, backup };
}

/** 只留最近 N 份，否则 backups/ 会无声地涨到几个 G */
export function pruneBackups(dir: string, keep = 20): string[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.db'))
    .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  const removed: string[] = [];
  for (const x of files.slice(keep)) {
    try {
      unlinkSync(join(dir, x.f));
      removed.push(x.f);
    } catch {
      /* 删不掉就算了，不能因为清理失败而挡住启动 */
    }
  }
  return removed;
}

/** 退出时的整库快照（和迁移前快照同一套目录） */
export function snapshotNow(db: Db, dir: string, tag = 'exit'): string {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = join(dir, `${stamp}-${tag}.db`);
  checkpoint(db); // 同上：不落 WAL 的话，这份备份会缺最近写的内容
  copyFileSync(db.file, dest);
  pruneBackups(dir, 20);
  return dest;
}
