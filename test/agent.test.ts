import { describe, expect, it } from 'vitest';
import {
  beginStep,
  cancelJob,
  canRetry,
  completeStep,
  failStep,
  isStalled,
  jobSummary,
  newJob,
  nextRunnable,
  overBudget,
  progress,
  requeueStep,
  resetForResume,
  settleJob,
  skipSceneRest,
  skipStep,
  stepOf,
  withSceneSteps,
  type AgentJob,
} from '../src/core/agent/job.js';
import { AGENT_TOOLS, STEP_TOOL, toolSpec } from '../src/core/agent/tools.js';
import { buildMemoryPrompt, emptyMemoryFacts, parseMemoryFacts } from '../src/core/agent/memory.js';

const T0 = 1_700_000_000_000;

function baseJob(over: Partial<Parameters<typeof newJob>[0]> = {}): AgentJob {
  return newJob({
    id: 'job-1',
    projectId: 'p1',
    chapterId: 'c1',
    chapterTitle: '第 4 章',
    brief: '他终于问出那句话',
    now: T0,
    ...over,
  });
}

/** 拆完场之后的典型任务：3 场，自动修稿开着 */
function planned(): AgentJob {
  const job = withSceneSteps(
    baseJob(),
    [
      { title: '推门', brief: '他推门进去' },
      { title: '问剑', brief: '他问起那把剑' },
      { title: '', brief: '师父不答' },
    ],
    T0 + 1,
  );
  return job;
}

describe('任务骨架', () => {
  it('新任务只有两步：留回退点、拆场', () => {
    const job = baseJob();
    expect(job.steps.map((s) => s.id)).toEqual(['snapshot', 'plan']);
    expect(job.status).toBe('queued');
  });

  it('每场字数与场数会被夹到合理区间', () => {
    expect(baseJob({ targetWords: 5 }).targetWords).toBe(200);
    expect(baseJob({ targetWords: 99999 }).targetWords).toBe(8000);
    expect(baseJob({ targetWords: 900 }).targetWords).toBe(900);
    expect(baseJob({ count: 99 }).count).toBe(12);
    expect(baseJob({ count: -3 }).count).toBe(0);
  });

  it('预算为负一律当不限', () => {
    expect(baseJob({ budget: -1 }).budget).toBe(0);
  });
});

describe('排步骤', () => {
  it('每场四步，插在「拆场」后面，最后是记忆与时间线', () => {
    const job = planned();
    expect(job.steps.map((s) => s.id)).toEqual([
      'snapshot',
      'plan',
      'lore-0',
      'draft-0',
      'critique-0',
      'revise-0',
      'lore-1',
      'draft-1',
      'critique-1',
      'revise-1',
      'lore-2',
      'draft-2',
      'critique-2',
      'revise-2',
      'memory',
      'timeline',
    ]);
  });

  it('关掉自动修稿就没有重写步骤', () => {
    const job = withSceneSteps(baseJob({ autoFix: false }), [{ title: 'a', brief: 'b' }], T0);
    expect(job.steps.some((s) => s.kind === 'revise')).toBe(false);
  });

  it('场名会写进步骤标题，没名字也有编号', () => {
    const job = planned();
    expect(stepOf(job, 'draft-0')!.title).toContain('推门');
    expect(stepOf(job, 'draft-2')!.title).toContain('场 3');
  });

  it('幂等：续跑时重放拆场结果不会排出两套步骤', () => {
    const once = planned();
    const twice = withSceneSteps(once, [{ title: '推门', brief: '他推门进去' }], T0 + 2);
    expect(twice.steps).toHaveLength(once.steps.length);
  });

  it('已经跑过的步骤保持原状态', () => {
    let job = planned();
    job = beginStep(job, 'snapshot', T0 + 2);
    job = completeStep(job, 'snapshot', T0 + 3, { snapshotId: 'snap-1' });
    const again = withSceneSteps(job, [{ title: '推门', brief: 'x' }], T0 + 4);
    expect(stepOf(again, 'snapshot')!.status).toBe('done');
    expect(again.snapshotId).toBe('snap-1');
  });
});

describe('步骤流转', () => {
  it('下一步只认 pending：做完的、跳过的、失败的都不会再排上来', () => {
    let job = planned();
    job = beginStep(job, 'snapshot', T0 + 1);
    job = completeStep(job, 'snapshot', T0 + 2);
    job = skipStep(job, 'plan', T0 + 3, '不拆了');
    expect(nextRunnable(job)!.id).toBe('lore-0');

    const failed = failStep(beginStep(job, 'lore-0', T0 + 4), 'lore-0', T0 + 5, {
      stage: 'request',
      message: '接口超时',
      retryable: false,
    });
    expect(nextRunnable(failed)!.id).toBe('draft-0');
  });

  it('开跑时尝试次数 +1，任务本身进入 running', () => {
    const job = beginStep(baseJob(), 'snapshot', T0 + 1);
    expect(stepOf(job, 'snapshot')!.attempt).toBe(1);
    expect(stepOf(job, 'snapshot')!.status).toBe('running');
    expect(job.status).toBe('running');
  });

  it('每一步都会刷新 updatedAt——卡住才看得出来', () => {
    const a = beginStep(baseJob(), 'snapshot', T0 + 1);
    expect(a.updatedAt).toBe(T0 + 1);
    const b = completeStep(a, 'snapshot', T0 + 2);
    expect(b.updatedAt).toBe(T0 + 2);
  });

  it('失败带阶段，界面上不能只剩一句"出错了"', () => {
    const job = failStep(beginStep(baseJob(), 'plan', T0 + 1), 'plan', T0 + 2, {
      stage: 'parse',
      message: '模型没拆出场',
      retryable: false,
    });
    expect(stepOf(job, 'plan')!.error).toEqual({ stage: 'parse', message: '模型没拆出场', retryable: false });
  });
});

describe('重试', () => {
  const failOnce = (retryable: boolean, attempt = 1): AgentJob => {
    let job = beginStep(baseJob(), 'plan', T0 + 1);
    for (let i = 1; i < attempt; i++) job = beginStep(job, 'plan', T0 + 1 + i);
    return failStep(job, 'plan', T0 + 9, { stage: 'request', message: '超时', retryable });
  };

  it('可重试且没到上限：能再试一次', () => {
    expect(canRetry(stepOf(failOnce(true), 'plan'))).toBe(true);
  });

  it('不可重试：一次都不重试', () => {
    expect(canRetry(stepOf(failOnce(false), 'plan'))).toBe(false);
  });

  it('到上限：不再重试（单次重试，不循环）', () => {
    const job = failOnce(true, 2);
    expect(stepOf(job, 'plan')!.attempt).toBe(2);
    expect(canRetry(stepOf(job, 'plan'))).toBe(false);
  });

  it('重新排队会记下"第几次失败、为什么"', () => {
    const job = requeueStep(failOnce(true), 'plan', T0 + 10);
    const s = stepOf(job, 'plan')!;
    expect(s.status).toBe('pending');
    expect(s.note).toContain('第 1 次失败');
    expect(s.note).toContain('超时');
  });

  it('没失败过的步骤谈不上重试', () => {
    expect(canRetry(stepOf(baseJob(), 'plan'))).toBe(false);
    expect(canRetry(undefined)).toBe(false);
  });
});

describe('产出累计', () => {
  it('同一场重写会替换而不是追加，字数不会算两遍', () => {
    let job = planned();
    job = completeStep(job, 'draft-0', T0 + 1, {
      artifact: { sceneId: 's1', turnId: 't1', title: '推门', chars: 800 },
      cost: 0.01,
    });
    expect(job.artifacts).toHaveLength(1);
    expect(job.chars).toBe(800);

    job = completeStep(job, 'revise-0', T0 + 2, {
      artifact: { sceneId: 's1', turnId: 't2', title: '推门', chars: 950 },
      cost: 0.02,
    });
    expect(job.artifacts).toHaveLength(1);
    expect(job.artifacts[0].turnId).toBe('t2');
    expect(job.chars).toBe(950);
    expect(job.cost).toBeCloseTo(0.03, 5);
  });

  it('多场按场累加', () => {
    let job = planned();
    job = completeStep(job, 'draft-0', T0 + 1, { artifact: { sceneId: 's1', turnId: 't1', title: '', chars: 500 } });
    job = completeStep(job, 'draft-1', T0 + 2, { artifact: { sceneId: 's2', turnId: 't2', title: '', chars: 700 } });
    expect(job.chars).toBe(1200);
    expect(job.artifacts).toHaveLength(2);
  });

  it('警告不重复', () => {
    let job = baseJob();
    job = completeStep(job, 'snapshot', T0 + 1, { warnings: ['没接模型', '没接模型'] });
    job = completeStep(job, 'plan', T0 + 2, { warnings: ['没接模型', '拆了 3 场'] });
    expect(job.warnings).toEqual(['没接模型', '拆了 3 场']);
  });

  it('记忆 id 分三类记：状态、新建的线索、被收掉的线索', () => {
    let job = baseJob();
    job = completeStep(job, 'memory', T0 + 1, { memory: { states: ['st1'], threads: ['th1'], resolved: ['th2'] } });
    expect(job.memoryIds).toEqual({ states: ['st1'], threads: ['th1'], resolved: ['th2'] });
  });
});

describe('跳过与收尾', () => {
  it('某一步彻底挂了：这一场剩下的全跳过，别对着没写出来的正文审稿', () => {
    let job = planned();
    job = completeStep(job, 'lore-1', T0 + 1, { result: { hits: 2 } });
    job = failStep(beginStep(job, 'draft-1', T0 + 2), 'draft-1', T0 + 3, {
      stage: 'request',
      message: '接口挂了',
      retryable: false,
    });
    job = skipSceneRest(job, 1, T0 + 4, '上一步失败');
    expect(stepOf(job, 'critique-1')!.status).toBe('skipped');
    expect(stepOf(job, 'revise-1')!.status).toBe('skipped');
    // 别的场不受影响
    expect(stepOf(job, 'critique-0')!.status).toBe('pending');
    // 这一场已经做完的不会被改回去
    expect(stepOf(job, 'lore-1')!.status).toBe('done');
  });

  it('全部做完：done', () => {
    let job = planned();
    for (const s of job.steps) {
      job = beginStep(job, s.id, T0 + 1);
      job = completeStep(job, s.id, T0 + 2);
    }
    expect(settleJob(job, T0 + 3).status).toBe('done');
  });

  it('有失败但写出了东西：partial，不是 failed', () => {
    let job = planned();
    job = completeStep(job, 'draft-0', T0 + 1, { artifact: { sceneId: 's1', turnId: 't1', title: '', chars: 600 } });
    job = failStep(beginStep(job, 'draft-1', T0 + 2), 'draft-1', T0 + 3, {
      stage: 'request',
      message: '超时',
      retryable: false,
    });
    job = skipSceneRest(job, 1, T0 + 4, '失败');
    for (const s of job.steps) if (s.status === 'pending') job = skipStep(job, s.id, T0 + 5, '收尾');
    expect(settleJob(job, T0 + 6).status).toBe('partial');
  });

  it('一个字都没写出来：failed', () => {
    let job = planned();
    job = failStep(beginStep(job, 'draft-0', T0 + 1), 'draft-0', T0 + 2, {
      stage: 'request',
      message: '超时',
      retryable: false,
    });
    for (const s of job.steps) if (s.status === 'pending') job = skipStep(job, s.id, T0 + 3, '收尾');
    expect(settleJob(job, T0 + 4).status).toBe('failed');
  });

  it('回退点或拆场挂了：整章停掉', () => {
    const job = failStep(beginStep(baseJob(), 'plan', T0 + 1), 'plan', T0 + 2, {
      stage: 'parse',
      message: '拆不出来',
      retryable: false,
    });
    expect(settleJob(job, T0 + 3).status).toBe('failed');
  });

  it('还有步骤没跑：仍然是 running', () => {
    expect(settleJob(planned(), T0 + 1).status).toBe('running');
  });

  it('已取消的任务不会被收尾改回别的状态', () => {
    const job = cancelJob(beginStep(baseJob(), 'snapshot', T0 + 1), T0 + 2);
    expect(settleJob(job, T0 + 3).status).toBe('cancelled');
  });
});

describe('取消与续跑', () => {
  it('取消：正在跑的和没跑的都不做了', () => {
    let job = planned();
    job = beginStep(job, 'draft-0', T0 + 1);
    const cancelled = cancelJob(job, T0 + 2);
    expect(cancelled.status).toBe('cancelled');
    expect(stepOf(cancelled, 'draft-0')!.status).toBe('skipped');
    expect(stepOf(cancelled, 'draft-0')!.note).toBe('被中断');
    expect(stepOf(cancelled, 'critique-0')!.status).toBe('skipped');
  });

  it('续跑只重排没做完的：做完的不重做', () => {
    let job = planned();
    job = completeStep(job, 'snapshot', T0 + 1, { snapshotId: 'snap' });
    job = completeStep(job, 'plan', T0 + 2, { result: { items: [] } });
    job = failStep(beginStep(job, 'lore-0', T0 + 3), 'lore-0', T0 + 4, {
      stage: 'request',
      message: '超时',
      retryable: true,
    });

    const resumed = resetForResume(job, T0 + 5);
    expect(resumed.status).toBe('queued');
    expect(stepOf(resumed, 'snapshot')!.status).toBe('done');
    expect(stepOf(resumed, 'plan')!.status).toBe('done');
    expect(stepOf(resumed, 'lore-0')!.status).toBe('pending');
    expect(stepOf(resumed, 'draft-0')!.status).toBe('pending');
  });

  it('续跑时"正在跑"的那一步退回 pending——进程重启后它其实没跑完', () => {
    const job = beginStep(planned(), 'draft-1', T0 + 1);
    expect(stepOf(resetForResume(job, T0 + 2), 'draft-1')!.status).toBe('pending');
  });

  it('不可重试的失败不续跑', () => {
    const job = failStep(beginStep(planned(), 'draft-0', T0 + 1), 'draft-0', T0 + 2, {
      stage: 'persist',
      message: '磁盘满',
      retryable: false,
    });
    expect(stepOf(resetForResume(job, T0 + 3), 'draft-0')!.status).toBe('failed');
  });

  it('已取消的任务不续跑', () => {
    const job = cancelJob(baseJob(), T0 + 1);
    expect(resetForResume(job, T0 + 2)).toBe(job);
  });
});

describe('进度与提示', () => {
  it('进度按步骤算，当前步骤是正在跑的那个', () => {
    let job = planned();
    job = completeStep(job, 'snapshot', T0 + 1);
    job = completeStep(job, 'plan', T0 + 2);
    job = beginStep(job, 'lore-0', T0 + 3);
    const p = progress(job);
    expect(p.total).toBe(16);
    expect(p.done).toBe(2);
    expect(p.percent).toBe(Math.round((2 / 16) * 100));
    expect(p.current!.id).toBe('lore-0');
  });

  it('跳过的与失败的也算进进度：不然条会一直卡着', () => {
    let job = baseJob();
    job = skipStep(job, 'snapshot', T0 + 1, '跳过');
    job = failStep(beginStep(job, 'plan', T0 + 2), 'plan', T0 + 3, { stage: 'parse', message: 'x', retryable: false });
    expect(progress(job).percent).toBe(100);
  });

  it('预算：0 = 不限；花超了就是超了', () => {
    const free = baseJob({ budget: 0 });
    expect(overBudget({ ...free, cost: 999 })).toBe(false);
    const capped = baseJob({ budget: 0.5 });
    expect(overBudget({ ...capped, cost: 0.4 })).toBe(false);
    expect(overBudget({ ...capped, cost: 0.5 })).toBe(true);
  });

  it('无进展提示：只在跑着、且 15 秒没动过时才提示', () => {
    const running = beginStep(baseJob(), 'snapshot', T0);
    expect(isStalled(running, T0 + 14_000)).toBe(false);
    expect(isStalled(running, T0 + 15_001)).toBe(true);
    expect(isStalled({ ...running, status: 'done' }, T0 + 60_000)).toBe(false);
  });

  it('队列摘要：进度、字数、花费、1 级问题数', () => {
    let job = planned();
    job = completeStep(job, 'draft-0', T0 + 1, {
      artifact: { sceneId: 's1', turnId: 't1', title: '', chars: 800 },
      cost: 0.02,
    });
    job = completeStep(job, 'critique-0', T0 + 2, { result: { blockers: 2 } });
    job = completeStep(job, 'critique-1', T0 + 3, { result: { blockers: 1 } });
    const s = jobSummary(job);
    expect(s.chars).toBe(800);
    expect(s.cost).toBeCloseTo(0.02, 5);
    expect(s.blockers).toBe(3);
    expect(s.scenes).toBe(1);
  });
});

describe('六工具', () => {
  it('正好六个，名字不重复', () => {
    expect(AGENT_TOOLS).toHaveLength(6);
    expect(new Set(AGENT_TOOLS.map((t) => t.name)).size).toBe(6);
  });

  it('每个工具都写清了"没接模型时还能做什么"', () => {
    for (const t of AGENT_TOOLS) expect(t.offline.trim().length).toBeGreaterThan(0);
  });

  it('拆场与重写是链路环节，不在六工具里', () => {
    expect(STEP_TOOL.plan).toBeNull();
    expect(STEP_TOOL.revise).toBe('draft');
    for (const t of AGENT_TOOLS) expect(Object.values(STEP_TOOL)).toContain(t.name);
  });

  it('认不出的工具名直接报错，不返回 undefined', () => {
    expect(() => toolSpec('nope' as never)).toThrow();
  });
});

describe('记忆抽取', () => {
  const raw = [
    '```',
    '状态｜林昭｜左肩中箭，举不起剑｜存活',
    '- 状态｜沈青｜已经知道真相｜存活',
    '状态｜老观主｜毒发身亡｜死亡',
    '新线索｜师父留下的信｜信里写着什么还没拆',
    '收线索｜三十年前的旧案',
    '1. 新线索｜雨夜的脚印｜是谁的',
    '他在雨里站了很久。',
    '状态｜只有名字',
  ].join('\n');

  it('三种行都认，子弹与代码块不影响', () => {
    const f = parseMemoryFacts(raw);
    expect(f.states.map((s) => s.name)).toEqual(['林昭', '沈青', '老观主']);
    expect(f.states[0]).toEqual({ name: '林昭', state: '左肩中箭，举不起剑', alive: true });
    expect(f.states[2].alive).toBe(false);
    expect(f.threads).toEqual([
      { action: 'open', title: '师父留下的信', detail: '信里写着什么还没拆' },
      { action: 'resolve', title: '三十年前的旧案', detail: '' },
      { action: 'open', title: '雨夜的脚印', detail: '是谁的' },
    ]);
  });

  it('认不出来的行计数，不悄悄吞掉', () => {
    // "他在雨里站了很久。" 与 "状态｜只有名字"（缺状态）各算一行
    expect(parseMemoryFacts(raw).unparsed).toBe(2);
  });

  it('同一个人同一条状态不写两遍', () => {
    const f = parseMemoryFacts('状态｜林昭｜中毒｜存活\n状态｜林昭｜中毒｜存活');
    expect(f.states).toHaveLength(1);
  });

  it('半角竖线也认', () => {
    const f = parseMemoryFacts('状态 | 林昭 | 中毒 | 存活');
    expect(f.states[0].name).toBe('林昭');
  });

  it('没接模型时是空的——不编', () => {
    expect(emptyMemoryFacts()).toEqual({ states: [], threads: [], unparsed: 0 });
  });

  it('提示词里带上已有人物与未收线索，模型不许发明新名字', () => {
    const p = buildMemoryPrompt({
      chapterTitle: '第 4 章',
      scenes: [{ title: '推门', text: '他推开门。' }],
      characters: ['林昭', '沈青'],
      openThreads: ['三十年前的旧案'],
    });
    expect(p.system).toContain('不要发明新名字');
    expect(p.user).toContain('林昭、沈青');
    expect(p.user).toContain('三十年前的旧案');
    expect(p.user).toContain('他推开门。');
  });
});
