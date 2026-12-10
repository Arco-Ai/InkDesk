import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { formatEntry, matchLore, matchSource, DEFAULT_LORE_TOP_K } from '../src/core/lore/match.js';
import { splitKeys } from '../src/shared/lore.js';

let db: Db;
let projectId: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-lore-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  const made = repo.createProject(db, { title: '设定测试' }, SCHEMA_VERSION);
  projectId = made.project.id;
});

function add(input: Parameters<typeof repo.createLore>[2]) {
  return repo.createLore(db, projectId, input);
}

describe('设定条目 · 存储', () => {
  it('建、改、删，关键词在库里是 JSON、取出来是数组', () => {
    const e = add({ kind: 'character', title: '林昭', keys: ['林昭', '阿昭'], trigger: 'key', body: '左眉有旧疤' });
    expect(e.keys).toEqual(['林昭', '阿昭']);
    expect(e.enabled).toBe(true);

    const upd = repo.updateLore(db, e.id, { body: '左眉有旧疤，惯用左手' })!;
    expect(upd.body).toContain('左手');
    // 只改正文不该动到别的字段
    expect(upd.keys).toEqual(['林昭', '阿昭']);
    expect(upd.title).toBe('林昭');

    repo.deleteLore(db, e.id);
    expect(repo.getLore(db, e.id)).toBeUndefined();
  });

  it('清空关键词与没传关键词是两件事', () => {
    const e = add({ title: '青崖观', keys: ['青崖'], trigger: 'key', body: '山门在云里' });
    // 没传：保留
    expect(repo.updateLore(db, e.id, { body: '山门在云里，钟声很闷' })!.keys).toEqual(['青崖']);
    // 传空数组：真的清掉
    expect(repo.updateLore(db, e.id, { keys: [] })!.keys).toEqual([]);
  });

  it('库里写了认不出来的 kind / trigger 时退回默认，不让整个列表炸掉', () => {
    const e = add({ title: '怪条目', keys: ['x'], trigger: 'auto', body: 'y' });
    db.run("UPDATE lore_entries SET kind = 'nonsense', trigger = '???' WHERE id = ?", e.id);
    const got = repo.getLore(db, e.id)!;
    expect(got.kind).toBe('setting');
    expect(got.trigger).toBe('auto');
  });

  it('列表按优先级倒序；只取启用的那份要排除停用条目', () => {
    add({ title: '低', keys: ['a'], priority: 1, body: '1' });
    add({ title: '高', keys: ['a'], priority: 9, body: '2' });
    const off = add({ title: '停用', keys: ['a'], priority: 100, body: '3' });
    repo.updateLore(db, off.id, { enabled: false });

    expect(repo.listLore(db, projectId).map((x) => x.title)).toEqual(['停用', '高', '低']);
    expect(repo.listEnabledLore(db, projectId).map((x) => x.title)).toEqual(['高', '低']);
  });

  it('删作品是软删：设定留在库里，方便从回收站恢复', () => {
    add({ title: '随书进回收站', keys: ['a'], body: 'b' });
    repo.deleteProject(db, projectId);
    expect(repo.getProject(db, projectId)!.deletedAt).not.toBeNull();
    expect(db.get<{ c: number }>('SELECT COUNT(*) AS c FROM lore_entries')!.c).toBe(1);
  });

  it('真要清空时，deleteLoreOfProject 会给出删掉了几条', () => {
    add({ title: '甲', keys: ['a'], body: '1' });
    add({ title: '乙', keys: ['b'], body: '2' });
    expect(repo.deleteLoreOfProject(db, projectId)).toBe(2);
    expect(repo.listLore(db, projectId)).toHaveLength(0);
  });
});

describe('设定匹配 · 三档触发', () => {
  it('always 无论文本是什么都带，且按优先级排在最前', () => {
    add({ title: '铁律', trigger: 'always', body: '没有魔法', priority: 5 });
    add({ title: '人称', trigger: 'always', body: '第三人称', priority: 1 });
    add({ title: '林昭', trigger: 'key', keys: ['林昭'], body: '左眉有疤' });

    const r = matchLore(repo.listEnabledLore(db, projectId), { text: '他推开门。' });
    expect(r.bundle.always).toHaveLength(2);
    expect(r.bundle.always[0]).toContain('铁律');
    expect(r.bundle.keyed).toHaveLength(0);
    expect(r.hits.every((h) => h.reason === 'always')).toBe(true);
  });

  it('key 档只有命中触发词才带，命中理由写清是哪几个词', () => {
    add({ title: '林昭', trigger: 'key', keys: ['林昭', '阿昭'], body: '左眉有疤' });
    const entries = repo.listEnabledLore(db, projectId);

    expect(matchLore(entries, { text: '雨下得很大。' }).bundle.keyed).toHaveLength(0);

    const r = matchLore(entries, { text: '阿昭抬头看了他一眼。' });
    expect(r.bundle.keyed).toHaveLength(1);
    expect(r.hits[0].matchedKeys).toEqual(['阿昭']);
  });

  it('英文触发词不分大小写', () => {
    add({ title: 'Ink', trigger: 'key', keys: ['InkDesk'], body: 'a writing app' });
    const r = matchLore(repo.listEnabledLore(db, projectId), { text: 'try inkdesk today' });
    expect(r.bundle.keyed).toHaveLength(1);
  });

  it('auto 档按命中数排，其次优先级，并且只留前 K 条', () => {
    add({ title: '双命中', trigger: 'auto', keys: ['林昭', '剑'], body: 'a', priority: 0 });
    add({ title: '单命中高优', trigger: 'auto', keys: ['林昭'], body: 'b', priority: 9 });
    const entries = repo.listEnabledLore(db, projectId);
    const text = '林昭把剑放下。';

    const r = matchLore(entries, { text });
    expect(r.bundle.auto[0]).toContain('双命中');
    expect(r.bundle.auto[1]).toContain('单命中高优');

    // 再塞两条单命中的，K=2 时应该只留两条、另两条标 over-topk
    add({ title: '额外甲', trigger: 'auto', keys: ['林昭'], body: 'c' });
    add({ title: '额外乙', trigger: 'auto', keys: ['林昭'], body: 'd' });
    const r2 = matchLore(repo.listEnabledLore(db, projectId), { text, topK: 2 });
    expect(r2.bundle.auto).toHaveLength(2);
    expect(r2.skipped.filter((s) => s.reason === 'over-topk')).toHaveLength(2);
  });

  it('没关键词的条目会被跳过并说明原因，而不是永远默默不带', () => {
    add({ title: '忘写词', trigger: 'key', keys: [], body: 'x' });
    const r = matchLore(repo.listEnabledLore(db, projectId), { text: '随便' });
    expect(r.bundle.keyed).toHaveLength(0);
    expect(r.skipped[0]).toMatchObject({ title: '忘写词', reason: 'no-keys' });
  });

  it('停用的条目计入 skipped(disabled)，不进 bundle', () => {
    const e = add({ title: '停用', trigger: 'always', body: 'x' });
    repo.updateLore(db, e.id, { enabled: false });
    const r = matchLore(repo.listEnabledLore(db, projectId), { text: '' });
    expect(r.bundle.always).toHaveLength(0);
    expect(r.skipped.some((s) => s.reason === 'disabled')).toBe(false); // 查询层已过滤，不该重复出现
    // 直接喂全量列表时才看得到 disabled
    const r2 = matchLore(repo.listLore(db, projectId), { text: '' });
    expect(r2.skipped.some((s) => s.reason === 'disabled')).toBe(true);
  });

  it('token 数按送去模型的那一行算，总和等于命中之和', () => {
    add({ title: '林昭', trigger: 'key', keys: ['林昭'], body: '三十上下，左眉有旧疤，惯用左手' });
    const entries = repo.listEnabledLore(db, projectId);
    const r = matchLore(entries, { text: '林昭进门。' });
    expect(r.hits[0].tokens).toBeGreaterThan(5);
    expect(r.tokens).toBe(r.hits.reduce((s, h) => s + h.tokens, 0));
  });
});

describe('设定匹配 · 格式与检索面', () => {
  it('多行正文压成一行：多行会让【设定】那一段看起来像另一个小节', () => {
    const line = formatEntry({
      id: 'x',
      projectId: 'p',
      kind: 'setting',
      title: '青崖观',
      keys: [],
      trigger: 'always',
      body: '山门在云里。\n\n钟声很闷。',
      priority: 0,
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(line).toBe('- 青崖观：山门在云里。 / 钟声很闷。');
    expect(line).not.toContain('\n');
  });

  it('检索面只由「上一段 + 概要 + 要点」组成，不含全书', () => {
    expect(matchSource({ previousText: '他推开门。', brief: '她抬头。', beats: ['雨声', '她开口'] })).toBe(
      '他推开门。\n她抬头。\n雨声\n她开口',
    );
  });

  it('关键词分隔符混着写也认：逗号、顿号、分号、换行', () => {
    expect(splitKeys('林昭，阿昭、林、昭；x\ny')).toEqual(['林昭', '阿昭', '林', '昭', 'x', 'y']);
    expect(splitKeys('  ')).toEqual([]);
    expect(splitKeys('林昭,林昭')).toEqual(['林昭']);
  });

  it('默认 K 是 6', () => {
    expect(DEFAULT_LORE_TOP_K).toBe(6);
  });
});
