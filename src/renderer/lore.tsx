import { useEffect, useMemo, useRef, useState } from 'react';
import type { LoreEntry, LoreKind, LoreTrigger } from '../shared/lore.js';
import { LORE_KINDS, LORE_KIND_LABEL, LORE_TRIGGERS, LORE_TRIGGER_LABEL, splitKeys } from '../shared/lore.js';
import { matchLore } from '../core/lore/match.js';
import { REASON_LABEL, hybridSearch } from '../core/lore/search.js';
import { estimateTokens } from '../core/pipeline/tokens.js';

/**
 * 设定抽屉。
 *
 * 三件事必须同时看得见，否则这个面板就只是个列表：
 *   ① 这一轮到底带了哪几条（命中预览）
 *   ② 带了多少 token（预算条），以及"为什么没带"
 *   ③ 一条也不用进别的页面就能改（就地编辑、就地停用）
 *
 * 匹配在本地跑——和生成时用的是同一个纯函数，所以预览与实际下发不会漂移。
 */
export function LorePanel(props: {
  entries: LoreEntry[];
  /** 检索面：上一段正文 + 最近一次概要。和生成时同样的算法 */
  matchText: string;
  busy: boolean;
  onNew: () => void;
  onEdit: (e: LoreEntry) => void;
  onToggle: (e: LoreEntry) => void;
  /** 导入角色卡：文件交给外面解析，面板只管把入口摆出来 */
  onImportCard?: (file: File) => void;
  /** 认不出卡片时的话；空串表示没有错 */
  importErr?: string;
}) {
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const cardRef = useRef<HTMLInputElement>(null);
  /**
   * 搜设定：关键词 + 全文 + 相似，三路融合。
   *
   * 存在的理由很具体：条目一多，作者想找"那条规矩"却只记得住半句话。
   * 面板本身按类型分组按命中排序，都不是"找东西"的姿势。
   */
  const found = useMemo(() => {
    const q = query.trim();
    if (!q) return [];
    const docs = props.entries.map((e) => ({ id: e.id, title: e.title, body: e.body, keys: e.keys }));
    const byId = new Map(props.entries.map((e) => [e.id, e]));
    return hybridSearch(docs, q, { limit: 12 })
      .map((h) => ({ hit: h, entry: byId.get(h.id)! }))
      .filter((x) => Boolean(x.entry));
  }, [props.entries, query]);
  const result = useMemo(
    () => matchLore(props.entries, { text: props.matchText }),
    [props.entries, props.matchText],
  );
  const hitIds = new Set(result.hits.map((h) => h.id));

  const groups = LORE_KINDS.map((k) => ({
    ...k,
    list: props.entries.filter((e) => e.kind === k.value),
  })).filter((g) => g.list.length);

  return (
    <>
      <div className="kv">
        <span>本轮带入</span>
        <b>
          {result.hits.length} / {props.entries.length} 条
        </b>
      </div>
      <div className="kv">
        <span>设定占 token</span>
        <b>{result.tokens.toLocaleString()}</b>
      </div>
      {/*
        预算条按「常驻 / 命中 / 检索」三段拆开画。
        一条粗条只能看出总量，看不出"青崖观这条吃了大半"——那才是真正要调的东西。
      */}
      <div className="lore-bar" title="常驻 · 命中 · 检索">
        {(['always', 'key', 'auto'] as const).map((k) => {
          const t = result.hits.filter((h) => h.reason === k).reduce((s, h) => s + h.tokens, 0);
          const pct = result.tokens ? (t / result.tokens) * 100 : 0;
          if (!t) return null;
          return (
            <span
              key={k}
              className={`lore-bar-part ${k}`}
              style={{ width: `${pct}%` }}
              title={`${k === 'always' ? '常驻' : k === 'key' ? '关键词命中' : '检索'}：${t} token`}
            />
          );
        })}
      </div>
      <div className="lore-legend">
        <span>
          <i className="dot always" />
          常驻 {result.bundle.always.length}
        </span>
        <span>
          <i className="dot key" />
          命中 {result.bundle.keyed.length}
        </span>
        <span>
          <i className="dot auto" />
          检索 {result.bundle.auto.length}
        </span>
        {result.skipped.length > 0 && (
          <span className="dim" title={result.skipped.map((s) => `${s.title}：${skipReason(s.reason)}`).join('\n')}>
            跳过 {result.skipped.length}
          </span>
        )}
      </div>

      <div className="lore-toolbar">
        <button className="lore-new" onClick={props.onNew} disabled={props.busy}>
          ＋ 新建条目
        </button>
        {props.onImportCard && (
          <>
            <button
              className="ghost"
              disabled={props.busy}
              onClick={() => cardRef.current?.click()}
              title="SillyTavern 角色卡：PNG（卡在图片里）或 JSON"
            >
              导入角色卡
            </button>
            <input
              ref={cardRef}
              type="file"
              accept="image/png,application/json,.png,.json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                // 先清空再交出去：同一个文件连选两次，change 不会再触发
                e.target.value = '';
                if (f) props.onImportCard?.(f);
              }}
            />
          </>
        )}
        <span className="dim">按上一段与最近一次概要估算</span>
      </div>
      {props.importErr && <div className="mod-warn">{props.importErr}</div>}

      <input
        className="dialog-input lore-search"
        value={query}
        placeholder="搜设定：关键词、字面、相似都认"
        onChange={(e) => setQuery(e.target.value)}
      />

      {query.trim() !== '' && (
        <div className="lore-found">
          {found.length === 0 ? (
            <div className="lore-empty">没找到「{query.trim()}」。这说明它该被建一条。</div>
          ) : (
            found.map(({ hit, entry }) => (
              <div key={entry.id} className="lore-row" onClick={() => props.onEdit(entry)}>
                <span className="lore-title">{entry.title}</span>
                <span className="lore-keys">{hit.reasons.map((r) => REASON_LABEL[r]).join(' · ')}</span>
                <span className="lore-tok">
                  {entry.body.replace(/\n+/g, ' / ').slice(0, 26)}
                  {entry.body.length > 26 ? '…' : ''}
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {props.entries.length === 0 ? (
        <div className="lore-empty">
          还没有设定。写长篇最容易出的问题不是"想不起来"，是"想起来了但没写进去"——
          把世界观铁律、人物档案、地名建到这儿，每轮按命中自动带。
        </div>
      ) : (
        groups.map((g) => (
          <div className="lore-group" key={g.value}>
            <button
              className="lore-group-head"
              onClick={() => setFolded({ ...folded, [g.value]: !folded[g.value] })}
              title={g.hint}
            >
              <span className={`lore-caret ${folded[g.value] ? '' : 'open'}`}>›</span>
              {g.label}
              <span className="set-count">{g.list.length}</span>
            </button>
            {!folded[g.value] &&
              g.list.map((e) => (
                <div
                  key={e.id}
                  className={`lore-row ${hitIds.has(e.id) ? 'hit' : ''} ${e.enabled ? '' : 'off'}`}
                  onClick={() => props.onEdit(e)}
                >
                  <span className={`lore-dot ${hitIds.has(e.id) ? 'on' : ''} ${e.trigger}`} />
                  <span className="lore-title">{e.title}</span>
                  <span className={`lore-trigger ${e.trigger}`}>{LORE_TRIGGER_LABEL[e.trigger]}</span>
                  {e.keys.length > 0 && (
                    <span className="lore-keys" title={e.keys.join('、')}>
                      {e.keys.slice(0, 3).join('、')}
                      {e.keys.length > 3 ? ' …' : ''}
                    </span>
                  )}
                  <span className="lore-tok">{estimateTokens(`- ${e.title}：${e.body.replace(/\n+/g, ' / ')}`)}</span>
                  <button
                    className="lore-switch"
                    title={e.enabled ? '停用（本轮不带）' : '启用'}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      props.onToggle(e);
                    }}
                  >
                    {e.enabled ? '●' : '○'}
                  </button>
                </div>
              ))}
          </div>
        ))
      )}
    </>
  );
}

function skipReason(r: string): string {
  switch (r) {
    case 'disabled':
      return '已停用';
    case 'no-keys':
      return '没有触发词（这个档永远不会命中）';
    case 'no-hit':
      return '这轮没命中';
    case 'over-topk':
      return '命中数排在 K 之外';
    default:
      return '空条目';
  }
}

/* ------------------------------ 编辑弹窗 ------------------------------ */

export interface LoreDraft {
  id?: string;
  kind: LoreKind;
  title: string;
  keys: string;
  trigger: LoreTrigger;
  body: string;
  priority: number;
  enabled: boolean;
}

export function emptyDraft(patch?: Partial<LoreDraft>): LoreDraft {
  return {
    kind: 'setting',
    title: '',
    keys: '',
    trigger: 'auto',
    body: '',
    priority: 0,
    enabled: true,
    ...patch,
  };
}

export function draftOf(e: LoreEntry): LoreDraft {
  return {
    id: e.id,
    kind: e.kind,
    title: e.title,
    keys: e.keys.join('，'),
    trigger: e.trigger,
    body: e.body,
    priority: e.priority,
    enabled: e.enabled,
  };
}

export function LoreDialog(props: {
  draft: LoreDraft;
  busy: boolean;
  error: string;
  onChange: (d: LoreDraft) => void;
  onSubmit: () => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const { draft } = props;
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onCancel();
      // 正文是多行，回车留给换行；用 Ctrl/⌘+回车提交
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) props.onSubmit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const needKeys = draft.trigger !== 'always';
  const keys = splitKeys(draft.keys);
  const canSubmit = Boolean(draft.title.trim()) && (!needKeys || keys.length > 0) && !props.busy;

  return (
    <div className="prov-mask" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div className="prov-form lore-form" role="dialog" aria-modal="true">
        <div className="prov-tabs">
          <span className="prov-form-title">{draft.id ? '编辑设定条目' : '新建设定条目'}</span>
        </div>
        <div className="prov-form-body">
          <div className="lore-two">
            <label className="prov-field">
              <span className="prov-label">分类</span>
              <select
                className="prov-select"
                value={draft.kind}
                onChange={(e) => props.onChange({ ...draft, kind: e.target.value as LoreKind })}
              >
                {LORE_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label} · {k.hint}
                  </option>
                ))}
              </select>
            </label>
            <label className="prov-field">
              <span className="prov-label">优先级</span>
              <input
                className="prov-input"
                type="number"
                value={draft.priority}
                onChange={(e) => props.onChange({ ...draft, priority: Number(e.target.value) || 0 })}
              />
            </label>
          </div>

          <label className="prov-field">
            <span className="prov-label">标题</span>
            <input
              ref={titleRef}
              className="prov-input"
              value={draft.title}
              placeholder="林昭 / 青崖观 / 没有魔法"
              onChange={(e) => props.onChange({ ...draft, title: e.target.value })}
            />
          </label>

          <div className="prov-field">
            <span className="prov-label">什么时候带</span>
            <div className="lore-triggers">
              {LORE_TRIGGERS.map((t) => (
                <button
                  key={t.value}
                  className={`lore-trigger-btn ${draft.trigger === t.value ? 'on' : ''}`}
                  onClick={() => props.onChange({ ...draft, trigger: t.value })}
                  title={t.hint}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <span className="prov-hint">{LORE_TRIGGERS.find((t) => t.value === draft.trigger)!.hint}</span>
          </div>

          {needKeys && (
            <label className="prov-field">
              <span className="prov-label">触发词</span>
              <input
                className="prov-input"
                value={draft.keys}
                placeholder="林昭，阿昭（逗号、顿号或换行分隔）"
                onChange={(e) => props.onChange({ ...draft, keys: e.target.value })}
              />
              <span className={`prov-hint ${keys.length ? 'ok' : 'bad'}`}>
                {keys.length ? `已认到 ${keys.length} 个：${keys.join('、')}` : '至少要一个词，否则它永远不会被带进去'}
              </span>
            </label>
          )}

          <label className="prov-field">
            <span className="prov-label">正文（会原样送进提示词）</span>
            <textarea
              className="lore-area"
              value={draft.body}
              placeholder="三十上下，左眉有一道旧疤，惯用左手，说话前先笑一下。"
              onChange={(e) => props.onChange({ ...draft, body: e.target.value })}
            />
            <span className="prov-hint">
              约 {draft.title || draft.body ? estimateTokens(`- ${draft.title}：${draft.body}`) : 0} token。
              写成"可以直接照着写"的样子，比写成资料卡有用。
            </span>
          </label>

          <label className="lore-check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => props.onChange({ ...draft, enabled: e.target.checked })}
            />
            启用（停用后不进任何一轮，但保留在这张表里）
          </label>

          {props.error && <div className="prov-error">{props.error}</div>}
        </div>
        <div className="prov-foot">
          {draft.id && props.onDelete && (
            <button className="prov-danger" onClick={props.onDelete} disabled={props.busy}>
              删除条目
            </button>
          )}
          <span className="set-side-spacer" />
          <button className="ghost" onClick={props.onCancel}>
            取消
          </button>
          <button className="primary" disabled={!canSubmit} onClick={props.onSubmit}>
            {props.busy ? '保存中…' : draft.id ? '保存' : '创建'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 划词入库时预填：标题取前 12 字，正文放原句，触发词取首个短语 */
export function draftFromSelection(text: string, kind: LoreKind = 'character'): LoreDraft {
  const clean = text.replace(/\s+/g, ' ').trim();
  const title = clean.slice(0, 12);
  return emptyDraft({
    kind,
    title,
    body: clean,
    keys: clean.slice(0, 6),
    trigger: 'key',
  });
}
