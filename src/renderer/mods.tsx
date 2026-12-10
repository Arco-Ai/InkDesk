import { useRef, useState } from 'react';
import type { ModEntry, ModInput, ModLoreItem, ModPackage, ModParam, ModPresets, ModScope } from '../shared/mods.js';
import { MOD_CLAIMS, claimLabel } from '../shared/mods.js';
import type { ModsPayload, ModView } from './api.js';

/**
 * MOD 栈面板。
 *
 * 四件事必须一眼看得见，否则这个面板就只是个列表：
 *   ① 这一场到底哪些模块生效（作用域是 MOD 最常被误解的地方）
 *   ② 谁和谁打架（冲突黄条，二选一）
 *   ③ 每个模块吃多少 token
 *   ④ 提示词里有没有没被替换的 {{变量}}——它会让作者以为写对了
 */

export interface ModDraft {
  id?: string;
  name: string;
  desc: string;
  prompt: string;
  claims: string[];
  params: ModParam[];
  presets: ModPresets;
  lore: ModLoreItem[];
  scope: ModScope;
  enabled: boolean;
}

export function emptyModDraft(): ModDraft {
  return {
    name: '',
    desc: '',
    prompt: '',
    claims: [],
    params: [],
    presets: {},
    lore: [],
    scope: {},
    enabled: true,
  };
}

export function draftOfMod(m: ModEntry): ModDraft {
  return {
    id: m.id,
    name: m.name,
    desc: m.desc,
    prompt: m.prompt,
    claims: [...m.claims],
    params: m.params.map((p) => ({ ...p })),
    presets: { ...m.presets },
    lore: m.lore.map((x) => ({ ...x })),
    scope: { ...m.scope },
    enabled: m.enabled,
  };
}

export function draftToInput(d: ModDraft): ModInput {
  return {
    name: d.name.trim(),
    desc: d.desc,
    prompt: d.prompt,
    claims: d.claims,
    params: d.params,
    presets: d.presets,
    lore: d.lore,
    scope: d.scope,
    enabled: d.enabled,
  };
}

const SOURCE_LABEL: Record<string, string> = {
  local: '手写',
  config: '配置另存',
  import: '导入',
};

export interface ScopeOption {
  id: string;
  title: string;
  scenes: { id: string; title: string }[];
}

export interface ModsPanelProps {
  payload: ModsPayload | null;
  busy: boolean;
  onNew: () => void;
  onEdit: (m: ModView) => void;
  onToggle: (m: ModView) => void;
  onMove: (m: ModView, dir: 'up' | 'down') => void;
  onDelete: (m: ModView) => void;
  onExport: (m: ModView) => void;
  onSaveFromConfig: () => void;
  onImport: (pkg: ModPackage) => void;
  /** 学文风：把这本书的成稿统计成一张文风卡，再存成 MOD */
  onLearnStyle?: () => void;
  onKeepOnly: (keepId: string, dropIds: string[]) => void;
}

export function ModsPanel(props: ModsPanelProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [importErr, setImportErr] = useState('');
  const mods = props.payload?.mods ?? [];
  const activeCount = mods.filter((m) => m.active).length;

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setImportErr('');
    try {
      const text = await file.text();
      const pkg = JSON.parse(text) as ModPackage;
      if (pkg.format !== 'inkdesk-mod') throw new Error('这不是 MOD 包（format 不是 inkdesk-mod）');
      props.onImport(pkg);
    } catch (e) {
      setImportErr((e as Error).message);
    }
  };

  return (
    <>
      <div className="kv">
        <span>本场生效</span>
        <b>
          {activeCount} / {mods.length} 个
        </b>
      </div>
      <div className="kv">
        <span>MOD 占 token</span>
        <b>{(props.payload?.tokens ?? 0).toLocaleString()}</b>
      </div>

      <div className="mod-toolbar">
        <button className="ghost" disabled={props.busy} onClick={props.onNew}>
          ＋ 新建
        </button>
        <button className="ghost" disabled={props.busy} onClick={props.onSaveFromConfig} title="把当前这本书的前置词、后置词、参数与设定整体存成一个 MOD">
          存为 MOD
        </button>
        <button className="ghost" disabled={props.busy} onClick={() => fileRef.current?.click()} title="导入别人给的 .inkdesk-mod.json">
          导入
        </button>
        {props.onLearnStyle && (
          <button
            className="ghost"
            disabled={props.busy}
            onClick={props.onLearnStyle}
            title="统计这本书已经写出来的正文（句长、段长、对白、标点），拼成一段提示词存成 MOD"
          >
            学文风
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </div>
      {importErr && <div className="mod-warn">{importErr}</div>}

      {props.payload?.conflicts.map((c) => (
        <div className="mod-conflict" key={c.claim}>
          <div className="mod-conflict-text">
            <i className="mk-warn">!</i> 「{claimLabel(c.claim)}」被 {c.mods.length} 个模块同时声明：
            {c.mods.map((m) => m.name).join('、')}
          </div>
          <div className="mod-conflict-acts">
            {c.mods.map((m) => (
              <button
                key={m.id}
                className="ghost"
                disabled={props.busy}
                onClick={() => props.onKeepOnly(m.id, c.mods.filter((x) => x.id !== m.id).map((x) => x.id))}
              >
                只留「{m.name}」
              </button>
            ))}
          </div>
        </div>
      ))}

      {mods.length === 0 && (
        <div className="hint" style={{ color: 'var(--ink-3)' }}>
          还没有模块。写一套顺手的规矩（前置词 + 后置词 + 参数 + 设定），点「存为 MOD」就能打包带走。
        </div>
      )}

      <div className="mod-list">
        {mods.map((m, i) => (
          <div className={`mod-row ${m.active ? '' : 'off'} ${m.enabled ? '' : 'disabled'}`} key={m.id}>
            <div className="mod-main" onClick={() => props.onEdit(m)} title="点开改">
              <div className="mod-name">
                {m.name}
                <span className="mod-tag">{SOURCE_LABEL[m.source] ?? m.source}</span>
                {m.scope.sceneId ? (
                  <span className="mod-tag scope">只这一场</span>
                ) : m.scope.chapterId ? (
                  <span className="mod-tag scope">只这一章</span>
                ) : m.scope.volumeId ? (
                  <span className="mod-tag scope">只这一卷</span>
                ) : null}
              </div>
              <div className="mod-meta">
                {m.tokens.toLocaleString()} token
                {m.params.length > 0 && ` · ${m.params.length} 个参数`}
                {m.lore.length > 0 && ` · 带 ${m.lore.length} 条设定`}
                {m.presets.prefix || m.presets.suffix ? ' · 带前后置词' : ''}
                {!m.enabled && ' · 已停用'}
                {m.enabled && !m.active && ' · 不在本场作用域'}
              </div>
              {m.unresolved.length > 0 && (
                <div className="mod-warn">
                  提示词里的 {m.unresolved.map((v) => `{{${v}}}`).join('、')} 没有对应参数，原样送出去了
                </div>
              )}
            </div>
            <div className="mod-acts">
              <button
                className="mod-mini"
                disabled={props.busy || i === 0}
                onClick={() => props.onMove(m, 'up')}
                title="上移"
              >
                ↑
              </button>
              <button
                className="mod-mini"
                disabled={props.busy || i === mods.length - 1}
                onClick={() => props.onMove(m, 'down')}
                title="下移"
              >
                ↓
              </button>
              <button
                className={`mod-switch ${m.enabled ? 'on' : ''}`}
                disabled={props.busy}
                onClick={() => props.onToggle(m)}
                title={m.enabled ? '停用' : '启用'}
              >
                <i />
              </button>
              <button className="mod-mini" disabled={props.busy} onClick={() => props.onExport(m)} title="导出成单文件">
                ⇩
              </button>
              <button className="mod-mini danger" disabled={props.busy} onClick={() => props.onDelete(m)} title="删除">
                ×
              </button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/* -------------------------------- 编辑弹窗 -------------------------------- */

export function ModDialog(props: {
  draft: ModDraft;
  busy: boolean;
  error: string;
  chapters: ScopeOption[];
  onChange: (d: ModDraft) => void;
  onSubmit: () => void;
  onDelete?: () => void;
  onCancel: () => void;
}) {
  const d = props.draft;
  const set = (patch: Partial<ModDraft>) => props.onChange({ ...d, ...patch });

  const scopeKind: 'all' | 'volume' | 'chapter' | 'scene' = d.scope.sceneId
    ? 'scene'
    : d.scope.chapterId
      ? 'chapter'
      : d.scope.volumeId
        ? 'volume'
        : 'all';

  const setScopeKind = (kind: 'all' | 'chapter' | 'scene') => {
    if (kind === 'all') set({ scope: {} });
    else if (kind === 'chapter') set({ scope: { chapterId: props.chapters[0]?.id } });
    else set({ scope: { chapterId: props.chapters[0]?.id, sceneId: props.chapters[0]?.scenes[0]?.id } });
  };

  const chapter = props.chapters.find((c) => c.id === d.scope.chapterId);

  const toggleClaim = (claim: string) => {
    set({ claims: d.claims.includes(claim) ? d.claims.filter((c) => c !== claim) : [...d.claims, claim] });
  };

  const setParam = (i: number, patch: Partial<ModParam>) => {
    set({ params: d.params.map((p, k) => (k === i ? { ...p, ...patch } : p)) });
  };

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div className="dialog mod" role="dialog" aria-modal="true">
        <div className="dialog-title">{d.id ? '改这个模块' : '新建模块'}</div>

        <div className="dialog-label">名字</div>
        <input
          className="dialog-input"
          value={d.name}
          placeholder="比如：冷硬派短句"
          onChange={(e) => set({ name: e.target.value })}
        />

        <div className="dialog-label">一句话说明（可留空）</div>
        <input
          className="dialog-input"
          value={d.desc}
          placeholder="给未来的自己看：这模块是干什么的"
          onChange={(e) => set({ desc: e.target.value })}
        />

        <div className="dialog-label">
          提示词 · 变量：<code>{'{{参数key}}'}</code> <code>{'{{pov}}'}</code> <code>{'{{title}}'}</code>{' '}
          <code>{'{{chapter}}'}</code>
        </div>
        <textarea
          className="dialog-area"
          rows={6}
          value={d.prompt}
          placeholder="这一段会作为「【写作模块 · 名字】」拼进每一轮。写规矩，不要写内容。"
          onChange={(e) => set({ prompt: e.target.value })}
        />

        <div className="dialog-label">声明（两个模块声明同一项就会亮黄条）</div>
        <div className="mod-claims">
          {MOD_CLAIMS.map((c) => (
            <label key={c.value} className={`mod-claim ${d.claims.includes(c.value) ? 'on' : ''}`} title={c.hint}>
              <input type="checkbox" checked={d.claims.includes(c.value)} onChange={() => toggleClaim(c.value)} />
              {c.label}
            </label>
          ))}
        </div>

        <div className="dialog-label">参数（滑块调参用）</div>
        {d.params.map((p, i) => (
          <div className="mod-param" key={i}>
            <input
              className="dialog-input"
              value={p.key}
              placeholder="key"
              onChange={(e) => setParam(i, { key: e.target.value })}
            />
            <input
              className="dialog-input"
              value={p.label}
              placeholder="显示名"
              onChange={(e) => setParam(i, { label: e.target.value })}
            />
            <select
              className="dialog-input"
              value={p.kind}
              onChange={(e) => setParam(i, { kind: e.target.value as 'number' | 'text' })}
            >
              <option value="number">数字</option>
              <option value="text">文字</option>
            </select>
            <input
              className="dialog-input"
              value={String(p.value)}
              placeholder="默认值"
              onChange={(e) =>
                setParam(i, { value: p.kind === 'text' ? e.target.value : Number(e.target.value) || 0 })
              }
            />
            <button className="mod-mini danger" onClick={() => set({ params: d.params.filter((_, k) => k !== i) })}>
              ×
            </button>
          </div>
        ))}
        <button
          className="ghost"
          onClick={() =>
            set({ params: [...d.params, { key: '', label: '', kind: 'number', value: 0, min: 0, max: 10, step: 1 }] })
          }
        >
          ＋ 加一个参数
        </button>

        <div className="dialog-label">作用域</div>
        <div className="mod-scope">
          <select className="dialog-input" value={scopeKind === 'volume' ? 'all' : scopeKind} onChange={(e) => setScopeKind(e.target.value as 'all' | 'chapter' | 'scene')}>
            <option value="all">整本书</option>
            <option value="chapter">只对某一章</option>
            <option value="scene">只对某一场</option>
          </select>
          {scopeKind !== 'all' && (
            <select
              className="dialog-input"
              value={d.scope.chapterId ?? ''}
              onChange={(e) => set({ scope: { chapterId: e.target.value, sceneId: undefined } })}
            >
              {props.chapters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}
          {scopeKind === 'scene' && (
            <select
              className="dialog-input"
              value={d.scope.sceneId ?? ''}
              onChange={(e) => set({ scope: { ...d.scope, sceneId: e.target.value } })}
            >
              {(chapter?.scenes ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="dialog-label">附带的配置（留空即不干预）</div>
        <div className="mod-presets">
          <textarea
            className="dialog-area"
            rows={2}
            value={d.presets.prefix ?? ''}
            placeholder="前置词：拼在作品级前置词之后"
            onChange={(e) => set({ presets: { ...d.presets, prefix: e.target.value } })}
          />
          <textarea
            className="dialog-area"
            rows={2}
            value={d.presets.suffix ?? ''}
            placeholder="后置词：拼在作品级后置词之后（越靠近生成点权重越高）"
            onChange={(e) => set({ presets: { ...d.presets, suffix: e.target.value } })}
          />
          <div className="mod-preset-row">
            <input
              className="dialog-input"
              value={d.presets.pov ?? ''}
              placeholder="覆盖叙述视角（可留空）"
              onChange={(e) => set({ presets: { ...d.presets, pov: e.target.value || undefined } })}
            />
            <input
              className="dialog-input"
              value={d.presets.temperature === undefined ? '' : String(d.presets.temperature)}
              placeholder="temperature（可留空）"
              onChange={(e) =>
                set({
                  presets: { ...d.presets, temperature: e.target.value === '' ? undefined : Number(e.target.value) },
                })
              }
            />
          </div>
        </div>

        {d.lore.length > 0 && (
          <div className="mod-lore">
            附带 {d.lore.length} 条设定：{d.lore.map((x) => x.title).join('、')}
            <div className="hint">它们只在模块启用且在作用域内时参与匹配。</div>
          </div>
        )}

        {props.error && <div className="dialog-error">{props.error}</div>}

        <div className="dialog-actions">
          {props.onDelete && (
            <button className="ghost" style={{ marginRight: 'auto' }} disabled={props.busy} onClick={props.onDelete}>
              删除
            </button>
          )}
          <button className="ghost" onClick={props.onCancel}>
            取消
          </button>
          <button className="primary" disabled={props.busy} onClick={props.onSubmit}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------ 存为 MOD ------------------------------ */

export function SaveModDialog(props: {
  busy: boolean;
  error: string;
  onSubmit: (v: { name: string; desc: string; includeLore: boolean }) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [includeLore, setIncludeLore] = useState(true);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div className="dialog" role="dialog" aria-modal="true">
        <div className="dialog-title">把当前配置存为 MOD</div>
        <div className="dialog-hint">
          会带走这本书现在的前置词、后置词、叙述视角与采样参数。带上设定后，这个 MOD 换一本书也能原样生效。
        </div>
        <div className="dialog-label">名字</div>
        <input
          className="dialog-input"
          value={name}
          placeholder="比如：我的悬疑腔"
          onChange={(e) => setName(e.target.value)}
        />
        <div className="dialog-label">说明（可留空）</div>
        <input className="dialog-input" value={desc} onChange={(e) => setDesc(e.target.value)} />
        <label className="mod-claim on" style={{ marginTop: 10 }}>
          <input type="checkbox" checked={includeLore} onChange={(e) => setIncludeLore(e.target.checked)} />
          把已启用的设定条目一起带走
        </label>
        {props.error && <div className="dialog-error">{props.error}</div>}
        <div className="dialog-actions">
          <button className="ghost" onClick={props.onCancel}>
            取消
          </button>
          <button
            className="primary"
            disabled={props.busy || !name.trim()}
            onClick={() => props.onSubmit({ name: name.trim(), desc, includeLore })}
          >
            存成 MOD
          </button>
        </div>
      </div>
    </div>
  );
}
