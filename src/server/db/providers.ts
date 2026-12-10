/**
 * providers 表的读写。
 *
 * 只放 SQL，不放规则：校验、Key 存取、迁移种子都在 services/provider-registry.ts。
 * 这样单测可以直接造一行坏数据来验"界面拿到它时会怎样"，
 * 而不用绕过一个把校验写死在 insert 里的函数。
 */
import type { Db } from './index.js';
import { cleanModels, type ProviderRecord } from '../../shared/providers.js';

interface Raw {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  models: string | null;
  builtin: number;
  createdAt: number;
  updatedAt: number;
}

function toRecord(r: Raw): ProviderRecord {
  return {
    id: r.id,
    name: r.name,
    baseUrl: r.baseUrl,
    protocol: r.protocol || 'openai',
    // 库里是 TEXT；损坏的 JSON 不该让整个设置面板打不开
    models: cleanModels(safeArray(r.models)),
    builtin: r.builtin === 1,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function safeArray(s: string | null): unknown {
  if (!s) return [];
  try {
    return JSON.parse(s);
  } catch {
    return [];
  }
}

export function listProviderRows(db: Db): ProviderRecord[] {
  return db.all<Raw>('SELECT * FROM providers ORDER BY createdAt ASC').map(toRecord);
}

export function getProviderRow(db: Db, id: string): ProviderRecord | null {
  const r = db.get<Raw>('SELECT * FROM providers WHERE id = ?', id);
  return r ? toRecord(r) : null;
}

export function countProviders(db: Db): number {
  return db.get<{ c: number }>('SELECT COUNT(*) AS c FROM providers')?.c ?? 0;
}

export function insertProviderRow(db: Db, rec: ProviderRecord): void {
  db.run(
    `INSERT INTO providers (id, name, baseUrl, protocol, models, builtin, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?)`,
    rec.id,
    rec.name,
    rec.baseUrl,
    rec.protocol,
    JSON.stringify(rec.models),
    rec.builtin ? 1 : 0,
    rec.createdAt,
    rec.updatedAt,
  );
}

export function updateProviderRow(
  db: Db,
  id: string,
  patch: { name?: string; baseUrl?: string; protocol?: string; models?: string[] },
): void {
  const sets: string[] = [];
  const args: (string | number)[] = [];
  if (patch.name !== undefined) {
    sets.push('name = ?');
    args.push(patch.name);
  }
  if (patch.baseUrl !== undefined) {
    sets.push('baseUrl = ?');
    args.push(patch.baseUrl);
  }
  if (patch.protocol !== undefined) {
    sets.push('protocol = ?');
    args.push(patch.protocol);
  }
  if (patch.models !== undefined) {
    sets.push('models = ?');
    args.push(JSON.stringify(patch.models));
  }
  if (!sets.length) return;
  sets.push('updatedAt = ?');
  args.push(Date.now(), id);
  db.run(`UPDATE providers SET ${sets.join(', ')} WHERE id = ?`, ...args);
}

export function deleteProviderRow(db: Db, id: string): void {
  db.run('DELETE FROM providers WHERE id = ?', id);
}
