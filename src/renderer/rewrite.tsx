import { useState } from 'react';
import { REWRITE_ACTIONS, type RewriteAction } from '../core/rewrite/actions.js';
import { REVIEW_KIND_LABEL, type ReviewIssue } from '../core/rewrite/review.js';
import { diffLines } from '../core/archive/snapshot.js';
import type { RewriteProposal } from './api.js';

/**
 * 划词工具条 + 改写提案 + 审稿清单。
 *
 * 一条硬规矩贯穿这三个组件：**AI 的改动永远是提案**。
 * 提案以 diff 的形式出现，人点「接受」才落库；不接受就当它没发生过。
 */

export function SelectionToolbar(props: {
  x: number;
  y: number;
  busy: boolean;
  /** 选区落在哪一块：拿不到就只给「存为设定」 */
  blockId: string | null;
  /** 选区落在资料注入块：直接给「改选中 / 删选中」，不必绕模型 */
  injected: boolean;
  onRewrite: (action: RewriteAction) => void;
  /** 把选中的字替换成新文字（本地直改，不过模型） */
  onEditSelection: () => void;
  /** 把选中的字删掉 */
  onDeleteSelection: () => void;
  onSaveLore: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className="sel-toolbar"
      style={{ left: props.x, top: props.y }}
      onMouseDown={(e) => e.preventDefault()}
    >
      {props.blockId && props.injected && (
        <>
          <button className="sel-local" disabled={props.busy} title="把这几句替换成你输入的文字" onClick={props.onEditSelection}>
            ✎ 改选中
          </button>
          <button className="sel-local sel-danger" disabled={props.busy} title="把选中的这几句删掉" onClick={props.onDeleteSelection}>
            ✕ 删选中
          </button>
          <span className="sel-sep" />
        </>
      )}
      {props.blockId ? (
        REWRITE_ACTIONS.map((a) => (
          <button key={a.key} disabled={props.busy} title={a.hint} onClick={() => props.onRewrite(a.key)}>
            {a.label}
          </button>
        ))
      ) : (
        <span className="sel-note">这段不在正文块里</span>
      )}
      <span className="sel-sep" />
      <button onClick={props.onSaveLore} title="把选中的这段建成设定条目">
        ＋ 存为设定
      </button>
      <button className="sel-x" onClick={props.onClose} title="关掉">
        ×
      </button>
    </div>
  );
}

/** 提案：before / after 的行级 diff，接受才落库 */
export function RewriteDialog(props: {
  proposal: RewriteProposal;
  busy: boolean;
  onAccept: () => void;
  onDiscard: () => void;
}) {
  const p = props.proposal;
  const lines = diffLines(p.before, p.after);
  const changed = lines.some((l) => l.kind !== 'same');

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onDiscard()}>
      <div className="dialog rewrite" role="dialog" aria-modal="true">
        <div className="dialog-title">改写提案</div>
        <div className="rewrite-lead">
          {p.by === 'model' ? '模型给的改法。' : '没有接模型，下面是本地兜底的结果。'}
          接受之前正文一个字都不会动；接受时还会先给这一场存一份版本。
        </div>

        <div className="rewrite-diff">
          {lines.map((l, i) => (
            <div className={`diff-line ${l.kind}`} key={i}>
              <span className="diff-sign">{l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ' '}</span>
              {l.text || '（空行）'}
            </div>
          ))}
        </div>

        {p.note && <div className="rewrite-note">{p.note}</div>}
        {!changed && <div className="rewrite-note">和原来一模一样，不用接受。</div>}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onDiscard}>
            不要了
          </button>
          <button className="primary" disabled={props.busy || !changed} onClick={props.onAccept}>
            接受这一版
          </button>
        </div>
      </div>
    </div>
  );
}

/** 审稿清单：按三级分组，能定位到块的给「按这条改」 */
export function ReviewDialog(props: {
  issues: ReviewIssue[];
  by: 'model' | 'local';
  note: string;
  loading: boolean;
  onClose: () => void;
  onFix: (issue: ReviewIssue) => void;
  /** 整章批量改写：审完稿最想做的事就是"把这一章统一过一遍" */
  onBatch?: () => void;
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const groups: { level: 1 | 2 | 3; label: string; hint: string }[] = [
    { level: 1, label: '会写出矛盾', hint: '不改，几十章之后会自相矛盾' },
    { level: 2, label: '会漏东西', hint: '该收没收、该交代没交代' },
    { level: 3, label: '只是浪费', hint: '重复、水词、段落过长' },
  ];

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog review" role="dialog" aria-modal="true">
        <div className="dialog-title">审稿</div>
        <div className="rewrite-lead">
          {props.by === 'model' ? '模型通读了一遍这一章。' : '没有接模型，只做了本地检查。'}
          审稿只出意见，一个字都不改。
        </div>
        {props.note && <div className="rewrite-note">{props.note}</div>}

        {props.loading && <div className="archive-empty">正在通读这一章…</div>}
        {!props.loading && props.issues.length === 0 && (
          <div className="archive-empty">没查出问题。</div>
        )}

        <div className="review-body">
          {groups.map((g) => {
            const list = props.issues.filter((i) => i.level === g.level);
            if (!list.length) return null;
            return (
              <div className="review-group" key={g.level}>
                <div className="review-group-head">
                  <span className={`health-lv lv${g.level}`}>{g.level}</span>
                  {g.label}
                  <span className="dim">{g.hint}</span>
                </div>
                {list.map((it) => (
                  <div className="review-item" key={it.id}>
                    <div className="review-kind">{REVIEW_KIND_LABEL[it.kind]}</div>
                    {it.quote && (
                      <div
                        className="review-quote"
                        onClick={() => setOpen((o) => ({ ...o, [it.id]: !o[it.id] }))}
                        title="点一下展开全文"
                      >
                        {open[it.id] ? it.quote : `${it.quote.slice(0, 40)}${it.quote.length > 40 ? '…' : ''}`}
                      </div>
                    )}
                    <div className="review-comment">{it.comment}</div>
                    <div className="review-acts">
                      {it.blockId ? (
                        <button className="ghost" onClick={() => props.onFix(it)}>
                          按这条改
                        </button>
                      ) : (
                        <span className="dim">定位不到具体段落，只能自己找</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>

        <div className="dialog-actions">
          {props.onBatch && (
            <button onClick={props.onBatch} title="把这一章的每一段都按同一个动作过一遍，全部以提案呈现">
              整章批量改写…
            </button>
          )}
          <button className="ghost" onClick={props.onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
