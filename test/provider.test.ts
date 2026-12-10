import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { ConfigError, ProviderRegistry } from '../src/server/services/provider-registry.js';
import { checkProviderId, needsKeyFor, normalizeBaseUrl } from '../src/shared/providers.js';

let dir: string;
let db: Db;
let reg: ProviderRegistry;
let secrets: string;

const readSecrets = () => JSON.parse(readFileSync(secrets, 'utf8')) as { providers?: Record<string, string> };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'inkdesk-prov-'));
  db = openDb(join(dir, 'inkdesk.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  secrets = join(dir, 'secrets.json');
  reg = new ProviderRegistry(db, secrets);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const seed = () => reg.seedFromLegacy({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });

describe('提供商标识', () => {
  it('接受小写字母开头的 id', () => {
    expect(checkProviderId('acme-gateway').ok).toBe(true);
    expect(checkProviderId('pig_ds2').ok).toBe(true);
  });

  it('拒绝中文、空串和保留名；大写会被归一成小写而不是拒绝', () => {
    expect(checkProviderId('中转').ok).toBe(false);
    expect(checkProviderId('  ').ok).toBe(false);
    expect(checkProviderId('all').ok).toBe(false);
    // 界面上允许大写输入，落库前统一转小写：拒绝它只会让用户莫名其妙
    expect(checkProviderId('DeepSeek')).toMatchObject({ ok: true, id: 'deepseek' });
  });

  it('接口地址去掉尾斜杠，并拦下带 /chat/completions 的写法', () => {
    expect(normalizeBaseUrl('https://a.com/v1///')).toEqual({ ok: true, url: 'https://a.com/v1' });
    expect(normalizeBaseUrl('https://a.com/v1/chat/completions').ok).toBe(false);
    expect(normalizeBaseUrl('api.a.com/v1').ok).toBe(false);
  });

  it('本机与内网端点不要求 Key', () => {
    expect(needsKeyFor('http://127.0.0.1:11434/v1')).toBe(false);
    expect(needsKeyFor('http://localhost:8080/v1')).toBe(false);
    expect(needsKeyFor('https://api.deepseek.com/v1')).toBe(true);
  });
});

describe('迁移种子', () => {
  it('空库时把旧配置变成一个内置提供商', () => {
    writeFileSync(secrets, JSON.stringify({ apiKey: 'sk-old-123456' }), 'utf8');
    const rec = seed();
    expect(rec).not.toBeNull();
    expect(rec!.id).toBe('deepseek');
    expect(rec!.builtin).toBe(true);
    expect(rec!.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(reg.keyOf('deepseek')).toBe('sk-old-123456');
    // 旧字段退场，否则后面"删了 Key"会被它兜回来
    expect(readSecrets().providers).toEqual({ deepseek: 'sk-old-123456' });
  });

  it('已经有提供商就不再种第二个', () => {
    seed();
    expect(seed()).toBeNull();
    expect(reg.list()).toHaveLength(1);
  });

  it('脏的 provider 名不会把库写坏', () => {
    const rec = reg.seedFromLegacy({ provider: 'Deep Seek!', baseUrl: 'nonsense', model: 'x' });
    expect(rec!.id).toBe('default');
    // 地址不合法时落回第一个预设，而不是留空——留空的提供商等于一次必然失败的请求
    expect(rec!.baseUrl).toMatch(/^https:/);
  });
});

describe('增删改', () => {
  it('新建时把 Key 落到此 id 名下，互不覆盖', () => {
    const a = reg.create({ id: 'acme', name: 'Acme 中转', baseUrl: 'https://a.example/v1', apiKey: 'sk-aaaa1111' });
    const b = reg.create({ id: 'acme2', name: 'Acme 备用', baseUrl: 'https://b.example/v1', apiKey: 'sk-bbbb2222' });
    expect(reg.keyOf(a.id)).toBe('sk-aaaa1111');
    expect(reg.keyOf(b.id)).toBe('sk-bbbb2222');
    expect(reg.list().find((x) => x.id === 'acme')!.keyHint).toBe('…1111');
  });

  it('重复 id 报冲突，脏地址报参数错', () => {
    reg.create({ id: 'acme', name: 'A', baseUrl: 'https://a.example/v1' });
    expect(() => reg.create({ id: 'acme', name: 'B', baseUrl: 'https://b.example/v1' })).toThrow(ConfigError);
    expect(() => reg.create({ id: 'other', name: 'O', baseUrl: 'not-a-url' })).toThrow(ConfigError);
  });

  it('不支持写进协议，创建时就拦下', () => {
    expect(() =>
      reg.create({ id: 'anth', name: 'A', baseUrl: 'https://a.example', protocol: 'anthropic' }),
    ).toThrow(/暂不支持|还发不出去/);
  });

  it('更新时漏传 apiKey 不会清掉已存的 Key', () => {
    const p = reg.create({ id: 'acme', name: 'A', baseUrl: 'https://a.example/v1', apiKey: 'sk-keep' });
    reg.update(p.id, { name: '改名了' });
    expect(reg.keyOf('acme')).toBe('sk-keep');
    reg.update(p.id, { apiKey: '' });
    expect(reg.keyOf('acme')).toBe('');
  });

  it('内置那一个不能删', () => {
    seed();
    expect(() => reg.remove('deepseek')).toThrow(ConfigError);
  });

  it('最后一个不能删：删空了 model.provider 就没处指', () => {
    const p = reg.create({ id: 'only', name: 'Only', baseUrl: 'https://a.example/v1' });
    expect(() => reg.remove(p.id)).toThrow(/至少要留一个/);
  });

  it('删除会一并清掉它的 Key', () => {
    seed();
    reg.create({ id: 'tmp', name: 'T', baseUrl: 'https://t.example/v1', apiKey: 'sk-tmp' });
    reg.remove('tmp');
    expect(readSecrets().providers?.tmp).toBeUndefined();
  });
});

describe('激活解析', () => {
  it('指向存在的 id 就原样返回', () => {
    seed();
    reg.create({ id: 'acme', name: 'A', baseUrl: 'https://a.example/v1' });
    expect(reg.resolveActiveId('acme')).toEqual({ id: 'acme', healed: false });
  });

  it('指向已删除的 id 时落到内置那一个，并标记需要回写', () => {
    seed();
    reg.create({ id: 'gone', name: 'G', baseUrl: 'https://g.example/v1' });
    reg.remove('gone');
    expect(reg.resolveActiveId('gone')).toEqual({ id: 'deepseek', healed: true });
  });

  it('本地端点没配 Key 也算可用，避免"配好了却显示红的"', () => {
    reg.create({ id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' });
    const p = reg.list()[0];
    expect(p.needsKey).toBe(false);
    expect(p.hasKey).toBe(true);
  });
});
