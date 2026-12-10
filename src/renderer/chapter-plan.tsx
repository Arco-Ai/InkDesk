import { useState } from 'react';
import type { ScenePlanItem } from '../core/plan/scenes.js';

/**
 * 写一章。
 *
 * 拆场不是"多一个按钮"，是把一章的六次手动操作压成"一次拆场 + 每场确认"。
 * 所以对话框里最要紧的不是拆得多聪明，而是**每一场都能改**：
 * 拆错了要能就地改场名与概要，而不是回去改提示词重来。
 */
export function ChapterPlanDialog(props: {
  busy: boolean;
  error: string;
  items: ScenePlanItem[] | null;
  note: string;
  by: 'model' | 'fallback' | null;
  onPlan: (input: { brief: string; count: number; wordsPerScene: number }) => void;
  onApply: (items: ScenePlanItem[], targetWords: number) => void;
  onChange: (items: ScenePlanItem[]) => void;
  onCancel: () => void;
}) {
  const [brief, setBrief] = useState('');
  const [count, setCount] = useState(0);
  const [words, setWords] = useState(900);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div className="dialog plan" role="dialog" aria-modal="true">
        <div className="dialog-title">写一章</div>
        <div className="plan-lead">
          一句话说清这一章要发生什么，拆成几场逐场写。一场里换地点、跳时间，就该新开一场。
        </div>

        {!props.items && (
          <>
            <div className="dialog-label">这一章要写什么</div>
            <textarea
              className="dialog-area plan-brief"
              value={brief}
              placeholder={'他上山求剑。师父不答，只指后山。\n夜里他独自去后山，枯井里有回声。'}
              onChange={(e) => setBrief(e.target.value)}
            />
            <div className="plan-row">
              <label>
                拆成
                <select value={count} onChange={(e) => setCount(Number(e.target.value))}>
                  <option value={0}>自动（3-6 场）</option>
                  <option value={2}>2 场</option>
                  <option value={3}>3 场</option>
                  <option value={4}>4 场</option>
                  <option value={6}>6 场</option>
                </select>
              </label>
              <label>
                每场约
                <input
                  className="plan-words"
                  value={words}
                  onChange={(e) => setWords(Number(e.target.value.replace(/[^\d]/g, '')) || 0)}
                />
                字
              </label>
            </div>
            {props.error && <div className="dialog-error">{props.error}</div>}
            <div className="dialog-actions">
              <button className="ghost" onClick={props.onCancel}>
                取消
              </button>
              <button
                className="primary"
                disabled={props.busy || !brief.trim()}
                onClick={() => props.onPlan({ brief: brief.trim(), count, wordsPerScene: words })}
              >
                {props.busy ? '拆场中…' : '拆场'}
              </button>
            </div>
          </>
        )}

        {props.items && (
          <>
            <div className="plan-meta">
              <span>
                拆出 {props.items.length} 场
                <b className={props.by === 'model' ? 'ok' : ''}>{props.by === 'model' ? '模型' : '本地切分'}</b>
              </span>
              <span className="dim">可以直接改，改完再建</span>
            </div>
            {props.note && <div className="plan-note">{props.note}</div>}

            <div className="plan-list">
              {props.items.map((it, i) => (
                <div className="plan-item" key={i}>
                  <span className="plan-idx">{i + 1}</span>
                  <div className="plan-fields">
                    <input
                      className="plan-title"
                      value={it.title}
                      placeholder="场名"
                      onChange={(e) =>
                        props.onChange(props.items!.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))
                      }
                    />
                    <textarea
                      className="plan-item-brief"
                      value={it.brief}
                      placeholder="这一场要发生什么"
                      onChange={(e) =>
                        props.onChange(props.items!.map((x, j) => (j === i ? { ...x, brief: e.target.value } : x)))
                      }
                    />
                  </div>
                  <button
                    className="plan-x"
                    title="不要这一场"
                    onClick={() => props.onChange(props.items!.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="dialog-actions">
              <button className="ghost" onClick={props.onCancel}>
                取消
              </button>
              <button className="ghost" disabled={props.busy} onClick={() => props.onChange([...props.items!, { title: '', brief: '' }])}>
                ＋ 再加一场
              </button>
              <button
                className="primary"
                disabled={props.busy || props.items.length === 0 || props.items.some((x) => !x.brief.trim())}
                onClick={() => props.onApply(props.items!, words)}
              >
                {props.busy ? '建场中…' : `建 ${props.items.length} 场`}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 队列条：这一章还剩几场、现在在第几场 */
export function PlanBar(props: {
  items: { sceneId: string; title: string | null; done: boolean }[];
  idx: number;
  busy: boolean;
  onJump: (i: number) => void;
  onGenerate: () => void;
  onExit: () => void;
}) {
  const done = props.items.filter((x) => x.done).length;
  return (
    <div className="plan-bar">
      <span className="plan-bar-label">逐场</span>
      <span className="plan-bar-count">
        {done}/{props.items.length} 完成
      </span>
      <div className="plan-bar-dots">
        {props.items.map((it, i) => (
          <button
            key={it.sceneId}
            className={`plan-dot ${it.done ? 'done' : ''} ${i === props.idx ? 'on' : ''}`}
            title={`${i + 1}. ${it.title ?? '未命名'}${it.done ? '（已完成）' : ''}`}
            onClick={() => props.onJump(i)}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <span className="spacer" />
      <button
        className="primary plan-bar-go"
        disabled={props.busy}
        onClick={props.onGenerate}
        title="这一场已经有一条带概要的轮次，直接生成"
      >
        {props.items[props.idx]?.done ? '换一版' : '生成这一场'}
      </button>
      <button className="ghost plan-bar-exit" onClick={props.onExit} disabled={props.busy}>
        退出逐场
      </button>
    </div>
  );
}
