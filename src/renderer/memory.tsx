import { useState } from 'react';
import type { CharacterState } from '../shared/types.js';
import type { CharacterStateSnapshot, SceneSummary, StoryThread } from '../shared/memory.js';
import { THREAD_STATUS_LABEL } from '../shared/memory.js';
import type { HealthIssue } from '../core/health/check.js';

/**
 * 记忆抽屉。
 *
 * 三块东西各自回答一个问题：
 *   角色状态 —— 这一章他是什么样（第 N 章取 <= N 的最近一条）
 *   线索     —— 哪条线这一章该收了
 *   摘要     —— 前面发生了什么
 *
 * 每一块都要显示"是不是真的会被带进去"。记忆面板最容易变成一份自娱自乐的档案：
 * 写得齐齐整整，却因为章号不对、状态过旧，一条都没进提示词。
 */
export function MemoryPanel(props: {
  chapterIdx: number;
  states: CharacterStateSnapshot[];
  threads: StoryThread[];
  summaries: SceneSummary[];
  current: { characters: CharacterState[]; digest: string; threads: string[] };
  busy: boolean;
  sceneId: string | null;
  onAddState: (v: { name: string; state: string; alive: boolean }) => void;
  onDelState: (id: string) => void;
  onAddThread: (v: { title: string; detail: string; dueAt: number | null }) => void;
  onThreadStatus: (t: StoryThread, status: 'open' | 'resolved' | 'dropped') => void;
  onRecompute: () => void;
  onOpenScene: (sceneId: string) => void;
}) {
  const [name, setName] = useState('');
  const [state, setState] = useState('');
  const [alive, setAlive] = useState(true);
  const [tTitle, setTTitle] = useState('');
  const [tDetail, setTDetail] = useState('');
  const [tDue, setTDue] = useState('');

  const open = props.threads.filter((t) => t.status === 'open');
  const due = props.current.threads.length;

  return (
    <>
      <div className="kv">
        <span>本章带入</span>
        <b>
          {props.current.characters.length} 人 · {props.current.digest ? `${props.current.digest.split('\n').length} 段摘要` : '无摘要'} ·{' '}
          {due} 条线索
        </b>
      </div>
      <div className="kv">
        <span>当前章</span>
        <b>第 {props.chapterIdx + 1} 章</b>
      </div>

      {/* ------------------------------ 角色状态 ------------------------------ */}
      <div className="mem-head">
        角色状态
        <span className="set-count">{props.states.length}</span>
        <span className="dim">取「&lt;= 本章」的最近一条</span>
      </div>
      {props.current.characters.length === 0 ? (
        <div className="mem-empty">还没有任何角色状态。写他受伤、变心、换地方之后补一条，下一章模型就不会按老样子写。</div>
      ) : (
        <div className="mem-list">
          {props.current.characters.map((c) => (
            <div className="mem-row" key={c.name}>
              <span className="mem-name">{c.name}</span>
              <span className="mem-state">{c.state}</span>
              <span className="mem-ch">第 {(c.chapterIdx ?? 0) + 1} 章</span>
            </div>
          ))}
        </div>
      )}
      {props.states.length > props.current.characters.length && (
        <div className="mem-note">
          另有 {props.states.length - props.current.characters.length} 条是未来章的（或同名的旧快照），这一章不带。
        </div>
      )}
      <div className="mem-form">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="谁" />
        <input value={state} onChange={(e) => setState(e.target.value)} placeholder="这一刻是什么状态" />
        <label className="mem-alive" title="死了也要记：'他上一章死了'是这一章最该知道的事">
          <input type="checkbox" checked={alive} onChange={(e) => setAlive(e.target.checked)} />
          活着
        </label>
        <button
          className="primary mem-add"
          disabled={props.busy || !name.trim() || !state.trim()}
          onClick={() => {
            props.onAddState({ name: name.trim(), state: state.trim(), alive });
            setName('');
            setState('');
            setAlive(true);
          }}
        >
          ＋ 记一条
        </button>
      </div>
      {props.states.length > 0 && (
        <details className="mem-details">
          <summary>全部快照（{props.states.length}）</summary>
          {props.states.map((s) => (
            <div className="mem-snap" key={s.id}>
              <span className="mem-ch">第 {s.chapterIdx + 1} 章</span>
              <span className="mem-name">{s.name}</span>
              <span className="mem-state">{s.alive ? s.state : `${s.state}（已死）`}</span>
              <button className="mem-x" title="删掉这条快照" onClick={() => props.onDelState(s.id)}>
                ×
              </button>
            </div>
          ))}
        </details>
      )}

      {/* -------------------------------- 线索 -------------------------------- */}
      <div className="mem-head">
        线索
        <span className="set-count">{open.length} 未收</span>
        {due > 0 && <span className="mem-due">本章到期 {due}</span>}
      </div>
      {props.threads.length === 0 ? (
        <div className="mem-empty">埋了伏笔就来记一条，写个"打算第几章收"。到了那一章它会被塞进提示词的「本章必须处理」。</div>
      ) : (
        <div className="mem-list">
          {props.threads.map((t) => {
            const isDue = t.status === 'open' && t.dueAt !== null && t.dueAt <= props.chapterIdx;
            return (
              <div className={`mem-row thread ${isDue ? 'due' : ''} ${t.status}`} key={t.id}>
                <button
                  className="thread-check"
                  title={t.status === 'open' ? '标记为已收' : '改回未收'}
                  onClick={() => props.onThreadStatus(t, t.status === 'open' ? 'resolved' : 'open')}
                >
                  {t.status === 'open' ? '○' : '●'}
                </button>
                <span className="mem-name">{t.title}</span>
                <span className="mem-tag">
                  {t.status === 'open'
                    ? t.dueAt === null
                      ? '不限期'
                      : isDue
                        ? `到期（第 ${t.dueAt + 1} 章）`
                        : `第 ${t.dueAt + 1} 章收`
                    : THREAD_STATUS_LABEL[t.status]}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className="mem-form thread">
        <input value={tTitle} onChange={(e) => setTTitle(e.target.value)} placeholder="线索：断水剑的缺口" />
        <input value={tDetail} onChange={(e) => setTDetail(e.target.value)} placeholder="一句说明（会原样进提示词）" />
        <input
          className="mem-due-input"
          value={tDue}
          onChange={(e) => setTDue(e.target.value.replace(/[^\d]/g, ''))}
          placeholder="第几章收"
        />
        <button
          className="primary mem-add"
          disabled={props.busy || !tTitle.trim()}
          onClick={() => {
            props.onAddThread({
              title: tTitle.trim(),
              detail: tDetail.trim(),
              // 输入是"全书第几章"（1 起），库里存 0 起的章序号
              dueAt: tDue ? Math.max(0, Number(tDue) - 1) : null,
            });
            setTTitle('');
            setTDetail('');
            setTDue('');
          }}
        >
          ＋ 埋一条
        </button>
      </div>

      {/* -------------------------------- 摘要 -------------------------------- */}
      <div className="mem-head">
        摘要
        <span className="set-count">{props.summaries.length}</span>
        <button className="mem-mini" disabled={props.busy || !props.sceneId} onClick={props.onRecompute}>
          重算本场
        </button>
      </div>
      {props.current.digest ? (
        <div className="mem-digest" title="这就是提示词里的「前情摘要」">
          {props.current.digest}
        </div>
      ) : (
        <div className="mem-empty">还没有摘要。接受一轮正文会自动落一条；也可以在这里重算。</div>
      )}
      {props.summaries.length > 0 && (
        <div className="mem-list">
          {props.summaries.map((s) => (
            <div className="mem-row summary" key={s.id} onClick={() => props.onOpenScene(s.sceneId)} title="点开这一场">
              <span className="mem-ch">第 {s.chapterIdx + 1} 章</span>
              <span className="mem-digest-sm">{s.text}</span>
              <span className="mem-src">{s.source === 'model' ? '模型' : '本地'}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/* -------------------------------- 体检 -------------------------------- */

export function HealthDialog(props: {
  issues: HealthIssue[];
  loading: boolean;
  onClose: () => void;
  onFix: (issue: HealthIssue) => void;
}) {
  const groups: { level: 1 | 2 | 3; label: string; hint: string }[] = [
    { level: 1, label: '会写出矛盾', hint: '必须处理' },
    { level: 2, label: '会漏东西', hint: '建议处理' },
    { level: 3, label: '只是浪费', hint: '可以放着' },
  ];
  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog health" role="dialog" aria-modal="true">
        <div className="dialog-title">体检</div>
        <div className="health-lead">
          只查"数据层的错在几十章之后才炸"的那类问题。文风与节奏不在这里——那是审稿的事。
        </div>

        {props.loading && <div className="health-empty">检查中…</div>}
        {!props.loading && props.issues.length === 0 && (
          <div className="health-empty">没查出问题。设定、状态、线索、摘要四张表都是通的。</div>
        )}

        {groups.map((g) => {
          const list = props.issues.filter((i) => i.level === g.level);
          if (!list.length) return null;
          return (
            <div className="health-group" key={g.level}>
              <div className="health-group-head">
                <span className={`health-lv lv${g.level}`}>{g.level}</span>
                {g.label}
                <span className="dim">{g.hint}</span>
              </div>
              {list.map((i, idx) => (
                <div className="health-row" key={`${i.kind}-${i.ref?.id ?? idx}`}>
                  <div className="health-main">
                    <div className="health-title">{i.title}</div>
                    <div className="health-detail">{i.detail}</div>
                  </div>
                  {i.fix && (
                    <button className="ghost health-fix" onClick={() => props.onFix(i)}>
                      {i.fix}
                    </button>
                  )}
                </div>
              ))}
            </div>
          );
        })}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
