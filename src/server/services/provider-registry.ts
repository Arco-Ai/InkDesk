/**
 * 提供商注册表：配置（表）+ 密钥（secrets.json）合到一处的唯一入口。
 *
 * 三件事必须由它一家说了算：
 *   ① Key 跟着提供商走。一个 Key 服务所有端点是 M0 的妥协，
 *      真配了 DeepSeek + 一个中转 + 本地 Ollama 时，一个字段根本装不下；
 *   ② 永远至少留一个提供商。model.provider 是个指向，指空了生成就直接挂；
 *   ③ 旧的单套配置要能无损升级成一个提供商，否则用户一升级 Key 就"没了"。
 *
 * 密钥仍是明文文件，和之前一样——这一步的加密计划单独做，
 * 不想在换数据结构的同时把加密也塞进来，两件事混着出问题很难定位。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Db } from '../db/index.js';
import {
  countProviders,
  deleteProviderRow,
  getProviderRow,
  insertProviderRow,
  listProviderRows,
  updateProviderRow,
} from '../db/providers.js';
import {
  checkProviderId,
  cleanModels,
  DEFAULT_PROTOCOL,
  needsKeyFor,
  normalizeBaseUrl,
  PRESETS,
  PROTOCOLS,
  type ProviderPublic,
  type ProviderRecord,
} from '../../shared/providers.js';

interface Secrets {
  /** M0 的单一 Key：只在迁移时读一次，之后以 providers 表为准 */
  apiKey?: string;
  providers?: Record<string, string>;
}

/**
 * 密钥的加解密后端。
 *
 * 桌面版由 Electron 的 safeStorage 提供（Windows 上是 DPAPI，密钥绑定当前用户、
 * 当前机器）；浏览器开发形态没有，就退回明文——所以这是个可选注入的能力，
 * 注册表不能假设它一定在。
 */
export interface SecretCodec {
  /** 这台机器现在能不能加密 */
  available(): boolean;
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

/** 文件里两种形态：明文（历史）与加密（新）。靠 v 字段区分，读的时候都认 */
type SecretsFile = Secrets | { v: 2; enc: string };

/** 密钥文件现在的状态，界面要照着说人话 */
export type SecretsState = 'none' | 'plain' | 'encrypted' | 'locked';

/** 校验失败要能带出 400/404/409，让路由层原样回给界面 */
export class ConfigError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface CreateInput {
  id?: unknown;
  name?: unknown;
  baseUrl?: unknown;
  protocol?: unknown;
  models?: unknown;
  apiKey?: unknown;
}

export interface UpdateInput {
  name?: unknown;
  baseUrl?: unknown;
  protocol?: unknown;
  models?: unknown;
  /** 给了就改 Key；空串等于删除 */
  apiKey?: unknown;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export class ProviderRegistry {
  constructor(
    private readonly db: Db,
    private readonly secretsFile: string,
    /** 桌面版注入 safeStorage；没有就明文存（浏览器开发形态） */
    private readonly codec?: SecretCodec,
  ) {}

  /** 读到了加密文件但本进程解不开。置位之后一律拒绝写，避免覆盖掉真 Key */
  private locked = false;

  /* ------------------------------ 密钥 ------------------------------ */

  private canEncrypt(): boolean {
    try {
      return this.codec?.available() === true;
    } catch {
      return false;
    }
  }

  /**
   * 读密钥。
   *
   * 三种情况：
   * - 明文（历史文件）：照读，下次写入时顺手升级成加密
   * - 加密且本进程能解：解出来
   * - 加密但本进程解不了（比如用浏览器形态打开桌面版存过的库）：
   *   **返回空并标记 locked**。不能当成"没配 Key"悄悄处理——
   *   那会让人以为 Key 丢了，重新填一遍又覆盖掉原来那份。
   */
  private readSecrets(): Secrets {
    if (!existsSync(this.secretsFile)) return {};
    let parsed: SecretsFile;
    try {
      parsed = JSON.parse(readFileSync(this.secretsFile, 'utf8')) as SecretsFile;
    } catch {
      // 坏文件不该让设置页打不开：当成"还没存过"
      return {};
    }
    if (parsed && typeof parsed === 'object' && 'enc' in parsed && parsed.v === 2) {
      if (!this.codec) {
        this.locked = true;
        return {};
      }
      try {
        return JSON.parse(this.codec.decrypt(parsed.enc)) as Secrets;
      } catch {
        this.locked = true;
        return {};
      }
    }
    return parsed as Secrets;
  }

  /** 密钥文件现在的状态：界面据此决定要不要提示"用桌面版打开" */
  secretsState(): SecretsState {
    if (!existsSync(this.secretsFile)) return 'none';
    if (this.locked) return 'locked';
    try {
      const parsed = JSON.parse(readFileSync(this.secretsFile, 'utf8')) as SecretsFile;
      return parsed && typeof parsed === 'object' && 'enc' in parsed ? 'encrypted' : 'plain';
    } catch {
      return 'none';
    }
  }

  /** 先写临时文件再改名：写到一半断电，宁可丢这次改动，也不要留下半个 JSON */
  private writeSecrets(s: Secrets): void {
    const tmp = join(dirname(this.secretsFile), `.secrets-${process.pid}.tmp`);
    const body: SecretsFile = this.canEncrypt()
      ? { v: 2, enc: this.codec!.encrypt(JSON.stringify(s)) }
      : s;
    writeFileSync(tmp, JSON.stringify(body, null, 2), 'utf8');
    renameSync(tmp, this.secretsFile);
  }

  keyOf(id: string): string {
    return this.readSecrets().providers?.[id] ?? '';
  }

  setKey(id: string, apiKey: string): void {
    const s = this.readSecrets();
    // 加密文件在解不开的形态下**绝不能写**：读出来是空的，一写就把真 Key 覆盖没了
    if (this.locked) {
      throw new ConfigError('密钥是加密存的，这个形态解不开——请用桌面版打开再改 Key', 409);
    }
    const map = { ...(s.providers ?? {}) };
    if (apiKey) map[id] = apiKey;
    else delete map[id];
    // 顶层的旧 apiKey 写一次就退场：留着它，删掉的 Key 会在下次迁移时借尸还魂
    this.writeSecrets({ providers: map });
  }

  private view(rec: ProviderRecord, activeId: string | undefined): ProviderPublic {
    const key = this.keyOf(rec.id);
    const needsKey = needsKeyFor(rec.baseUrl);
    return {
      ...rec,
      needsKey,
      hasKey: Boolean(key) || !needsKey,
      active: rec.id === activeId,
      keyHint: key.length >= 8 ? `…${key.slice(-4)}` : key ? '…' : null,
    };
  }

  list(activeId?: string): ProviderPublic[] {
    return listProviderRows(this.db).map((r) => this.view(r, activeId));
  }

  get(id: string, activeId?: string): ProviderPublic | null {
    const r = getProviderRow(this.db, id);
    return r ? this.view(r, activeId) : null;
  }

  /* ------------------------------ 迁移 ------------------------------ */

  /**
   * 空库时把旧的单套配置变成一个内置提供商。
   *
   * 内置 = 不可删（可编辑）。它不是"官方账号"，只是"最早那一个"——
   * 界面不会因此少给功能，只是保证列表永远非空。
   */
  seedFromLegacy(legacy: { provider: string; baseUrl: string; model: string }): ProviderRecord | null {
    if (countProviders(this.db) > 0) return null;

    const wanted = checkProviderId(legacy.provider);
    const id = wanted.ok ? wanted.id : 'default';
    const base = normalizeBaseUrl(legacy.baseUrl);
    const baseUrl = base.ok ? base.url : PRESETS[0].baseUrl;
    const preset = PRESETS.find((p) => p.baseUrl === baseUrl);
    const now = Date.now();

    const rec: ProviderRecord = {
      id,
      name: preset?.name ?? (id === 'default' ? '默认提供商' : id),
      baseUrl,
      protocol: DEFAULT_PROTOCOL,
      models: cleanModels([legacy.model, preset?.model]),
      builtin: true,
      createdAt: now,
      updatedAt: now,
    };
    insertProviderRow(this.db, rec);

    // 老 Key 挂到新行上；同时删掉顶层字段，避免"清了 Key 又冒出来"
    const s = this.readSecrets();
    if (s.apiKey && !s.providers?.[id]) {
      this.writeSecrets({ providers: { ...(s.providers ?? {}), [id]: s.apiKey } });
    }
    return rec;
  }

  /**
   * model.provider 可能指向一个已被删掉的 id（用户手改库、或从别处导回配置）。
   * 这种情况不能报错——报错就是打不开设置页。落到列表第一个并让调用方回写。
   */
  resolveActiveId(wanted: string): { id: string; healed: boolean } {
    const rows = listProviderRows(this.db);
    if (!rows.length) return { id: '', healed: false };
    if (rows.some((r) => r.id === wanted)) return { id: wanted, healed: false };
    const builtin = rows.find((r) => r.builtin);
    return { id: (builtin ?? rows[0]).id, healed: Boolean(wanted) };
  }

  /* ------------------------------ 写入 ------------------------------ */

  private checkProtocol(raw: unknown): string {
    const p = asString(raw) || DEFAULT_PROTOCOL;
    const found = PROTOCOLS.find((x) => x.id === p);
    if (!found) throw new ConfigError(`不认识的协议：${p}`);
    if (!found.supported) throw new ConfigError(`${found.label} 目前还发不出去，先用 OpenAI 兼容协议`);
    return found.id;
  }

  create(input: CreateInput): ProviderPublic {
    const idCheck = checkProviderId(asString(input.id));
    if (!idCheck.ok) throw new ConfigError(idCheck.why ?? 'ID 不合法');
    if (getProviderRow(this.db, idCheck.id)) {
      throw new ConfigError(`已经有 id 为 ${idCheck.id} 的提供商了`, 409);
    }
    const urlCheck = normalizeBaseUrl(asString(input.baseUrl));
    if (!urlCheck.ok) throw new ConfigError(urlCheck.why ?? '接口地址不合法');

    const now = Date.now();
    const rec: ProviderRecord = {
      id: idCheck.id,
      name: asString(input.name) || idCheck.id,
      baseUrl: urlCheck.url,
      protocol: this.checkProtocol(input.protocol),
      models: cleanModels(input.models),
      builtin: false,
      createdAt: now,
      updatedAt: now,
    };
    insertProviderRow(this.db, rec);

    const key = asString(input.apiKey);
    if (key) this.setKey(rec.id, key);
    // active 由路由层决定（它才知道 model.provider 指哪儿），这里不猜
    return this.view(rec, undefined);
  }

  update(id: string, patch: UpdateInput): ProviderPublic {
    const rec = getProviderRow(this.db, id);
    if (!rec) throw new ConfigError('这家提供商不存在', 404);

    const next: { name?: string; baseUrl?: string; protocol?: string; models?: string[] } = {};
    if (patch.name !== undefined) next.name = asString(patch.name) || rec.name;
    if (patch.baseUrl !== undefined) {
      const c = normalizeBaseUrl(asString(patch.baseUrl));
      if (!c.ok) throw new ConfigError(c.why ?? '接口地址不合法');
      next.baseUrl = c.url;
    }
    if (patch.protocol !== undefined) next.protocol = this.checkProtocol(patch.protocol);
    if (patch.models !== undefined) next.models = cleanModels(patch.models);

    updateProviderRow(this.db, id, next);
    if (patch.apiKey !== undefined) this.setKey(id, asString(patch.apiKey));

    const after = getProviderRow(this.db, id) ?? rec;
    return this.view(after, undefined);
  }

  remove(id: string): { removed: string } {
    const rec = getProviderRow(this.db, id);
    if (!rec) throw new ConfigError('这家提供商不存在', 404);
    if (rec.builtin) throw new ConfigError('内置提供商不能删；不想要它就把地址改掉', 409);
    if (countProviders(this.db) <= 1) throw new ConfigError('至少要留一个提供商', 409);

    deleteProviderRow(this.db, id);
    this.setKey(id, '');
    return { removed: id };
  }
}
