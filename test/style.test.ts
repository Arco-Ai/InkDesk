import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { projectStyle } from '../src/server/services/style.js';

/**
 * 学文风的服务端一侧：真库。
 *
 * 要验的只有一件事——统计的**恰好是成稿**：
 * 概要（brief）和被丢弃的候选（retracted）都不能进去。
 * 概要里全是"他推门进去"这种工作说明，混进去会把句长和对白密度都带偏。
 */

let db: Db;
let projectId: string;
let sceneId: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-style-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  const made = repo.createProject(db, { title: '文风测试' }, SCHEMA_VERSION);
  projectId = made.project.id;
  sceneId = made.scene.id;
});

const prose = (text: string) => repo.appendBlock(db, { sceneId, role: 'ai', kind: 'prose', text });

describe('学文风', () => {
  it('空书：能返回，但明说没样本', () => {
    const s = projectStyle(db, projectId)!;
    expect(s.profile.chars).toBe(0);
    expect(s.profile.notes).toEqual([]);
    expect(s.summary).toBe('样本不足');
    expect(s.scenes).toBe(1);
  });

  it('只统计成稿：概要与被丢弃的候选都不算', () => {
    prose('他推门进去。屋里没有人。');
    repo.appendBlock(db, { sceneId, role: 'user', kind: 'brief', text: '他推门进去，问起那把剑，师父不答。' });
    const dropped = prose('这一段后来被丢掉了，不该进统计。');
    repo.setBlockRetracted(db, dropped.id, true);

    const s = projectStyle(db, projectId)!;
    // 12 个非空白字符（含两个句号）；概要与被丢弃的那段一个字都不该进来
    expect(s.profile.chars).toBe(12);
    expect(s.profile.samples).toBe(1);
  });

  it('多段成稿：句长、段长、对白占比都算得出来', () => {
    prose('他推门进去。屋里没有人。');
    prose('「你来了。」师父说。');
    prose('她没有回答，只是把剑放在桌上。');

    const s = projectStyle(db, projectId)!;
    expect(s.profile.samples).toBe(3);
    expect(s.profile.avgSentence).toBeGreaterThan(0);
    expect(s.profile.dialogueRatio).toBeGreaterThan(0);
    expect(s.prompt).toContain('按作者已有的文风来写');
    // 样本不到 5 段 / 800 字，结论里必须明说
    expect(s.profile.notes.join('')).toContain('样本太少');
  });

  it('作品不存在：返回 null，不抛', () => {
    expect(projectStyle(db, 'no-such-project')).toBeNull();
  });
});
