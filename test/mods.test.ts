import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import {
  activeMods,
  clampParam,
  detectConflicts,
  inScope,
  modEffects,
  modTokens,
  renderModPrompt,
  toFragments,
  unresolvedVars,
} from '../src/core/mods/stack.js';
import type { ModEntry } from '../src/shared/mods.js';

let db: Db;
let projectId: string;
let sceneId: string;
let chapterId: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-mods-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  const made = repo.createProject(db, { title: 'MOD 测试' }, SCHEMA_VERSION);
  projectId = made.project.id;
  sceneId = made.scene.id;
  chapterId = made.chapter.id;
});

/** 造一个不落库的 MOD，测纯函数用 */
function mod(patch: Partial<ModEntry> = {}): ModEntry {
  return {
    id: patch.id ?? `m-${Math.random().toString(36).slice(2, 8)}`,
    projectId,
    name: '模块',
    desc: '',
    prompt: '用短句。',
    claims: [],
    params: [],
    presets: {},
    lore: [],
    scope: {},
    idx: 0,
    enabled: true,
    source: 'local',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

describe('作用域', () => {
  it('没写作用域 = 整本书都生效', () => {
    expect(inScope(mod(), { sceneId: 's1', chapterId: 'c1', volumeId: 'v1' })).toBe(true);
  });

  it('写到章一级：只对那一章生效', () => {
    const m = mod({ scope: { chapterId: 'c1' } });
    expect(inScope(m, { chapterId: 'c1', sceneId: 's9' })).toBe(true);
    expect(inScope(m, { chapterId: 'c2', sceneId: 's9' })).toBe(false);
  });

  it('写到场一级：跨章同名也不生效', () => {
    const m = mod({ scope: { chapterId: 'c1', sceneId: 's1' } });
    expect(inScope(m, { chapterId: 'c1', sceneId: 's1' })).toBe(true);
    expect(inScope(m, { chapterId: 'c2', sceneId: 's1' })).toBe(false);
  });

  it('停用的模块不进栈，哪怕在作用域里', () => {
    const m = mod({ enabled: false });
    expect(activeMods([m], { sceneId })).toHaveLength(0);
  });

  it('栈顺序按 idx 排，idx 相同按创建时间', () => {
    const a = mod({ id: 'a', idx: 1, createdAt: 2 });
    const b = mod({ id: 'b', idx: 0, createdAt: 9 });
    const c = mod({ id: 'c', idx: 1, createdAt: 1 });
    expect(activeMods([a, b, c], {}).map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });
});

describe('参数与变量', () => {
  it('参数替换进提示词', () => {
    const m = mod({
      prompt: '每段不超过 {{words}} 字。',
      params: [{ key: 'words', label: '每段字数', kind: 'number', value: 120 }],
    });
    expect(renderModPrompt(m)).toBe('每段不超过 120 字。');
  });

  it('内置变量 pov / title / chapter 可用', () => {
    const m = mod({ prompt: '{{title}} 第 {{chapter}} 章，{{pov}}。' });
    expect(renderModPrompt(m, { title: '长夜', chapter: 3, pov: '第三人称有限' })).toBe(
      '长夜 第 3 章，第三人称有限。',
    );
  });

  it('未知变量原样留下，并被点名——静默删掉会让人以为写对了', () => {
    const m = mod({ prompt: '语气{{tone}}，别写{{内心}}。' });
    expect(renderModPrompt(m)).toBe('语气{{tone}}，别写{{内心}}。');
    expect(unresolvedVars(m)).toEqual(['tone', '内心']);
  });

  it('参数夹在声明的区间里', () => {
    const p = clampParam({ key: 'w', label: '字数', kind: 'number', value: 999, min: 10, max: 100 });
    expect(p.value).toBe(100);
    const q = clampParam({ key: 'w', label: '字数', kind: 'number', value: 1, min: 10, max: 100 });
    expect(q.value).toBe(10);
    // 文字参数不夹
    const t = clampParam({ key: 's', label: '风格', kind: 'text', value: '冷硬' });
    expect(t.value).toBe('冷硬');
  });

  it('占用量按渲染后的正文算，空提示词不占', () => {
    expect(modTokens(mod({ prompt: '   ' }))).toBe(0);
    expect(modTokens(mod({ prompt: '用短句。' }))).toBeGreaterThan(0);
    // 参数值会真的换进正文：值越长，占得越多
    const short = mod({
      prompt: '每段不超过 {{words}} 字。',
      params: [{ key: 'words', label: '字数', kind: 'number', value: 1 }],
    });
    const long = mod({
      prompt: '每段不超过 {{words}} 字。',
      params: [{ key: 'words', label: '字数', kind: 'number', value: 100000 }],
    });
    expect(modTokens(long)).toBeGreaterThan(modTokens(short));
  });
});

describe('冲突检测', () => {
  it('两个模块声明同一项 → 报冲突', () => {
    const a = mod({ id: 'a', name: '冷硬', claims: ['tone', 'style'] });
    const b = mod({ id: 'b', name: '缠绵', claims: ['tone'] });
    const c = detectConflicts(activeMods([a, b], {}));
    expect(c).toHaveLength(1);
    expect(c[0].claim).toBe('tone');
    expect(c[0].mods.map((x) => x.name)).toEqual(['冷硬', '缠绵']);
  });

  it('声明不同项不算冲突；停用或不在作用域的不参与', () => {
    const a = mod({ id: 'a', claims: ['tone'] });
    const b = mod({ id: 'b', claims: ['pacing'] });
    expect(detectConflicts(activeMods([a, b], {}))).toHaveLength(0);
    const off = mod({ id: 'c', claims: ['tone'], enabled: false });
    expect(detectConflicts(activeMods([a, off], {}))).toHaveLength(0);
    const scoped = mod({ id: 'd', claims: ['tone'], scope: { chapterId: 'other' } });
    expect(detectConflicts(activeMods([a, scoped], { chapterId: 'here' }))).toHaveLength(0);
  });
});

describe('附带的配置', () => {
  it('前置词/后置词拼接，pov 与采样参数后者覆盖', () => {
    const a = mod({ idx: 0, presets: { prefix: 'A 前', suffix: 'A 后', pov: '第一人称', temperature: 0.7 } });
    const b = mod({ idx: 1, presets: { prefix: 'B 前', suffix: 'B 后', pov: '第三人称全知' } });
    const fx = modEffects(activeMods([a, b], {}));
    expect(fx.prefix).toBe('A 前\nB 前');
    expect(fx.suffix).toBe('A 后\nB 后');
    expect(fx.pov).toBe('第三人称全知');
    expect(fx.temperature).toBe(0.7);
  });

  it('没给就留空，调用方据此决定要不要覆盖作品设置', () => {
    const fx = modEffects(activeMods([mod()], {}));
    expect(fx).toEqual({ prefix: '', suffix: '', pov: undefined, temperature: undefined, topP: undefined });
  });
});

describe('落库与栈操作', () => {
  it('建出来的模块默认启用、排在栈尾', () => {
    const a = repo.createMod(db, projectId, { name: '甲', prompt: 'x' });
    const b = repo.createMod(db, projectId, { name: '乙', prompt: 'y' });
    expect(a.enabled).toBe(true);
    expect(b.idx).toBeGreaterThan(a.idx);
    expect(repo.listMods(db, projectId).map((m) => m.name)).toEqual(['甲', '乙']);
  });

  it('更新时 undefined 是"没动"，空串是"清空"', () => {
    const m = repo.createMod(db, projectId, { name: '甲', desc: '说明', prompt: 'x' });
    repo.updateMod(db, m.id, { name: '甲改' });
    expect(repo.getMod(db, m.id)!.desc).toBe('说明');
    repo.updateMod(db, m.id, { desc: '' });
    expect(repo.getMod(db, m.id)!.desc).toBe('');
  });

  it('上下移只换邻居，不动整栈', () => {
    const a = repo.createMod(db, projectId, { name: '甲', prompt: 'x' });
    const b = repo.createMod(db, projectId, { name: '乙', prompt: 'y' });
    const c = repo.createMod(db, projectId, { name: '丙', prompt: 'z' });
    repo.moveMod(db, c.id, 'up');
    expect(repo.listMods(db, projectId).map((m) => m.name)).toEqual(['甲', '丙', '乙']);
    // 已经在栈顶，再往上移是空操作而不是报错
    expect(repo.moveMod(db, a.id, 'up')!.name).toBe('甲');
    expect(repo.listMods(db, projectId).map((m) => m.name)).toEqual(['甲', '丙', '乙']);
    expect(b.idx).toBeGreaterThan(-1);
  });

  it('JSON 列坏了不连带整条读不出来', () => {
    const m = repo.createMod(db, projectId, { name: '甲', prompt: 'x', claims: ['tone'] });
    db.run('UPDATE mods SET claims = ? WHERE id = ?', '{不是 JSON', m.id);
    const read = repo.getMod(db, m.id)!;
    expect(read.name).toBe('甲');
    expect(read.claims).toEqual([]);
  });

  it('彻底删作品时模块一起清掉', () => {
    repo.createMod(db, projectId, { name: '甲', prompt: 'x' });
    repo.deleteProject(db, projectId);
    repo.purgeProject(db, projectId);
    expect(repo.listMods(db, projectId)).toHaveLength(0);
  });

  it('scenePosition 给出卷/章/场，作用域靠它判断', () => {
    const pos = repo.scenePosition(db, sceneId)!;
    expect(pos.projectId).toBe(projectId);
    expect(pos.chapterId).toBe(chapterId);
    expect(pos.sceneId).toBe(sceneId);
    expect(repo.scenePosition(db, 'nope')).toBeNull();
  });

  it('toFragments 只带生效的，并且按栈顺序编号', () => {
    const a = repo.createMod(db, projectId, { name: '甲', prompt: 'x' });
    const b = repo.createMod(db, projectId, { name: '乙', prompt: 'y' });
    const frags = toFragments(repo.listMods(db, projectId), { sceneId });
    expect(frags.map((f) => f.name)).toEqual(['甲', '乙']);
    expect(frags.map((f) => f.order)).toEqual([0, 1]);
    expect(frags.every((f) => f.enabled)).toBe(true);
    expect(a.idx).toBeLessThan(b.idx);
  });
});
