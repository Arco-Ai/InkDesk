import { useEffect, useState } from 'react';
import { REWRITE_ACTIONS, type RewriteAction } from '../core/rewrite/actions.js';
import { diffLines } from '../core/archive/snapshot.js';
import type { RewriteProposal } from './api.js';

/**
 * 批量改写：整章每一段按同一个动作过一遍。
 *
 * 规矩和划词改写一模一样：**全是提案，接受才落库**。
 * 批量最容易让人放松警惕——"反正都改了"，所以这里更要逐条看得见：
 * 每条都给行级 diff，能一条一条接受，也能一次全收。
 */

export function BatchDialog(props: {
  chapterTitle: string;
  busy: boolean;
  error: string;
  onClose: () => void;
  onRun: (action: RewriteAction) => void;
}) {
  const [action, setAction] = useState<RewriteAction>('polish');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const picked = REWRITE_ACTIONS.find((a) => a.key === action);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog batch" role="dialog" aria-modal="true">
        <div className="dialog-title">整章批量改写 · {props.chapterTitle}</div>
        <div className="agent-lead">
          这一章的每一段都按同一个动作过一遍。全部以提案呈现，你逐条看、逐条接受——不接受就当它没发生过。
        </div>

        <div className="dialog-label">做什么</div>
        <div className="export-formats">
          {REWRITE_ACTIONS.map((a) => (
            <button
              key={a.key}
              type="button"
              className={`export-fmt ${action === a.key ? 'on' : ''}`}
              onClick={() => setAction(a.key)}
            >
              <span className="export-fmt-name">{a.label}</span>
              <span className="export-fmt-hint">{a.hint}</span>
            </button>
          ))}
        </div>

        {props.error && <div className="dialog-error">{props.error}</div>}
        <div className="dialog-hint">
          一次最多 12 段。没接模型时只有「缩写」真动刀，其余原样返回并写明原因——不假装改过。
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            取消
          </button>
          <button className="primary" disabled={props.busy} onClick={() => props.onRun(action)}>
            {props.busy ? '正在逐段改…' : `按「${picked?.label ?? action}」过一遍`}
          </button>
        </div>
      </div>
    </div>
  );
}

export function BatchProposals(props: {
  proposals: RewriteProposal[];
  skipped: number;
  busy: boolean;
  onAccept: (p: RewriteProposal) => void;
  onAcceptAll: () => void;
  onClose: () => void;
}) {
  const changed = props.proposals.filter((p) => p.changed);
  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog batch-result" role="dialog" aria-modal="true">
        <div className="dialog-title">批量改写提案</div>
        <div className="agent-lead">
          {props.proposals.length} 段里有 {changed.length} 段真改了
          {props.skipped > 0 ? `；另有 ${props.skipped} 段没轮到（一次最多 12 段）` : ''}。
        </div>

        <div className="batch-list">
          {props.proposals.map((p) => {
            const lines = diffLines(p.before, p.after).filter((l) => l.kind !== 'same');
            return (
              <div key={p.blockId} className={`batch-item ${p.changed ? '' : 'same'}`}>
                <div className="batch-head">
                  <span className="batch-tag">{p.changed ? '有改动' : '没改动'}</span>
                  {p.note && <span className="batch-note">{p.note}</span>}
                  <div className="spacer" />
                  <button disabled={props.busy || !p.changed} onClick={() => props.onAccept(p)}>
                    接受这一段
                  </button>
                </div>
                <div className="rewrite-diff">
                  {lines.slice(0, 12).map((l, i) => (
                    <div key={i} className={`rewrite-line ${l.kind}`}>
                      {l.kind === 'added' ? '＋' : '－'} {l.text}
                    </div>
                  ))}
                  {lines.length > 12 && <div className="dim">…还有 {lines.length - 12} 行</div>}
                </div>
              </div>
            );
          })}
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            都不要
          </button>
          <button className="primary" disabled={props.busy || !changed.length} onClick={props.onAcceptAll}>
            {props.busy ? '正在落库…' : `全部接受（${changed.length} 段）`}
          </button>
        </div>
      </div>
    </div>
  );
}
