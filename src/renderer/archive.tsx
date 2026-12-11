import { useEffect, useState } from 'react';
import type { Block, ProjectCard } from '../shared/types.js';
import type { DiffSummary } from '../core/archive/snapshot.js';
import type { SnapshotMeta } from './api.js';

/**
 * 存档面板。
 *
 * 作者要的不是「版本树」，是**改坏了能回**。所以这里只做三件事：
 * 现在存一份、看这一份和现在差在哪、回到那一份。
 *
 * 对比按场给出「+字数 / -字数」与前几处变更行——全书的 diff 没有阅读价值，
 * "第 2 章第 3 场多了两段"才是能判断的信息。
 */
export function SnapshotDialog(props: {
  snapshots: SnapshotMeta[];
  busy: boolean;
  diff: { id: string; data: DiffSummary } | null;
  onClose: () => void;
  onNew: () => void;
  onDiff: (id: string) => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog archive" role="dialog" aria-modal="true">
        <div className="dialog-title">存档</div>
        <div className="archive-lead">
          恢复只回正文，不动章节结构与轮次；恢复之前会自动把"现在"再存一份，所以恢复本身也可以后悔。
        </div>

        <div className="archive-head">
          <span>{props.snapshots.length} 份快照</span>
          <span className="spacer" />
          <button className="primary" disabled={props.busy} onClick={props.onNew}>
            ＋ 现在就存一份
          </button>
        </div>

        {props.snapshots.length === 0 && (
          <div className="archive-empty">还没有快照。改动大的时候手动存一份，或者用「回收站」找回被删的书。</div>
        )}

        <div className="archive-list">
          {props.snapshots.map((s) => (
            <div className="archive-row" key={s.id}>
              <div className="archive-main">
                <div className="archive-label">
                  {s.label}
                  {s.reason === 'pre-restore' && <span className="archive-tag">恢复前自动</span>}
                </div>
                <div className="archive-meta">
                  {s.chars.toLocaleString()} 字 · {s.blocks} 块 · {fmtAgo(s.createdAt)}
                </div>
              </div>
              <div className="archive-acts">
                <button className="ghost archive-btn" onClick={() => props.onDiff(s.id)}>
                  对比
                </button>
                {confirmId === s.id ? (
                  <>
                    <button
                      className="primary archive-btn"
                      disabled={props.busy}
                      onClick={() => {
                        props.onRestore(s.id);
                        setConfirmId(null);
                      }}
                    >
                      确认恢复
                    </button>
                    <button className="ghost archive-btn" onClick={() => setConfirmId(null)}>
                      算了
                    </button>
                  </>
                ) : (
                  <>
                    <button className="ghost archive-btn" disabled={props.busy} onClick={() => setConfirmId(s.id)}>
                      恢复
                    </button>
                    <button className="archive-x" title="删掉这份快照" onClick={() => props.onDelete(s.id)}>
                      ×
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        {props.diff && (
          <div className="archive-diff">
            <div className="archive-diff-head">
              与现在相比：<b className="add">+{props.diff.data.charsAdded.toLocaleString()}</b> /{' '}
              <b className="del">-{props.diff.data.charsRemoved.toLocaleString()}</b>
              <span className="dim">
                {props.diff.data.scenes.length} 场有差异
              </span>
            </div>
            {props.diff.data.scenes.length === 0 && <div className="archive-empty">和现在一模一样。</div>}
            {props.diff.data.scenes.map((d) => (
              <div className="diff-scene" key={`${d.chapterIdx}-${d.sceneIdx}`}>
                <div className="diff-scene-head">
                  {d.label}
                  <span className="dim">
                    +{d.added} / -{d.removed}
                  </span>
                </div>
                {d.lines.map((l, i) => (
                  <div className={`diff-line ${l.kind}`} key={i}>
                    <span className="diff-sign">{l.kind === 'added' ? '+' : l.kind === 'removed' ? '−' : ' '}</span>
                    {l.text || '（空行）'}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 恢复回来的正文。
 *
 * 恢复是按位置覆盖的：快照里有、现在没有的那一段会被补建，而补出来的块
 * **不属于任何一轮**（不假装它是谁写的，否则要点、调用记录都会对不上）。
 * 于是气泡视图按轮次取正文时会漏掉它——正文回来了却看不见，比丢字更糟。
 * 所以单独给一张卡片，标题就写明白它是什么。
 */
export function RestoredProse(props: { blocks: Block[]; onEdit: (id: string) => void }) {
  return (
    <div className="turn accepted restored">
      <div className="turn-head">
        <span>恢复回来的正文</span>
        <span>·</span>
        <span>{props.blocks.length} 段 · 不属于任何一轮</span>
      </div>
      {props.blocks.map((b) => (
        <div className="restored-block" key={b.id}>
          {b.text
            .split(/\n{2,}|\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          <button className="ghost restored-edit" onClick={() => props.onEdit(b.id)}>
            改这一段
          </button>
        </div>
      ))}
    </div>
  );
}

function fmtAgo(ts: number): string {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/* -------------------------------- 回收站 -------------------------------- */

export function TrashDialog(props: {
  projects: (ProjectCard & { deletedAt: number })[];
  storage: { dirs: { name: string; bytes: number }[]; total: number } | null;
  busy: boolean;
  onClose: () => void;
  onRestore: (id: string) => void;
  /** locked 决定要不要先问口令：锁不会因为书进了回收站就消失 */
  onPurge: (id: string, title: string, locked: boolean) => void;
}) {
  const [purgeId, setPurgeId] = useState<string | null>(null);
  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog archive" role="dialog" aria-modal="true">
        <div className="dialog-title">回收站</div>
        <div className="archive-lead">
          这儿只放书架里删掉的书。恢复之后回到书架，设定、记忆、存档都还在——删书从来只是打了个标记。
        </div>

        {props.projects.length === 0 && <div className="archive-empty">回收站是空的。</div>}

        <div className="archive-list">
          {props.projects.map((p) => (
            <div className="archive-row" key={p.id}>
              <div className="archive-main">
                <div className="archive-label">{p.title}</div>
                <div className="archive-meta">
                  {p.chapters} 章 · {p.chars.toLocaleString()} 字 · 删于 {fmtAgo(p.deletedAt)}
                </div>
              </div>
              <div className="archive-acts">
                <button className="ghost archive-btn" disabled={props.busy} onClick={() => props.onRestore(p.id)}>
                  恢复
                </button>
                {purgeId === p.id ? (
                  <>
                    <button
                      className="primary archive-btn danger"
                      disabled={props.busy}
                      onClick={() => {
                        props.onPurge(p.id, p.title, Boolean(p.locked));
                        setPurgeId(null);
                      }}
                    >
                      确认彻底删
                    </button>
                    <button className="ghost archive-btn" onClick={() => setPurgeId(null)}>
                      算了
                    </button>
                  </>
                ) : (
                  <button className="archive-x" title="彻底删除（不进回收站）" onClick={() => setPurgeId(p.id)}>
                    ×
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {props.storage && (
          <div className="storage">
            <div className="storage-head">
              数据目录占用 <b>{fmtBytes(props.storage.total)}</b>
            </div>
            <div className="storage-bars">
              {props.storage.dirs.map((d) => {
                const pct = props.storage!.total ? (d.bytes / props.storage!.total) * 100 : 0;
                return (
                  <div className="storage-row" key={d.name}>
                    <span className="storage-name">{storageLabel(d.name)}</span>
                    <span className="storage-bar">
                      <i style={{ width: `${Math.max(pct, d.bytes ? 1.5 : 0)}%` }} />
                    </span>
                    <span className="storage-num">{fmtBytes(d.bytes)}</span>
                  </div>
                );
              })}
            </div>
            <div className="storage-note">
              备份是每次迁移 schema 前自动打的整库快照。它只会增加不会自己删——攒到几个 G 时手动清一下最划算。
            </div>
          </div>
        )}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function storageLabel(name: string): string {
  switch (name) {
    case 'backups':
      return '备份（迁移前整库）';
    case 'covers':
      return '封面图';
    case 'exports':
      return '导出临时文件';
    default:
      return '数据库与设置';
  }
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 存档面板打开时才去问一次磁盘：这个数字变得慢，不需要常驻轮询 */
export function useStorage(open: boolean, load: () => Promise<{ dirs: { name: string; bytes: number }[]; total: number }>) {
  const [storage, setStorage] = useState<{ dirs: { name: string; bytes: number }[]; total: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    void load().then(setStorage).catch(() => undefined);
  }, [open, load]);
  return storage;
}
