import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, openDb, type Db } from '../src/server/db/index.js';
import { SCHEMA_VERSION } from '../src/server/db/schema.js';
import * as repo from '../src/server/db/repo.js';
import { newJob, stepOf, type AgentJob } from '../src/core/agent/job.js';
import { runJob } from '../src/server/services/agent.js';

/**
 * 编排的端到端：真库 + 演示端点。
 *
 * 为什么必须有一层真库测试：状态机（纯函数）测得再细，
 * 也证明不了"六个工具真的按顺序把一章写出来了"——
 * 快照、场、轮次、要点、摘要、记忆这些落库动作只有跑一遍才知道有没有漏。
 */

let db: Db;
let projectId: string;
let chapterId: string;

const demoEndpoint = { baseUrl: '', model: '', apiKey: '', demo: true };

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'inkdesk-agent-'));
  db = openDb(join(dir, 'test.db'));
  migrate(db, { backupDir: join(dir, 'backups') });
  const made = repo.createProject(db, { title: '编排测试' }, SCHEMA_VERSION);
  projectId = made.project.id;
  chapterId = made.chapter.id;
});

function makeJob(over: Partial<Parameters<typeof newJob>[0]> = {}): AgentJob {
  return newJob({
    id: 'job-1',
    projectId,
    chapterId,
    chapterTitle: '第 1 章',
    brief: '他推门进去，问起那把剑。师父不答。',
    targetWords: 300,
    count: 2,
    now: Date.now(),
    ...over,
  });
}

const run = (job: AgentJob, signal = new AbortController().signal) =>
  runJob(job, { db, endpoint: demoEndpoint, signal });

describe('跑一章', () => {
  it('留回退点 → 拆场 → 逐场写 → 审 → 记忆 → 时间线，全部落库', async () => {
    const done = await run(makeJob());

    expect(done.status).toBe('done');
    expect(done.snapshotId).toBeTruthy();
    expect(stepOf(done, 'snapshot')!.status).toBe('done');
    expect(stepOf(done, 'plan')!.status).toBe('done');
    expect(stepOf(done, 'memory')!.status).toBe('done');
    expect(stepOf(done, 'timeline')!.status).toBe('done');

    // 拆成两场，每场都真的写出了正文
    expect(done.artifacts).toHaveLength(2);
    for (const a of done.artifacts) {
      const prose = repo.listBlocks(db, a.sceneId).filter((b) => b.kind === 'prose' && !b.retracted);
      expect(prose.length).toBeGreaterThan(0);
      expect(prose.map((b) => b.text).join('').length).toBeGreaterThan(100);
      // 概要块在（气泡里看得见），但它不是正文
      expect(repo.listBlocks(db, a.sceneId).some((b) => b.kind === 'brief')).toBe(true);
    }
    expect(done.chars).toBeGreaterThan(200);

    // 每一场都留了摘要：下一场要靠它接上
    const summaries = repo.listSummaries(db, projectId);
    expect(summaries.length).toBe(2);
    expect(summaries.every((s) => s.text.trim().length > 0)).toBe(true);
  });

  it('没接模型也跑得完，而且不假装：审稿与记忆都写明是本地的', async () => {
    const done = await run(makeJob());
    const critique = stepOf(done, 'critique-0')!;
    expect(critique.result.by).toBe('local');
    const memory = stepOf(done, 'memory')!;
    expect(memory.result.by).toBe('local');
    expect(memory.result.states).toBe(0);
    expect(done.warnings.join(' ')).toContain('没接模型');
  });

  it('审稿没挑出 1 级问题时，重写这一步被跳过而不是白跑一次', async () => {
    const done = await run(makeJob());
    expect(stepOf(done, 'revise-0')!.status).toBe('skipped');
    expect(stepOf(done, 'revise-0')!.note).toContain('不用重写');
  });

  it('关掉自动修稿就不排重写步骤', async () => {
    const done = await run(makeJob({ autoFix: false }));
    expect(stepOf(done, 'revise-0')).toBeUndefined();
    expect(done.status).toBe('done');
  });

  it('蓝图拆不出场：整章停掉，不会留下一堆空场', async () => {
    const done = await run(makeJob({ brief: '   ', count: 0 }));
    expect(done.status).toBe('failed');
    expect(stepOf(done, 'plan')!.status).toBe('failed');
    expect(done.artifacts).toHaveLength(0);
  });

  it('已经中断：直接收成已取消，不动库', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const done = await run(makeJob(), ctrl.signal);
    expect(done.status).toBe('cancelled');
    expect(repo.listProjectSnapshots(db, projectId)).toHaveLength(0);
  });
});

describe('回滚', () => {
  it('删掉新建的场 + 恢复快照：整本书回到编排前', async () => {
    const before = repo.projectSnapshotData(db, projectId);
    const done = await run(makeJob());
    expect(repo.listScenes(db, chapterId).length).toBe(3); // 原有 1 场 + 新建 2 场

    db.tx(() => {
      for (const a of done.artifacts) repo.deleteScene(db, a.sceneId);
      repo.restoreProjectSnapshot(db, projectId, done.snapshotId!);
    });

    expect(repo.listScenes(db, chapterId).length).toBe(1);
    const after = repo.projectSnapshotData(db, projectId);
    expect(after).toEqual(before);
    // 摘要跟着场一起没了
    expect(repo.listSummaries(db, projectId)).toHaveLength(0);
  });

  it('回滚前后的差异：新建的场在旧快照里不存在，所以必须显式删', async () => {
    const done = await run(makeJob());
    // 只恢复快照不删场：新建的场会原样留着（这就是为什么回滚要两步）
    repo.restoreProjectSnapshot(db, projectId, done.snapshotId!);
    expect(repo.listScenes(db, chapterId).length).toBe(3);
  });
});
