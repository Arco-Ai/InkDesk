/**
 * 编排任务的状态机（纯函数）。
 *
 * 为什么状态机要单独一层、而且必须是纯的：
 * 「一句话写第四章」出问题时，你分不清是 spec 拆错、检索没命中、prompt 漏段、
 * 模型跑偏、还是落库丢字（M5 之所以排在最后，这就是最大的理由）。
 * 把"任务进行到哪一步、每一步试了几次、失败在哪一阶段"做成可以单测的纯函数，
 * 排查时至少有一半是确定的。
 *
 * 这里是**决策层**，不是工具层：工具（查设定、写一场、审稿…）在服务端执行，
 * 这一层只管"下一步该谁上、失败了怎么办、什么时候算完"。
 *
 * 五条规矩，每一条都对应方案里写过的坑：
 *   ① 失败要分阶段报（request / parse / persist），不是一句 fetch failed
 *   ② 中断重试要有上限：单次重试，不循环重试同一个失败（maxAttempts = 2）
 *   ③ 续跑要排除已完成的步骤：步骤 id 稳定，状态落在这份数据里
 *   ④ 无进展 15 秒要提示：updatedAt 每次迁移都动，卡住就一定看得见
 *   ⑤ 每章开新 session：任务之间不共享任何会话历史，只有本章 spec + 检索结果
 */

export type StepKind =
  | 'snapshot'
  | 'plan'
  | 'lore_search'
  | 'draft'
  | 'critique'
  | 'revise'
  | 'memory_write'
  | 'timeline_check';

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export type JobStatus = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'cancelled';

/** 失败发生在哪一阶段。界面上要原样报出来，不许吞成一句"出错了" */
export type FailStage = 'request' | 'parse' | 'persist' | 'budget' | 'aborted';

export interface StepError {
  stage: FailStage;
  message: string;
  retryable: boolean;
}

export interface AgentStep {
  /** 稳定 id：续跑靠它认出"这一步做过了" */
  id: string;
  kind: StepKind;
  title: string;
  /** 属于第几场；整章级的步骤是 null */
  sceneIdx: number | null;
  status: StepStatus;
  /** 已经试过几次（含正在跑的那次） */
  attempt: number;
  /** 首试 + 一次重试 */
  maxAttempts: number;
  startedAt: number | null;
  endedAt: number | null;
  note: string;
  error: StepError | null;
  result: Record<string, unknown>;
}

export interface JobArtifact {
  sceneId: string;
  turnId: string;
  title: string;
  chars: number;
}

export interface AgentJob {
  id: string;
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  brief: string;
  /** 每场目标字数 */
  targetWords: number;
  /** 场数提示，0 = 让模型自己定 */
  count: number;
  status: JobStatus;
  steps: AgentStep[];
  /** 这一趟建出来的场：终审接受 / 回滚都靠它 */
  artifacts: JobArtifact[];
  /**
   * 记忆写入的 id：回滚时要一起撤掉，不然回滚完设定还停在"已经写完"的状态。
   * 新建的线索与被收掉的线索要分开记：前者删掉，后者退回未收。
   */
  memoryIds: { states: string[]; threads: string[]; resolved: string[] };
  /** 编排前的快照：回滚的落点 */
  snapshotId: string | null;
  cost: number;
  /** 每章预算上限（0 = 不限） */
  budget: number;
  chars: number;
  /** 审稿发现 1 级问题就重写一次该场 */
  autoFix: boolean;
  warnings: string[];
  createdAt: number;
  updatedAt: number;
}

/** 这两类步骤挂了，整章就没法继续 */
export const FATAL_KINDS: StepKind[] = ['snapshot', 'plan'];

export const STEP_LABEL: Record<StepKind, string> = {
  snapshot: '留回退点',
  plan: '拆场',
  lore_search: '查设定',
  draft: '写这一场',
  critique: '审这一场',
  revise: '按意见重写',
  memory_write: '更新记忆',
  timeline_check: '查时间线',
};

function step(id: string, kind: StepKind, sceneIdx: number | null, title?: string): AgentStep {
  return {
    id,
    kind,
    title: title ?? STEP_LABEL[kind],
    sceneIdx,
    status: 'pending',
    attempt: 0,
    maxAttempts: 2,
    startedAt: null,
    endedAt: null,
    note: '',
    error: null,
    result: {},
  };
}

export interface NewJobInput {
  id: string;
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  brief: string;
  targetWords?: number;
  count?: number;
  budget?: number;
  autoFix?: boolean;
  now: number;
}

/** 新任务只有两步：留回退点、拆场。场拆出来之后才排后面的步骤 */
export function newJob(input: NewJobInput): AgentJob {
  return {
    id: input.id,
    projectId: input.projectId,
    chapterId: input.chapterId,
    chapterTitle: input.chapterTitle,
    brief: input.brief,
    targetWords: Math.max(200, Math.min(8000, Math.round(Number(input.targetWords) || 800))),
    count: Math.max(0, Math.min(12, Math.round(Number(input.count) || 0))),
    status: 'queued',
    steps: [step('snapshot', 'snapshot', null, '留回退点（编排前）'), step('plan', 'plan', null, '拆场')],
    artifacts: [],
    memoryIds: { states: [], threads: [], resolved: [] },
    snapshotId: null,
    cost: 0,
    budget: Math.max(0, Number(input.budget) || 0),
    chars: 0,
    autoFix: input.autoFix !== false,
    warnings: [],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function stepOf(job: AgentJob, id: string): AgentStep | undefined {
  return job.steps.find((s) => s.id === id);
}

/** 下一个该跑的步骤：只认 pending。已完成的、跳过的、失败的都不会再排上来 */
export function nextRunnable(job: AgentJob): AgentStep | null {
  return job.steps.find((s) => s.status === 'pending') ?? null;
}

/**
 * 拆完场之后把每场的步骤插到「拆场」后面。
 *
 * 幂等：同一次任务里被调用两次不会排出两套步骤（续跑时会重放拆场结果）。
 */
export function withSceneSteps(
  job: AgentJob,
  items: { title: string; brief: string }[],
  now: number,
): AgentJob {
  const have = new Set(job.steps.map((s) => s.id));
  const fresh: AgentStep[] = [];
  items.forEach((it, i) => {
    const label = it.title?.trim() ? `场 ${i + 1} · ${it.title.trim()}` : `场 ${i + 1}`;
    const want: AgentStep[] = [
      step(`lore-${i}`, 'lore_search', i, `查设定 · ${label}`),
      step(`draft-${i}`, 'draft', i, `写 · ${label}`),
      step(`critique-${i}`, 'critique', i, `审 · ${label}`),
    ];
    if (job.autoFix) want.push(step(`revise-${i}`, 'revise', i, `按意见重写 · ${label}`));
    for (const s of want) if (!have.has(s.id)) fresh.push(s);
  });
  const tail: AgentStep[] = [];
  if (!have.has('memory')) tail.push(step('memory', 'memory_write', null, '更新记忆（状态 / 线索 / 摘要）'));
  if (!have.has('timeline')) tail.push(step('timeline', 'timeline_check', null, '查时间线'));

  if (!fresh.length && !tail.length) return job;

  const at = job.steps.findIndex((s) => s.id === 'plan');
  const head = at >= 0 ? job.steps.slice(0, at + 1) : job.steps;
  const rest = at >= 0 ? job.steps.slice(at + 1) : [];
  // 已存在的步骤保持原顺序（它们可能已经跑过了），新步骤按场序插进去
  const merged = [...head, ...fresh, ...rest, ...tail];
  return { ...job, steps: merged, updatedAt: now };
}

function patch(job: AgentJob, id: string, now: number, fn: (s: AgentStep) => AgentStep): AgentJob {
  const steps = job.steps.map((s) => (s.id === id ? fn(s) : s));
  return { ...job, steps, updatedAt: now };
}

/** 开跑：pending → running，尝试次数 +1 */
export function beginStep(job: AgentJob, id: string, now: number): AgentJob {
  return {
    ...patch(job, id, now, (s) => ({ ...s, status: 'running', attempt: s.attempt + 1, startedAt: now, error: null })),
    status: 'running',
  };
}

export interface StepPatch {
  result?: Record<string, unknown>;
  note?: string;
  cost?: number;
  warnings?: string[];
  snapshotId?: string;
  artifact?: JobArtifact;
  memory?: { states?: string[]; threads?: string[]; resolved?: string[] };
}

/** 成功：running → done，顺手把这一步的产出累加到任务上 */
export function completeStep(job: AgentJob, id: string, now: number, p: StepPatch = {}): AgentJob {
  const next = patch(job, id, now, (s) => ({
    ...s,
    status: 'done',
    endedAt: now,
    note: p.note ?? s.note,
    result: p.result ?? s.result,
    error: null,
  }));
  const warnings = p.warnings?.length
    ? [...next.warnings, ...[...new Set(p.warnings)].filter((w) => !next.warnings.includes(w))]
    : next.warnings;
  // 重写会覆盖同一场：按 sceneId 替换，不追加——否则字数会被算两遍
  const artifacts = p.artifact
    ? [...next.artifacts.filter((a) => a.sceneId !== p.artifact!.sceneId), p.artifact]
    : next.artifacts;
  return {
    ...next,
    cost: next.cost + (p.cost ?? 0),
    // 字数按场累计，以最新一版为准
    chars: artifacts.reduce((n, a) => n + a.chars, 0),
    warnings,
    snapshotId: p.snapshotId ?? next.snapshotId,
    artifacts,
    memoryIds: p.memory
      ? {
          states: [...next.memoryIds.states, ...(p.memory.states ?? [])],
          threads: [...next.memoryIds.threads, ...(p.memory.threads ?? [])],
          resolved: [...next.memoryIds.resolved, ...(p.memory.resolved ?? [])],
        }
      : next.memoryIds,
  };
}

/** 失败：running → failed。错误分阶段存，界面上要原样显示 */
export function failStep(job: AgentJob, id: string, now: number, error: StepError): AgentJob {
  return patch(job, id, now, (s) => ({ ...s, status: 'failed', endedAt: now, error }));
}

/** 跳过：不做，也不算失败（预算用尽、上一场没写出来都走这里） */
export function skipStep(job: AgentJob, id: string, now: number, note: string): AgentJob {
  return patch(job, id, now, (s) => ({ ...s, status: 'skipped', endedAt: now, note }));
}

/** 还能再试一次吗：可重试 + 没到上限。不可重试的失败绝不循环 */
export function canRetry(s: AgentStep | undefined): boolean {
  return Boolean(s && s.status === 'failed' && s.error?.retryable && s.attempt < s.maxAttempts);
}

/** 失败后重新排队（单次重试） */
export function requeueStep(job: AgentJob, id: string, now: number): AgentJob {
  return patch(job, id, now, (s) => ({ ...s, status: 'pending', note: `第 ${s.attempt} 次失败：${s.error?.message ?? ''}` }));
}

/** 某一步彻底挂了：这一场剩下的步骤全跳过，别对着没写出来的正文审稿 */
export function skipSceneRest(job: AgentJob, sceneIdx: number, now: number, note: string): AgentJob {
  const steps = job.steps.map((s) =>
    s.sceneIdx === sceneIdx && s.status === 'pending' ? { ...s, status: 'skipped' as const, endedAt: now, note } : s,
  );
  return { ...job, steps, updatedAt: now };
}

export function addWarning(job: AgentJob, warning: string, now: number): AgentJob {
  if (!warning || job.warnings.includes(warning)) return job;
  return { ...job, warnings: [...job.warnings, warning], updatedAt: now };
}

/**
 * 续跑：只把"没做完的"重新排队。
 *
 * 正在跑的那一步也退回 pending——进程重启后它其实没跑完，
 * 把它当已完成会让这一章少一场。
 */
export function resetForResume(job: AgentJob, now: number): AgentJob {
  if (job.status === 'cancelled') return job;
  const steps = job.steps.map((s) => {
    if (s.status === 'running') return { ...s, status: 'pending' as const };
    if (s.status === 'failed' && canRetry(s)) return { ...s, status: 'pending' as const };
    return s;
  });
  return { ...job, steps, status: 'queued', updatedAt: now };
}

export function cancelJob(job: AgentJob, now: number): AgentJob {
  const steps = job.steps.map((s) =>
    s.status === 'running' || s.status === 'pending'
      ? { ...s, status: 'skipped' as const, endedAt: now, note: s.status === 'running' ? '被中断' : '已取消' }
      : s,
  );
  return { ...job, steps, status: 'cancelled', updatedAt: now };
}

/** 收尾：把步骤状态折算成任务状态 */
export function settleJob(job: AgentJob, now: number): AgentJob {
  if (job.status === 'cancelled') return job;
  const failed = job.steps.filter((s) => s.status === 'failed');
  const unfinished = job.steps.some((s) => s.status === 'pending' || s.status === 'running');
  const fatal = failed.some((s) => FATAL_KINDS.includes(s.kind));
  const wroteSomething = job.steps.some((s) => s.kind === 'draft' && s.status === 'done');

  let status: JobStatus = 'done';
  if (fatal) status = 'failed';
  else if (unfinished) status = 'running';
  else if (failed.length) status = wroteSomething ? 'partial' : 'failed';

  return { ...job, status, updatedAt: now };
}

export interface JobProgress {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  percent: number;
  current: AgentStep | null;
}

export function progress(job: AgentJob): JobProgress {
  const total = job.steps.length;
  const done = job.steps.filter((s) => s.status === 'done').length;
  const failed = job.steps.filter((s) => s.status === 'failed').length;
  const skipped = job.steps.filter((s) => s.status === 'skipped').length;
  const current = job.steps.find((s) => s.status === 'running') ?? null;
  const percent = total === 0 ? 0 : Math.round(((done + skipped + failed) / total) * 100);
  return { total, done, failed, skipped, percent, current };
}

/** 预算用尽了吗。0 = 不限 */
export function overBudget(job: AgentJob): boolean {
  return job.budget > 0 && job.cost >= job.budget;
}

/** 无进展提示：任务在跑，但已经很久没有任何一步动过 */
export function isStalled(job: AgentJob, now: number, ms = 15000): boolean {
  return job.status === 'running' && now - job.updatedAt > ms;
}

export interface JobSummary {
  id: string;
  chapterTitle: string;
  status: JobStatus;
  percent: number;
  currentTitle: string;
  chars: number;
  cost: number;
  budget: number;
  /** 审稿挑出的 1 级问题数：终审时最该先看这个 */
  blockers: number;
  warnings: number;
  scenes: number;
  createdAt: number;
  updatedAt: number;
}

/** 队列列表要的那几列。列表只给摘要，详情点开再看 */
export function jobSummary(job: AgentJob): JobSummary {
  const p = progress(job);
  const blockers = job.steps
    .filter((s) => s.kind === 'critique' && s.status === 'done')
    .reduce((n, s) => n + Number(s.result.blockers ?? 0), 0);
  return {
    id: job.id,
    chapterTitle: job.chapterTitle,
    status: job.status,
    percent: p.percent,
    currentTitle: p.current?.title ?? '',
    chars: job.chars,
    cost: job.cost,
    budget: job.budget,
    blockers,
    warnings: job.warnings.length,
    scenes: job.artifacts.length,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}
