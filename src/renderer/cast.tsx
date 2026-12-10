import { useEffect, useState } from 'react';
import type { CastCandidate } from './api.js';

/**
 * 多角色同台：同一场让几个写法各写一版，并排比较。
 *
 * 它不是"多个人一起写"，是**同一段内容换几种写法**——
 * 一个冷硬、一个缠绵、一个留白，写完摆在一起挑。
 * 挑中哪一版就放哪一版出来，其余的保持丢弃（版本里还捞得回来）。
 */

export interface CastMember {
  name: string;
  persona: string;
}

const MAX_CAST = 3;

export function CastDialog(props: {
  busy: boolean;
  error: string;
  onClose: () => void;
  onRun: (o: { brief: string; targetWords: number; cast: CastMember[] }) => void;
}) {
  const [brief, setBrief] = useState('');
  const [targetWords, setTargetWords] = useState(800);
  const [cast, setCast] = useState<CastMember[]>([
    { name: '冷硬', persona: '句子尽量短，少形容词，动作先于情绪。' },
    { name: '缠绵', persona: '多写感官与停顿，情绪写在细节里。' },
  ]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const setMember = (i: number, patch: Partial<CastMember>) =>
    setCast((list) => list.map((m, idx) => (idx === i ? { ...m, ...patch } : m)));

  const named = cast.filter((m) => m.name.trim());
  const blocked = props.busy || !brief.trim() || named.length < 2;

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog cast" role="dialog" aria-modal="true">
        <div className="dialog-title">多角色同台</div>
        <div className="agent-lead">
          同一场让下面几个写法各写一版。写完摆在一起，你挑一版留下——其余的进「版本」，不会丢。
        </div>

        <div className="dialog-label">这一场要发生什么</div>
        <textarea
          className="dialog-area agent-brief"
          value={brief}
          placeholder="一两句就够。几个角色写的是同一件事，差别只在写法。"
          onChange={(e) => setBrief(e.target.value)}
        />

        <div className="dialog-label">同台的角色（最多 {MAX_CAST} 个）</div>
        <div className="cast-members">
          {cast.map((m, i) => (
            <div key={i} className="cast-member">
              <input
                className="dialog-input cast-name"
                value={m.name}
                placeholder="名字"
                onChange={(e) => setMember(i, { name: e.target.value })}
              />
              <input
                className="dialog-input"
                value={m.persona}
                placeholder="这个写法要什么（一句就够）"
                onChange={(e) => setMember(i, { persona: e.target.value })}
              />
              {cast.length > 2 && (
                <button className="ghost" onClick={() => setCast((l) => l.filter((_, idx) => idx !== i))}>
                  去掉
                </button>
              )}
            </div>
          ))}
          {cast.length < MAX_CAST && (
            <button onClick={() => setCast((l) => [...l, { name: '', persona: '' }])}>＋ 再加一个</button>
          )}
        </div>

        <div className="dialog-label">每版字数</div>
        <input
          className="dialog-input"
          type="number"
          min={200}
          max={2000}
          step={100}
          value={targetWords}
          onChange={(e) => setTargetWords(Math.max(200, Math.min(2000, Number(e.target.value) || 800)))}
        />

        {props.error && <div className="dialog-error">{props.error}</div>}
        <div className="dialog-hint">
          候选先都收起来（不会进正文、不会导出），等你挑。没接模型时三版都是演示文本，差别只在提示词。
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            取消
          </button>
          <button
            className="primary"
            disabled={blocked}
            onClick={() =>
              props.onRun({
                brief: brief.trim(),
                targetWords,
                cast: named.map((m) => ({ name: m.name.trim(), persona: m.persona.trim() })),
              })
            }
          >
            {props.busy ? `正在写 ${named.length} 版…` : `让这 ${named.length} 个角色各写一版`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 并排比较：谁写得好，一眼看得出来 */
export function CastResult(props: {
  candidates: CastCandidate[];
  busy: boolean;
  onPick: (blockId: string | null) => void;
  onClose: () => void;
}) {
  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog cast-result" role="dialog" aria-modal="true">
        <div className="dialog-title">挑一版留下</div>
        <div className="agent-lead">留一版，其余的保持丢弃——随时能在「版本」里捞回来。</div>

        <div className="cast-cols">
          {props.candidates.map((c) => (
            <div key={c.blockId || c.name} className={`cast-col ${c.error ? 'bad' : ''}`}>
              <div className="cast-col-head">
                <span className="cast-col-name">{c.name}</span>
                <span className="cast-col-meta">{c.error ? '没写成' : `${c.chars.toLocaleString()} 字`}</span>
              </div>
              {c.persona && <div className="cast-col-persona">{c.persona}</div>}
              <div className="cast-col-text">{c.error ? c.error : c.text}</div>
              <button className="primary" disabled={props.busy || Boolean(c.error) || !c.blockId} onClick={() => props.onPick(c.blockId)}>
                留这一版
              </button>
            </div>
          ))}
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            先不挑
          </button>
          <button disabled={props.busy} onClick={() => props.onPick(null)}>
            都不要
          </button>
        </div>
      </div>
    </div>
  );
}
