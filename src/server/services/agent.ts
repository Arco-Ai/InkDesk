/**
 * 编排：把六个工具串成「写第 N 章」。
 *
 * 这里只有**决策层**——谁先上、失败了怎么办、什么时候算完。
 * 正文一个字都不从这里出去：每一场都走 `generateBubble`（笔轨），
 * 所以采样、接缝去重、要点核对、分段续写这些 M0 就做好的东西一条都不丢。
 *
 * 链路（方案 §6.1）：
 *   留回退点 → 拆场 → 每场{查设定 → 写 → 审 →（按意见重写一次）} → 写记忆 → 查时间线
 *
 * 四个坑的应对：
 *   ① 文风污染：Agent 不打字，只调工具；正文只从笔轨出来
 *   ② 上下文双份膨胀：任务之间不共享会话历史，一章一个任务
 *   ③ 采样不可控：draft 内部直调 provider，不走任何"助手默认参数"
 *   ④ 成本：检索与审校用辅笔（便宜、短），主笔只写字；每章有预算上限
 */

import type { Db } from '../db/index.js';
import * as repo from '../db/repo.js';
import {
  beginStep,
  cancelJob,
  canRetry,
  completeStep,
  failStep,
  FATAL_KINDS,
  nextRunnable,
  overBudget,
  requeueStep,
  settleJob,
  skipSceneRest,
  skipStep,
  stepOf,
  withSceneSteps,
  type AgentJob,
  type AgentStep,
  type FailStage,
  type StepPatch,
} from '../../core/agent/job.js';
import { buildMemoryPrompt, emptyMemoryFacts, parseMemoryFacts, type MemoryFacts } from '../../core/agent/memory.js';
import { buildScenePlanPrompt, planFromRaw, type ScenePlanItem } from '../../core/plan/scenes.js';
import { buildReviewPrompt, localReview, parseReview, type ReviewIssue } from '../../core/rewrite/review.js';
import { matchLore } from '../../core/lore/match.js';
import { hybridSearch } from '../../core/lore/search.js';
import { checkHealth } from '../../core/health/check.js';
import { localSummary } from '../../core/memory/pick.js';
import { parseBeats, roughBeats, toBeats } from '../../core/beats/parse.js';
import { deriveBeats, generateBubble } from './generate.js';
import { chatOnce } from './providers.js';

export interface AgentEndpoint {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** 没配 Key：能走演示文本的都走演示，编不出来的就留空并说明 */
  demo: boolean;
  /** 只用来查单价；不传就按模型名查 */
  providerId?: string;
}

export interface AgentDeps {
  db: Db;
  endpoint: AgentEndpoint;
  signal: AbortSignal;
  now?: () => number;
  /** 每次状态变化都回调一次：队列面板靠它刷新 */
  emit?: (job: AgentJob) => void;
}

/** 一步失败：带阶段，界面要原样报出来 */
export class StepFailure extends Error {
  constructor(
    readonly stage: FailStage,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

function toStepError(e: unknown): { stage: FailStage; message: string; retryable: boolean } {
  if (e instanceof StepFailure) return { stage: e.stage, message: e.message, retryable: e.retryable };
  if ((e as Error)?.name === 'AbortError') return { stage: 'aborted', message: '已中断', retryable: false };
  // 落库类错误（SQLite 约束、磁盘满）不该重试：重试只会再撞一次
  const msg = (e as Error)?.message ?? String(e);
  const persist = /SQLITE|disk|ENOSPC|EACCES|readonly/i.test(msg);
  return { stage: persist ? 'persist' : 'request', message: msg, retryable: !persist };
}

function planItems(job: AgentJob): ScenePlanItem[] {
  const s = stepOf(job, 'plan');
  const items = s?.result?.items;
  return Array.isArray(items) ? (items as ScenePlanItem[]) : [];
}

/** 审稿挑出的 1 级问题：只有这些值得重写一次 */
function blockersOf(job: AgentJob, sceneIdx: number): number {
  const s = stepOf(job, `critique-${sceneIdx}`);
  return s?.status === 'done' ? Number(s.result.blockers ?? 0) : -1;
}

export async function runJob(job: AgentJob, deps: AgentDeps): Promise<AgentJob> {
  const now = deps.now ?? (() => Date.now());
  const emit = (j: AgentJob) => deps.emit?.(j);
  let cur: AgentJob = { ...job, status: 'running' };
  emit(cur);

  for (;;) {
    if (deps.signal.aborted) {
      cur = cancelJob(cur, now());
      emit(cur);
      return cur;
    }
    const next = nextRunnable(cur);
    if (!next) break;

    // 预算用尽：后面的场不再写，但记忆与时间线照做（它们不花钱）
    if (overBudget(cur) && (next.kind === 'draft' || next.kind === 'revise')) {
      cur = skipStep(cur, next.id, now(), '预算用尽，这一步没做');
      emit(cur);
      continue;
    }
    // 重写是有条件的：审稿没挑出 1 级问题就不重写，审稿本身失败也不重写
    if (next.kind === 'revise') {
      const b = blockersOf(cur, next.sceneIdx ?? -1);
      if (b <= 0) {
        cur = skipStep(cur, next.id, now(), b < 0 ? '上一场没审成，不重写' : '审稿没挑出 1 级问题，不用重写');
        emit(cur);
        continue;
      }
    }

    cur = beginStep(cur, next.id, now());
    emit(cur);

    try {
      const patch = await execStep(cur, next, deps);
      cur = completeStep(cur, next.id, now(), patch);
      if (next.kind === 'plan') cur = withSceneSteps(cur, planItems(cur), now());
      emit(cur);
    } catch (e) {
      const err = toStepError(e);
      cur = failStep(cur, next.id, now(), err);
      emit(cur);

      if (err.stage === 'aborted') {
        cur = cancelJob(cur, now());
        emit(cur);
        return cur;
      }
      // 单次重试：不循环重试同一个失败
      if (canRetry(stepOf(cur, next.id))) {
        cur = requeueStep(cur, next.id, now());
        emit(cur);
        continue;
      }
      if (FATAL_KINDS.includes(next.kind)) break;
      if (next.sceneIdx !== null) {
        cur = skipSceneRest(cur, next.sceneIdx, now(), `上一步失败：${err.message}`);
        emit(cur);
      }
    }
  }

  cur = settleJob(cur, now());
  emit(cur);
  return cur;
}

/* ------------------------------ 每一步 ------------------------------ */

async function execStep(job: AgentJob, step: AgentStep, deps: AgentDeps): Promise<StepPatch> {
  switch (step.kind) {
    case 'snapshot':
      return execSnapshot(job, deps);
    case 'plan':
      return execPlan(job, deps);
    case 'lore_search':
      return execLoreSearch(job, step, deps);
    case 'draft':
      return execDraft(job, step, deps);
    case 'critique':
      return execCritique(job, step, deps);
    case 'revise':
      return execRevise(job, step, deps);
    case 'memory_write':
      return execMemory(job, deps);
    case 'timeline_check':
      return execTimeline(job, deps);
  }
}

/** 工具六：留回退点。编排前自动存一份，整章写坏了能整章退回去 */
function execSnapshot(job: AgentJob, deps: AgentDeps): StepPatch {
  const meta = repo.createProjectSnapshot(deps.db, job.projectId, {
    label: `编排前 · ${job.chapterTitle}`,
    reason: 'pre-agent',
  });
  return {
    snapshotId: meta.id,
    result: { snapshotId: meta.id, chars: meta.chars },
    note: `已留回退点（${meta.chars} 字）`,
  };
}

/** 拆场：链路环节，不是六工具之一。有 Key 让模型拆，没有就按行切 */
async function execPlan(job: AgentJob, deps: AgentDeps): Promise<StepPatch> {
  const ep = deps.endpoint;
  let raw = '';
  let modelError: string | undefined;
  if (!ep.demo && ep.apiKey) {
    try {
      const p = buildScenePlanPrompt(job.brief, { count: job.count, wordsPerScene: job.targetWords });
      const r = await chatOnce({
        baseUrl: ep.baseUrl,
        apiKey: ep.apiKey,
        model: ep.model,
        messages: [
          { role: 'system', content: p.system },
          { role: 'user', content: p.user },
        ],
        temperature: 0.4,
        maxTokens: 900,
        signal: deps.signal,
      });
      raw = r.text;
    } catch (e) {
      modelError = (e as Error).message;
    }
  }

  const plan = planFromRaw(raw, job.brief, { count: job.count, modelFailed: modelError });
  if (!plan.items.length) throw new StepFailure('parse', '这一章的蓝图拆不出场来', false);
  return {
    result: { items: plan.items, by: plan.by, note: plan.note ?? '' },
    note: plan.by === 'model' ? `模型拆成 ${plan.items.length} 场` : `按行切成 ${plan.items.length} 场`,
    warnings: plan.note ? [plan.note] : [],
  };
}

/**
 * 工具一：查设定。
 *
 * 注意它**不负责注入**：注入本来就发生在笔轨里（buildContext 会按这一场的
 * 概要 + 要点 + 前文做匹配）。这一步是"决策 + 报信"——命中几条、吃多少 token，
 * 以及最重要的：这一场是不是一条设定都没命中。
 */
function execLoreSearch(job: AgentJob, step: AgentStep, deps: AgentDeps): StepPatch {
  const item = planItems(job)[step.sceneIdx ?? -1];
  if (!item) throw new StepFailure('parse', '拆场结果里没有这一场', false);

  const entries = repo.listLore(deps.db, job.projectId);
  const text = `${item.title}\n${item.brief}`;
  const m = matchLore(entries, { text });
  const hits = m.hits.length;

  // 混检：检索得到、但这一场没被带入的条目——多半是关键词没写全
  const injected = new Set(m.hits.map((h) => h.id));
  const searched = hybridSearch(
    entries.map((e) => ({ id: e.id, title: e.title, body: e.body, keys: e.keys })),
    text,
    { limit: 8 },
  );
  const missed = searched.filter((h) => !injected.has(h.id));
  const missedTitles = missed
    .map((h) => entries.find((e) => e.id === h.id)?.title ?? '')
    .filter(Boolean)
    .slice(0, 4);

  const warnings: string[] = [];
  if (!hits) warnings.push(`场 ${(step.sceneIdx ?? 0) + 1} 没命中任何设定：这一场会完全靠模型自己编`);
  if (missedTitles.length) {
    warnings.push(`场 ${(step.sceneIdx ?? 0) + 1} 有 ${missed.length} 条设定检索得到却没被带入（关键词可能没写全）：${missedTitles.join('、')}`);
  }

  return {
    result: {
      hits,
      tokens: m.tokens,
      titles: m.hits.slice(0, 5).map((h) => h.title),
      searched: searched.length,
      missed: missedTitles,
    },
    note: hits ? `命中 ${hits} 条 · 约 ${m.tokens} token` : '一条设定都没命中',
    warnings,
  };
}

/**
 * 建轮次 + 要点 + 概要块。draft 与 revise 共用。
 *
 * 要点与手动生成走的是同一条路（deriveBeats → parseBeats → 兜底 roughBeats）：
 * 编排写出来的场，作者点进去看到的要点必须和他自己点「写」时一模一样。
 */
async function makeTurn(
  deps: AgentDeps,
  input: { sceneId: string; brief: string; targetWords: number; model: string },
): Promise<{ turnId: string }> {
  const ep = deps.endpoint;
  const derived = await deriveBeats({
    brief: input.brief,
    mode: 'brief',
    apiKey: ep.demo ? null : ep.apiKey,
    settings: { baseUrl: ep.baseUrl, model: ep.model },
    signal: deps.signal,
  });
  const parsed = parseBeats(derived.raw, 6);
  const drafts = derived.by === 'model' && parsed.beats.length ? parsed.beats : roughBeats(input.brief);

  const turn = repo.createTurn(deps.db, {
    sceneId: input.sceneId,
    mode: 'brief',
    input: input.brief,
    strength: 'balanced',
    segments: 1,
    targetWords: input.targetWords,
    briefBlockId: null,
    model: input.model,
    params: null,
  });
  repo.replaceBeats(deps.db, turn.id, toBeats(drafts, () => crypto.randomUUID()));
  const briefBlock = repo.appendBlock(deps.db, {
    sceneId: input.sceneId,
    role: 'user',
    kind: 'brief',
    text: input.brief,
    turnId: turn.id,
  });
  deps.db.run('UPDATE turns SET briefBlockId = ? WHERE id = ?', briefBlock.id, turn.id);
  return { turnId: turn.id };
}

/** 跑一次笔轨，把事件收成结果。失败按阶段抛，交给上面的循环决定要不要重试 */
async function runDraft(
  deps: AgentDeps,
  input: { projectId: string; sceneId: string; turnId: string },
): Promise<{ chars: number; cost: number; warnings: string[]; verify: { ok: number; suspect: number; unknown: number } }> {
  const ep = deps.endpoint;
  let chars = 0;
  let cost = 0;
  const warnings: string[] = [];
  let verify = { ok: 0, suspect: 0, unknown: 0 };

  for await (const ev of generateBubble({
    db: deps.db,
    projectId: input.projectId,
    sceneId: input.sceneId,
    turnId: input.turnId,
    apiKey: ep.demo ? null : ep.apiKey,
    endpoint: { baseUrl: ep.baseUrl, model: ep.model },
    providerId: ep.providerId,
    demo: ep.demo,
    signal: deps.signal,
    demoDelayMs: 0,
  })) {
    if (ev.t === 'error') {
      throw new StepFailure(ev.stage === 'empty' ? 'parse' : 'request', ev.message, ev.retryable);
    }
    if (ev.t === 'verify') verify = ev.result.summary;
    if (ev.t === 'done') {
      chars = ev.chars;
      cost = ev.cost;
      warnings.push(...ev.warnings);
    }
  }
  if (!chars) throw new StepFailure('parse', '笔轨没有写出正文', true);
  return { chars, cost, warnings, verify };
}

/** 这一场的成稿段落（写完立刻算摘要，下一场的上下文要靠它接上） */
function sceneProse(db: Db, sceneId: string): { id: string; text: string }[] {
  return repo
    .listBlocks(db, sceneId)
    .filter((b) => b.kind === 'prose' && !b.retracted && b.text.trim())
    .map((b) => ({ id: b.id, text: b.text }));
}

/**
 * 工具二：写一场。
 *
 * 正文只从这里出来（走笔轨）。写完顺手落一条本地摘要——
 * 下一场是新场景，`previousText` 接不上，只有摘要能把它和上一场连起来。
 */
async function execDraft(job: AgentJob, step: AgentStep, deps: AgentDeps): Promise<StepPatch> {
  const idx = step.sceneIdx ?? -1;
  const item = planItems(job)[idx];
  if (!item) throw new StepFailure('parse', '拆场结果里没有这一场', false);

  const scene = repo.createScene(deps.db, { chapterId: job.chapterId, title: item.title || undefined });
  const { turnId } = await makeTurn(deps, {
    sceneId: scene.id,
    brief: item.brief,
    targetWords: job.targetWords,
    model: deps.endpoint.model,
  });
  const r = await runDraft(deps, { projectId: job.projectId, sceneId: scene.id, turnId });

  const prose = sceneProse(deps.db, scene.id).map((b) => b.text).join('\n');
  if (prose.trim()) {
    repo.upsertSummary(deps.db, {
      projectId: job.projectId,
      sceneId: scene.id,
      chapterIdx: repo.chapterIdxOfScene(deps.db, scene.id),
      text: localSummary(prose),
      source: 'local',
    });
  }

  return {
    cost: r.cost,
    artifact: { sceneId: scene.id, turnId, title: item.title, chars: r.chars },
    result: {
      sceneId: scene.id,
      turnId,
      chars: r.chars,
      demo: deps.endpoint.demo,
      verify: r.verify,
    },
    note: `${r.chars} 字 · 要点 ${r.verify.ok} 落 / ${r.verify.suspect} 疑 / ${r.verify.unknown} 缺`,
    warnings: r.warnings,
  };
}

/** 工具三：审一场。只出意见，一个字都不改 */
async function execCritique(job: AgentJob, step: AgentStep, deps: AgentDeps): Promise<StepPatch> {
  const sceneId = sceneOf(job, step.sceneIdx ?? -1);
  if (!sceneId) throw new StepFailure('parse', '这一场还没写出来，没法审', false);
  const blocks = sceneProse(deps.db, sceneId);
  if (!blocks.length) throw new StepFailure('parse', '这一场没有成稿，没法审', false);

  const ep = deps.endpoint;
  let issues: ReviewIssue[] = [];
  let by: 'model' | 'local' = 'local';
  let note = '';

  if (!ep.demo && ep.apiKey) {
    try {
      const p = buildReviewPrompt({ title: `场 ${(step.sceneIdx ?? 0) + 1}`, blocks });
      const r = await chatOnce({
        baseUrl: ep.baseUrl,
        apiKey: ep.apiKey,
        model: ep.model,
        messages: [
          { role: 'system', content: p.system },
          { role: 'user', content: p.user },
        ],
        temperature: 0.3,
        maxTokens: 1400,
        signal: deps.signal,
      });
      issues = parseReview(r.text, blocks);
      if (issues.length) by = 'model';
      else note = '模型没给出可用的意见';
    } catch (e) {
      note = `模型没接上：${(e as Error).message}`;
    }
  }
  if (by === 'local') {
    issues = localReview(blocks);
    note = note ? `${note}；只做了本地检查` : '没接模型：只做了本地检查';
  }

  const blockers = issues.filter((i) => i.level === 1).length;
  return {
    result: {
      by,
      note,
      blockers,
      issues: issues.slice(0, 8).map((i) => ({ level: i.level, kind: i.kind, quote: i.quote, comment: i.comment, instruction: i.instruction })),
    },
    note: blockers ? `${blockers} 条 1 级问题` : `没有 1 级问题（共 ${issues.length} 条意见）`,
    warnings: note ? [`审稿：${note}`] : [],
  };
}

/**
 * 按意见重写一次。
 *
 * 只重写一次，不循环修稿：模型改自己的问题往往越改越偏，
 * 第二版还不行就该让人来看，而不是让 Agent 一直烧钱。
 * 上一版的正文先标成丢弃（不删，版本里还捞得回来）。
 */
async function execRevise(job: AgentJob, step: AgentStep, deps: AgentDeps): Promise<StepPatch> {
  const idx = step.sceneIdx ?? -1;
  const item = planItems(job)[idx];
  const prev = job.artifacts.find((a) => a.sceneId === sceneOf(job, idx));
  if (!item || !prev) throw new StepFailure('parse', '这一场没写过，没法重写', false);

  const critique = stepOf(job, `critique-${idx}`);
  const issues = Array.isArray(critique?.result?.issues) ? (critique!.result.issues as { level: number; instruction: string }[]) : [];
  const demands = issues
    .filter((i) => i.level === 1)
    .map((i, n) => `${n + 1}. ${i.instruction}`)
    .join('\n');

  for (const b of repo.listBlocks(deps.db, prev.sceneId, { includeRetracted: true })) {
    if (b.kind === 'prose' && !b.retracted) repo.setBlockRetracted(deps.db, b.id, true);
  }

  const brief = `${item.brief}\n\n【上一版被指出的问题，这一版必须改掉】\n${demands || '（审稿没给出具体要求）'}`;
  const { turnId } = await makeTurn(deps, {
    sceneId: prev.sceneId,
    brief,
    targetWords: job.targetWords,
    model: deps.endpoint.model,
  });
  const r = await runDraft(deps, { projectId: job.projectId, sceneId: prev.sceneId, turnId });

  const prose = sceneProse(deps.db, prev.sceneId).map((b) => b.text).join('\n');
  if (prose.trim()) {
    repo.upsertSummary(deps.db, {
      projectId: job.projectId,
      sceneId: prev.sceneId,
      chapterIdx: repo.chapterIdxOfScene(deps.db, prev.sceneId),
      text: localSummary(prose),
      source: 'local',
    });
  }

  return {
    cost: r.cost,
    artifact: { sceneId: prev.sceneId, turnId, title: prev.title, chars: r.chars },
    result: { sceneId: prev.sceneId, turnId, chars: r.chars, revised: true, verify: r.verify },
    note: `重写完成 ${r.chars} 字`,
    warnings: r.warnings,
  };
}

/** 工具四：写记忆。没接模型就只留摘要，状态与线索不编 */
async function execMemory(job: AgentJob, deps: AgentDeps): Promise<StepPatch> {
  const ep = deps.endpoint;
  const scenes = job.artifacts
    .map((a) => {
      const scene = repo.getScene(deps.db, a.sceneId);
      const text = sceneProse(deps.db, a.sceneId).map((b) => b.text).join('\n');
      return { title: scene?.title ?? a.title, text };
    })
    .filter((s) => s.text.trim());

  if (!scenes.length) return { result: { by: 'local', states: 0, threads: 0, summaries: 0 }, note: '这一章没写出正文，记忆没动' };

  // 摘要永远要落：它是纯本地的，不花模型，而且下一章的上下文最吃它
  let summaries = 0;
  for (const a of job.artifacts) {
    const text = sceneProse(deps.db, a.sceneId).map((b) => b.text).join('\n');
    if (!text.trim()) continue;
    repo.upsertSummary(deps.db, {
      projectId: job.projectId,
      sceneId: a.sceneId,
      chapterIdx: repo.chapterIdxOfScene(deps.db, a.sceneId),
      text: localSummary(text),
      source: 'local',
    });
    summaries += 1;
  }

  let facts: MemoryFacts = emptyMemoryFacts();
  let by: 'model' | 'local' = 'local';
  let note = '没接模型：只更新了本章摘要，状态与线索留空';

  if (!ep.demo && ep.apiKey) {
    try {
      const characters = [
        ...new Set(
          repo
            .listLore(deps.db, job.projectId)
            .filter((l) => l.kind === 'character')
            .map((l) => l.title.trim())
            .filter(Boolean),
        ),
      ];
      const open = repo
        .listThreads(deps.db, job.projectId)
        .filter((t) => t.status === 'open')
        .map((t) => t.title);
      const p = buildMemoryPrompt({ chapterTitle: job.chapterTitle, scenes, characters, openThreads: open });
      const r = await chatOnce({
        baseUrl: ep.baseUrl,
        apiKey: ep.apiKey,
        model: ep.model,
        messages: [
          { role: 'system', content: p.system },
          { role: 'user', content: p.user },
        ],
        temperature: 0.2,
        maxTokens: 900,
        signal: deps.signal,
      });
      facts = parseMemoryFacts(r.text);
      by = 'model';
      note = facts.unparsed ? `有 ${facts.unparsed} 行没认出来，已丢掉` : '';
    } catch (e) {
      note = `模型没接上（${(e as Error).message}）：只更新了摘要`;
    }
  }

  const chapterIdx = repo.chapterIdxOfScene(deps.db, job.artifacts[0].sceneId);
  const stateIds: string[] = [];
  for (const s of facts.states) {
    stateIds.push(repo.addState(deps.db, job.projectId, { name: s.name, state: s.state, chapterIdx, alive: s.alive }).id);
  }
  const threadIds: string[] = [];
  const resolvedIds: string[] = [];
  for (const t of facts.threads) {
    if (t.action === 'open') {
      threadIds.push(repo.createThread(deps.db, job.projectId, { title: t.title, detail: t.detail, openedAt: chapterIdx }).id);
      continue;
    }
    const hit = repo.listThreads(deps.db, job.projectId).find((x) => x.status === 'open' && x.title === t.title);
    // 只收库里真有的线索：模型编一条不存在的线索名，收了等于没收
    if (hit) {
      repo.updateThread(deps.db, hit.id, { status: 'resolved', resolvedAt: chapterIdx });
      resolvedIds.push(hit.id);
    }
  }

  return {
    memory: { states: stateIds, threads: threadIds, resolved: resolvedIds },
    result: {
      by,
      note,
      summaries,
      states: stateIds.length,
      threadsOpened: facts.threads.filter((t) => t.action === 'open').length,
      threadsResolved: facts.threads.filter((t) => t.action === 'resolve').length,
      unparsed: facts.unparsed,
    },
    note: `摘要 ${summaries} 条 · 状态 ${stateIds.length} 条 · 线索 ${facts.threads.length} 条`,
    warnings: note ? [`记忆：${note}`] : [],
  };
}

/** 工具五：查时间线。纯规则，不花模型 */
function execTimeline(job: AgentJob, deps: AgentDeps): StepPatch {
  const chapterIdx = job.artifacts.length ? repo.chapterIdxOfScene(deps.db, job.artifacts[0].sceneId) : 0;
  const issues = checkHealth({
    chapterIdx,
    states: repo.listStates(deps.db, job.projectId),
    threads: repo.listThreads(deps.db, job.projectId),
    summaries: repo.listSummaries(deps.db, job.projectId),
    lore: repo.listLore(deps.db, job.projectId),
  });
  const blockers = issues.filter((i) => i.level === 1);
  return {
    result: {
      issues: issues.length,
      blockers: blockers.length,
      titles: blockers.slice(0, 5).map((i) => i.title),
    },
    note: blockers.length ? `${blockers.length} 条会写出矛盾` : `没有会写出矛盾的问题（共 ${issues.length} 条提醒）`,
    warnings: blockers.map((i) => `时间线：${i.title}`),
  };
}

/** 这一场现在的场 id：重写之后还是同一个场 */
function sceneOf(job: AgentJob, sceneIdx: number): string | null {
  const s = stepOf(job, `draft-${sceneIdx}`);
  const id = s?.status === 'done' ? s.result.sceneId : undefined;
  return typeof id === 'string' ? id : null;
}
