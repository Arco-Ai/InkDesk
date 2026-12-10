import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import {
  changeDataDir,
  DataDirError,
  inspectTarget,
  pointerFile,
  readPointer,
  resolveDataDir,
  writePointer,
} from '../src/server/datadir.js';

/**
 * 存储位置：真库 + 真文件系统。
 *
 * 这块是"做错了会让人以为自己的书没了"的地方，所以验的不是好不好看，是三条底线：
 *   ① 旧位置一个字节都不动；
 *   ② 新位置上的库必须能打开、数得对，对不上就不写指针；
 *   ③ 指针没写之前，下次启动还是原来那座库。
 */

let root: string;
let home: string;
let current: string;
let db: Db;
const saved = { home: process.env.INKDESK_HOME, data: process.env.INKDESK_DATA };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'inkdesk-datadir-'));
  home = join(root, 'home');
  current = join(root, 'library');
  mkdirSync(home, { recursive: true });
  mkdirSync(current, { recursive: true });
  mkdirSync(join(current, 'backups'), { recursive: true });
  mkdirSync(join(current, 'covers'), { recursive: true });
  mkdirSync(join(current, 'exports'), { recursive: true });
  writeFileSync(join(current, 'secrets.json'), '{"providers":{}}', 'utf8');
  writeFileSync(join(current, 'covers', 'a.png'), 'png', 'utf8');
  writeFileSync(join(current, 'exports', '长夜.epub'), 'epub', 'utf8');

  db = openDb(join(current, 'inkdesk.db'));
  migrate(db, { backupDir: join(current, 'backups') });
  repo.createProject(db, { title: '长夜' }, SCHEMA_VERSION);
  repo.createProject(db, { title: '第二本' }, SCHEMA_VERSION);

  process.env.INKDESK_HOME = home;
  delete process.env.INKDESK_DATA;
});

afterEach(() => {
  try {
    db.close();
  } catch {
    /* 已经关过了 */
  }
  if (saved.home === undefined) delete process.env.INKDESK_HOME;
  else process.env.INKDESK_HOME = saved.home;
  if (saved.data === undefined) delete process.env.INKDESK_DATA;
  else process.env.INKDESK_DATA = saved.data;
});

describe('解析顺序', () => {
  it('什么都没有：默认位置', () => {
    const r = resolveDataDir();
    expect(r.source).toBe('default');
    expect(r.dataDir).toBe(home);
    expect(r.pointer).toBeNull();
  });

  it('有指针：跟着指针走', () => {
    writePointer(home, current, null);
    const r = resolveDataDir();
    expect(r.source).toBe('pointer');
    expect(r.dataDir).toBe(current);
    expect(r.pointer?.dataDir).toBe(current);
  });

  it('环境变量压过指针', () => {
    writePointer(home, current, null);
    process.env.INKDESK_DATA = join(root, 'env-lib');
    const r = resolveDataDir();
    expect(r.source).toBe('env');
    expect(r.dataDir).toBe(join(root, 'env-lib'));
  });

  it('指针指向的目录不见了：退回默认，但必须说出来', () => {
    writePointer(home, join(root, '没了'), null);
    const r = resolveDataDir();
    expect(r.source).toBe('default');
    expect(r.dataDir).toBe(home);
    expect(r.warning).toContain('没了');
  });

  it('指针文件坏了：当没有，不卡启动', () => {
    writeFileSync(pointerFile(home), '{ 这不是 JSON', 'utf8');
    expect(readPointer(home)).toBeNull();
    expect(resolveDataDir().source).toBe('default');
  });
});

describe('目标目录检查', () => {
  it('就是当前位置：拦掉', () => {
    const info = inspectTarget(current, current);
    expect(info.mode).toBe('blocked');
    expect(info.sameAsCurrent).toBe(true);
  });

  it('放在当前库里面：拦掉（不能把自己拷进自己）', () => {
    const info = inspectTarget(join(current, 'inner'), current);
    expect(info.mode).toBe('blocked');
    expect(info.reason).toContain('里面');
  });

  it('当前位置在目标里面：拦掉', () => {
    const info = inspectTarget(root, current);
    expect(info.mode).toBe('blocked');
  });

  it('空目录：复制，并报出要搬多少', () => {
    const info = inspectTarget(join(root, 'new'), current);
    expect(info.mode).toBe('copy');
    expect(info.bytes).toBeGreaterThan(0);
    expect(info.hasLibrary).toBe(false);
  });

  it('目录还不存在：也是复制', () => {
    const info = inspectTarget(join(root, '还没有', '更深'), current);
    expect(info.mode).toBe('copy');
    expect(info.exists).toBe(false);
  });

  it('已经有一座库：指向，并数出有几本书', () => {
    const other = join(root, 'other');
    mkdirSync(other, { recursive: true });
    const odb = openDb(join(other, 'inkdesk.db'));
    migrate(odb);
    repo.createProject(odb, { title: '别人的书' }, SCHEMA_VERSION);
    odb.close();

    const info = inspectTarget(other, current);
    expect(info.mode).toBe('point');
    expect(info.projects).toBe(1);
    expect(info.userVersion).toBe(SCHEMA_VERSION);
  });

  it('那座库打不开：拦掉', () => {
    const bad = join(root, 'bad');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'inkdesk.db'), '这不是数据库', 'utf8');
    expect(inspectTarget(bad, current).mode).toBe('blocked');
  });

  it('给的是个文件：拦掉', () => {
    const f = join(root, 'file.txt');
    writeFileSync(f, 'x', 'utf8');
    expect(inspectTarget(f, current).mode).toBe('blocked');
  });

  it('空字符串：拦掉', () => {
    expect(inspectTarget('   ', current).mode).toBe('blocked');
  });
});

describe('切换：复制', () => {
  it('复制过去 + 写指针，旧位置一个字都不动', () => {
    const target = join(root, '新位置');
    const result = changeDataDir({ db, current, home, target, mode: 'copy', busy: false });

    expect(result.mode).toBe('copy');
    expect(result.projects).toBe(2);
    expect(result.files).toBeGreaterThan(0);

    // 新位置是一座完整的库
    expect(existsSync(join(target, 'inkdesk.db'))).toBe(true);
    expect(existsSync(join(target, 'secrets.json'))).toBe(true);
    expect(existsSync(join(target, 'covers', 'a.png'))).toBe(true);
    expect(existsSync(join(target, 'exports', '长夜.epub'))).toBe(true);

    // 旧位置原样还在
    expect(existsSync(join(current, 'inkdesk.db'))).toBe(true);
    expect(existsSync(join(current, 'covers', 'a.png'))).toBe(true);

    // 指针记着新位置，也记着旧位置
    const pointer = readPointer(home)!;
    expect(pointer.dataDir).toBe(target);
    expect(pointer.previous).toBe(current);
    expect(resolveDataDir().dataDir).toBe(target);
  });

  it('新库能打开、书数与版本都对得上', () => {
    const target = join(root, 'new');
    changeDataDir({ db, current, home, target, mode: 'copy', busy: false });
    const copy = openDb(join(target, 'inkdesk.db'));
    const n = copy.get<{ n: number }>('SELECT COUNT(*) AS n FROM projects');
    const v = copy.get<{ user_version: number }>('PRAGMA user_version');
    expect(Number(n?.n)).toBe(2);
    expect(Number(v?.user_version)).toBe(SCHEMA_VERSION);
    copy.close();
  });

  it('有任务在跑：不换，指针也不写', () => {
    const target = join(root, 'new');
    expect(() => changeDataDir({ db, current, home, target, mode: 'copy', busy: true })).toThrow(DataDirError);
    expect(readPointer(home)).toBeNull();
  });

  it('目标已经有库，却说"复制"：拦掉（不能悄悄覆盖别人的库）', () => {
    const other = join(root, 'other');
    mkdirSync(other, { recursive: true });
    const odb = openDb(join(other, 'inkdesk.db'));
    migrate(odb);
    odb.close();

    expect(() => changeDataDir({ db, current, home, target: other, mode: 'copy', busy: false })).toThrow(
      /指向/,
    );
    expect(readPointer(home)).toBeNull();
  });

  it('拦掉的目标：不复制也不写指针', () => {
    expect(() => changeDataDir({ db, current, home, target: current, mode: 'copy', busy: false })).toThrow(
      DataDirError,
    );
    expect(readPointer(home)).toBeNull();
  });

  it('中文路径 + 空格都能用', () => {
    const target = join(root, '我的 作品库');
    const result = changeDataDir({ db, current, home, target, mode: 'copy', busy: false });
    expect(result.dataDir).toBe(target);
    expect(existsSync(join(target, 'inkdesk.db'))).toBe(true);
  });
});

describe('切换：指向已有的库', () => {
  it('只写指针，一个字节都不拷', () => {
    const other = join(root, 'other');
    mkdirSync(other, { recursive: true });
    const odb = openDb(join(other, 'inkdesk.db'));
    migrate(odb);
    repo.createProject(odb, { title: '别人的书' }, SCHEMA_VERSION);
    odb.close();

    const result = changeDataDir({ db, current, home, target: other, mode: 'point', busy: false });
    expect(result.mode).toBe('point');
    expect(result.files).toBe(0);
    expect(result.projects).toBe(1);
    expect(readPointer(home)?.dataDir).toBe(other);
    // 那边除了原有的库，什么都没多出来
    expect(existsSync(join(other, 'covers'))).toBe(false);
  });

  it('目录里没有库却说"指向"：拦掉', () => {
    expect(() => changeDataDir({ db, current, home, target: join(root, '空的'), mode: 'point', busy: false })).toThrow(
      /没有作品库/,
    );
    expect(readPointer(home)).toBeNull();
  });
});

describe('指针文件', () => {
  it('写得出来、读得回去', () => {
    const p = writePointer(home, current, join(root, 'old'));
    const raw = JSON.parse(readFileSync(pointerFile(home), 'utf8')) as { dataDir: string };
    expect(raw.dataDir).toBe(current);
    expect(readPointer(home)).toEqual(p);
  });

  it('home 还不存在也能写', () => {
    const fresh = join(root, 'brand-new-home');
    writePointer(fresh, current, null);
    expect(existsSync(pointerFile(fresh))).toBe(true);
  });
});
