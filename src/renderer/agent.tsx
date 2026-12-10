import { useEffect, useState } from 'react';
import { AGENT_TOOLS } from '../core/agent/tools.js';
import type { AgentStep, FailStage, JobStatus, StepStatus } from '../core/agent/job.js';
import type { DiffSummary } from '../core/archive/snapshot.js';
import type { AgentJobView } from './api.js';

/**
 * 编排：发任务 + 任务队列。
 *
 * 这个面板的全部意义是**让黑盒看得见**。方案里把编排放到 M5 的第三条理由就是
 * 「编排会把 bug 埋到看不见的地方」——所以每一步做了什么、失败在哪一阶段、
 * 卡住了多久、花了多少钱，都必须摆在明面上，而不是一个转圈。
 */

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: '排队中',
  running: '进行中',
  done: '写完了，待终审',
  partial: '写了一部分',
  failed: '失败',
  cancelled: '已取消',
};

const STAGE_LABEL: Record<FailStage, string> = {
  request: '请求',
  parse: '解析',
  persist: '落库',
  budget: '预算',
  aborted: '中断',
};

const STEP_MARK: Record<StepStatus, string> = {
  pending: '○',
  running: '●',
  done: '✓',
  failed: '✕',
  skipped: '–',
};

const money = (n: number) => `¥${n.toFixed(4)}`;

export interface AgentStartOptions {
  brief: string;
  targetWords: number;
  count: number;
  budget: number;
  autoFix: boolean;
}

/** 发任务：一句蓝图 + 几个上限。剩下的交给编排 */
export function AgentDialog(props: {
  chapterTitle: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onStart: (o: AgentStartOptions) => void;
}) {
  const [brief, setBrief] = useState('');
  const [targetWords, setTargetWords] = useState(800);
  const [count, setCount] = useState(0);
  const [budget, setBudget] = useState(0);
  const [autoFix, setAutoFix] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const blocked = props.busy || !brief.trim();

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog agent" role="dialog" aria-modal="true">
        <div className="dialog-title">交给编排 · {props.chapterTitle}</div>
        <div className="agent-lead">
          写之前会先给整本书留一个回退点；写完之后你只做终审：接受这一章，或者整章退回去。
        </div>

        <div className="dialog-label">这一章要发生什么</div>
        <textarea
          className="dialog-area agent-brief"
          value={brief}
          placeholder="一两句就够。它会拆成几场，逐场去写。"
          onChange={(e) => setBrief(e.target.value)}
        />

        <div className="agent-grid">
          <label>
            <span>场数（0 = 让它自己定）</span>
            <input
              className="dialog-input"
              type="number"
              min={0}
              max={12}
              value={count}
              onChange={(e) => setCount(Math.max(0, Math.min(12, Number(e.target.value) || 0)))}
            />
          </label>
          <label>
            <span>每场字数</span>
            <input
              className="dialog-input"
              type="number"
              min={200}
              max={8000}
              step={100}
              value={targetWords}
              onChange={(e) => setTargetWords(Math.max(200, Math.min(8000, Number(e.target.value) || 800)))}
            />
          </label>
          <label>
            <span>预算上限 ¥（0 = 不限）</span>
            <input
              className="dialog-input"
              type="number"
              min={0}
              step={0.5}
              value={budget}
              onChange={(e) => setBudget(Math.max(0, Number(e.target.value) || 0))}
            />
          </label>
        </div>

        <label className="export-check">
          <input type="checkbox" checked={autoFix} onChange={(e) => setAutoFix(e.target.checked)} />
          审稿挑出 1 级问题时，自动重写一次那一场（只重写一次，不循环修稿）
        </label>

        <div className="dialog-label">它会用到这六样</div>
        <div className="agent-tools">
          {AGENT_TOOLS.map((t) => (
            <div key={t.name} className="agent-tool" title={t.why}>
              <span className="agent-tool-name">{t.title}</span>
              <span className="agent-tool-off">{t.offline}</span>
            </div>
          ))}
        </div>

        {props.error && <div className="dialog-error">{props.error}</div>}
        <div className="dialog-hint">
          没接模型也能跑：正文走演示文本，审稿只做本地检查，记忆只更新摘要——不编。
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={blocked}
            onClick={() => props.onStart({ brief: brief.trim(), targetWords, count, budget, autoFix })}
          >
            {props.busy ? '正在排队…' : '开始写这一章'}
          </button>
        </div>
      </div>
    </div>
  );
}

function StepRow({ step }: { step: AgentStep }) {
  return (
    <div className={`agent-step ${step.status}`}>
      <span className="agent-mark">{STEP_MARK[step.status]}</span>
      <span className="agent-step-title">{step.title}</span>
      {step.attempt > 1 && <span className="agent-retry">第 {step.attempt} 次</span>}
      {step.note && <span className="agent-step-note">{step.note}</span>}
      {step.error && (
        <span className="agent-step-error">
          失败在{STAGE_LABEL[step.error.stage]}：{step.error.message}
        </span>
      )}
    </div>
  );
}

function DiffView({ diff }: { diff: DiffSummary }) {
  if (!diff.scenes.length) return <div className="agent-empty">和回退点比，这一章一个字都没变。</div>;
  return (
    <div className="agent-diff">
      <div className="agent-diff-head">
        共 +{diff.charsAdded} 字 / −{diff.charsRemoved} 字 · {diff.scenes.length} 场有变化
      </div>
      {diff.scenes.map((s) => (
        <div key={`${s.chapterIdx}-${s.sceneIdx}`} className="agent-diff-scene">
          <div className="agent-diff-label">
            {s.label} <em>+{s.added}</em> <em className="del">−{s.removed}</em>
          </div>
          {s.lines
            // 新建场在旧快照里是空的，会对出一行空白的"删除"：没有信息量，不显示
            .filter((l) => l.text.trim())
            .map((l, i) => (
              <div key={i} className={`agent-line ${l.kind}`}>
                {l.kind === 'added' ? '＋' : '－'} {l.text}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

/** 任务队列：左边是任务，右边是选中任务的每一步 */
export function AgentQueue(props: {
  jobs: AgentJobView[];
  selectedId: string | null;
  busyId: string | null;
  diffs: Record<string, DiffSummary>;
  onSelect: (id: string) => void;
  onClose: () => void;
  onNew: () => void;
  onCancel: (id: string) => void;
  onResume: (id: string) => void;
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
  onDiff: (id: string) => void;
}) {
  const job = props.jobs.find((j) => j.id === props.selectedId) ?? props.jobs[0] ?? null;
  const diff = job ? props.diffs[job.id] : undefined;
  const busy = job ? props.busyId === job.id : false;

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog agent-queue" role="dialog" aria-modal="true">
        <div className="agent-queue-head">
          <div className="dialog-title">任务队列</div>
          <div className="spacer" />
          <button onClick={props.onNew}>＋ 写一章</button>
          <button className="ghost" onClick={props.onClose}>
            关闭
          </button>
        </div>

        {props.jobs.length === 0 ? (
          <div className="agent-empty">队列是空的。点「＋ 写一章」把这一章交给编排。</div>
        ) : (
          <div className="agent-queue-body">
            <div className="agent-jobs">
              {props.jobs.map((j) => (
                <button
                  key={j.id}
                  className={`agent-job ${job?.id === j.id ? 'on' : ''} ${j.status}`}
                  onClick={() => props.onSelect(j.id)}
                >
                  <span className="agent-job-title">{j.chapterTitle}</span>
                  <span className="agent-job-status">{JOB_STATUS_LABEL[j.status]}</span>
                  <span className="agent-job-bar">
                    <i style={{ width: `${j.progress.percent}%` }} />
                  </span>
                  <span className="agent-job-meta">
                    {j.chars.toLocaleString()} 字 · {money(j.cost)}
                    {j.budget > 0 ? ` / ${money(j.budget)}` : ''}
                  </span>
                </button>
              ))}
            </div>

            {job && (
              <div className="agent-detail">
                <div className="agent-detail-head">
                  <span className={`agent-chip ${job.status}`}>{JOB_STATUS_LABEL[job.status]}</span>
                  <span className="agent-detail-title">{job.chapterTitle}</span>
                  <span className="agent-detail-meta">
                    完成 {job.progress.done}/{job.progress.total} 步
                    {job.progress.skipped > 0 ? `（跳过 ${job.progress.skipped}）` : ''} · {job.chars.toLocaleString()} 字 ·{' '}
                    {money(job.cost)}
                  </span>
                </div>

                <div className="agent-brief-text">蓝图：{job.brief}</div>

                {job.stalled && (
                  <div className="agent-stalled">
                    已经 15 秒没有任何一步动过了。它可能卡在模型上——可以取消，也可以再等等。
                  </div>
                )}

                {job.summary.blockers > 0 && (
                  <div className="agent-blockers">
                    审稿挑出 {job.summary.blockers} 条 1 级问题
                    {job.autoFix ? '（开启自动修稿的场已重写过一次）' : '（没开自动修稿，原样留着）'}
                  </div>
                )}

                <div className="agent-steps">
                  {job.steps.map((s) => (
                    <StepRow key={s.id} step={s} />
                  ))}
                </div>

                {job.warnings.length > 0 && (
                  <div className="agent-warnings">
                    {job.warnings.map((w, i) => (
                      <div key={i}>{w}</div>
                    ))}
                  </div>
                )}

                {diff && <DiffView diff={diff} />}

                <div className="dialog-actions">
                  {job.status === 'running' || job.status === 'queued' ? (
                    <button disabled={busy} onClick={() => props.onCancel(job.id)}>
                      取消
                    </button>
                  ) : (
                    <>
                      <button disabled={busy} onClick={() => props.onDiff(job.id)}>
                        {diff ? '收起改动' : '看改了什么'}
                      </button>
                      {(job.status === 'failed' || job.status === 'partial') && (
                        <button disabled={busy} onClick={() => props.onResume(job.id)}>
                          续跑没做完的
                        </button>
                      )}
                      <button disabled={busy} onClick={() => props.onReject(job.id)}>
                        整章退回
                      </button>
                      <button className="primary" disabled={busy || !job.artifacts.length} onClick={() => props.onAccept(job.id)}>
                        接受这一章
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
