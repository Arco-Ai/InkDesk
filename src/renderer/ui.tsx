import { useEffect, useMemo, useRef, useState } from 'react';
import type { Beat, Block, Project, Scene, Strength, Turn } from '../shared/types.js';
import type { PipelinePayload, ScenePayload, SettingsPayload, TreeChapter } from './api.js';

export const STRENGTH_LABEL: Record<Strength, string> = {
  strict: '严格',
  balanced: '平衡',
  free: '自由',
};

export const LANDED_LABEL: Record<string, string> = {
  ok: '已落地',
  suspect: '疑似',
  unknown: '缺失',
};

/* ------------------------------- 顶栏 ------------------------------- */

export function TopBar(props: {
  project: Project | null;
  view: 'bubble' | 'prose';
  onView: (v: 'bubble' | 'prose') => void;
  budget: PipelinePayload | null;
  onExport: (fmt: 'md' | 'txt') => void;
  onSettings: () => void;
  hasKey: boolean;
}) {
  const { project, view, onView, budget, onExport, onSettings, hasKey } = props;
  return (
    <div className="topbar">
      <span className="brand">墨台</span>
      <span className="title">{project?.title ?? '未选择作品'}</span>
      <div className="spacer" />
      {budget && (
        <span className="budget" title={`降级 ${budget.degradeLevel} 级`}>
          上下文 {budget.inputTokens.toLocaleString()} / {budget.contextWindow.toLocaleString()}
          {budget.inputTokens + budget.outputReserve > budget.contextWindow ? ' · 超窗' : ''}
        </span>
      )}
      <div className="seg">
        <button className={view === 'bubble' ? 'on' : ''} onClick={() => onView('bubble')}>
          气泡
        </button>
        <button className={view === 'prose' ? 'on' : ''} onClick={() => onView('prose')}>
          正文
        </button>
      </div>
      <button onClick={() => onExport('txt')}>导出 txt</button>
      <button onClick={() => onExport('md')}>md</button>
      <button onClick={onSettings} title={hasKey ? '已配置 Key' : '还没有配置 Key'}>
        设置
      </button>
    </div>
  );
}

/* ------------------------------- 左栏 ------------------------------- */

export function LeftRail(props: {
  projects: (Project & { chapterCount: number })[];
  currentProjectId: string | null;
  tree: { project: Project; chapters: TreeChapter[] } | null;
  currentSceneId: string | null;
  onOpenProject: (id: string) => void;
  onCreateProject: () => void;
  onAddChapter: () => void;
  onOpenScene: (id: string) => void;
}) {
  const { projects, currentProjectId, tree, currentSceneId } = props;
  return (
    <aside className="rail">
      <h3>作品库</h3>
      {projects.map((p) => (
        <div
          key={p.id}
          className={`item ${p.id === currentProjectId ? 'active' : ''}`}
          onClick={() => props.onOpenProject(p.id)}
        >
          <span>{p.title}</span>
          <span className="count">{p.chapterCount} 章</span>
        </div>
      ))}
      <div className="item" onClick={props.onCreateProject} style={{ color: 'var(--accent)' }}>
        ＋ 新建作品
      </div>

      {tree && (
        <>
          <h3>章节</h3>
          {tree.chapters.map((c) => (
            <div key={c.id}>
              <div className="chapter">{c.title || `第 ${c.idx + 1} 章`}</div>
              {c.scenes.map((s, i) => (
                <div
                  key={s.id}
                  className={`item scene ${s.id === currentSceneId ? 'active' : ''}`}
                  onClick={() => props.onOpenScene(s.id)}
                >
                  <span>{s.title || `场景 ${i + 1}`}</span>
                  <span className="count">{s.chars ? `${s.chars} 字` : '空'}</span>
                </div>
              ))}
            </div>
          ))}
          <div className="item" onClick={props.onAddChapter} style={{ color: 'var(--accent)' }}>
            ＋ 新章
          </div>
        </>
      )}
    </aside>
  );
}

/* ------------------------------- 气泡卡片 ------------------------------- */

function paragraphs(text: string): string[] {
  return text
    .split(/\n{2,}|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function BubbleCard(props: {
  turn: Turn & { beats: Beat[] };
  prose: Block[];
  brief: string;
  onAccept: () => void;
  onDiscard: () => void;
  onRegenerate: () => void;
  onEditProse: (blockId: string) => void;
}) {
  const { turn, prose, brief } = props;
  const accepted = turn.accepted;
  const text = prose.map((b) => b.text).join('\n\n');
  const time = new Date(turn.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

  return (
    <div className={`turn ${accepted ? 'accepted' : 'pending'}`}>
      <div className="turn-head">
        <span>{accepted ? '已接受' : '待接受'}</span>
        <span>·</span>
        <span>{time}</span>
        <span>·</span>
        <span>{STRENGTH_LABEL[turn.strength]}</span>
        {turn.segments > 1 && <span>· 节拍 {turn.segments}</span>}
        {turn.targetWords > 0 && <span>· 目标 {turn.targetWords.toLocaleString()} 字</span>}
      </div>

      <div className="brief" title={brief}>
        {brief}
      </div>

      {turn.beats.length > 0 && (
        <div className="chips">
          {turn.beats.map((b) => (
            <span key={b.id} className={`chip ${b.landed ?? 'unknown'} ${b.must ? 'must' : ''}`} title={LANDED_LABEL[b.landed ?? 'unknown']}>
              {b.text}
            </span>
          ))}
        </div>
      )}

      <div className="turn-body prose">
        {paragraphs(text).map((p, i) => (
          <p key={i} onDoubleClick={() => props.onEditProse(prose[0]?.id ?? '')}>
            {p}
          </p>
        ))}
      </div>

      <div className="turn-actions">
        {!accepted && (
          <>
            <button className="primary" onClick={props.onAccept}>
              接受 ⏎
            </button>
            <button onClick={props.onRegenerate}>换一版</button>
            <button onClick={props.onDiscard}>丢弃</button>
          </>
        )}
        {accepted && <button className="ghost" onClick={props.onRegenerate}>从这里重跑</button>}
        <span className="usage">
          入 {(turn.promptTokens ?? 0).toLocaleString()} · 出 {(turn.completionTokens ?? 0).toLocaleString()} · ¥
          {(turn.cost ?? 0).toFixed(4)}
        </span>
      </div>
    </div>
  );
}

/* ------------------------------- 生成中 ------------------------------- */

export function StreamingCard(props: {
  text: string;
  chars: number;
  target: number;
  seg: number;
  total: number;
  demo: boolean;
  onStop: () => void;
}) {
  const pct = Math.min(100, Math.round((props.chars / Math.max(1, props.target)) * 100));
  return (
    <div className="streaming">
      <div className="turn-head">
        <span>生成中 · 第 {Math.min(props.seg + 1, props.total)} 段 / 共 {props.total} 段</span>
        <span>·</span>
        <span>
          {props.chars.toLocaleString()} / {props.target.toLocaleString()} 字
        </span>
        {props.demo && <span className="badge demo">演示文本（未接模型）</span>}
        <button className="ghost" style={{ marginLeft: 'auto' }} onClick={props.onStop}>
          就到这里
        </button>
      </div>
      <div className="bar">
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="prose">
        {paragraphs(props.text).map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------- 底部输入 ------------------------------- */

export function Composer(props: {
  mode: 'brief' | 'prose';
  onMode: (m: 'brief' | 'prose') => void;
  strength: Strength;
  onStrength: (s: Strength) => void;
  segments: 1 | 2 | 3;
  onSegments: (s: 1 | 2 | 3) => void;
  targetWords: number;
  onTargetWords: (n: number) => void;
  pendingBeats: number | null;
  busy: boolean;
  onSubmit: (text: string) => void;
  onGenerate: () => void;
  placeholder: string;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  const submit = () => {
    const v = text.trim();
    if (!v || props.busy) return;
    props.onSubmit(v);
    setText('');
    requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <div className="composer">
      <div className="row">
        <textarea
          ref={ref}
          value={text}
          placeholder={props.placeholder}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {props.pendingBeats !== null ? (
          <button className="primary" onClick={props.onGenerate} disabled={props.busy}>
            {props.busy ? '写作中…' : `开始写（${props.pendingBeats} 条要点）`}
          </button>
        ) : (
          <button className="primary" onClick={submit} disabled={props.busy || !text.trim()}>
            写
          </button>
        )}
      </div>
      <div className="meta">
        <div className="seg">
          <button className={props.mode === 'brief' ? 'on' : ''} onClick={() => props.onMode('brief')}>
            概要
          </button>
          <button className={props.mode === 'prose' ? 'on' : ''} onClick={() => props.onMode('prose')}>
            正文
          </button>
        </div>
        <label>
          强度
          <select value={props.strength} onChange={(e) => props.onStrength(e.target.value as Strength)}>
            <option value="strict">严格</option>
            <option value="balanced">平衡</option>
            <option value="free">自由</option>
          </select>
        </label>
        <label>
          节拍
          <select value={props.segments} onChange={(e) => props.onSegments(Number(e.target.value) as 1 | 2 | 3)}>
            <option value={1}>1</option>
            <option value={2}>2</option>
            <option value={3}>3</option>
          </select>
        </label>
        <label>
          目标字数
          <input
            type="number"
            style={{ width: 72 }}
            value={props.targetWords}
            min={500}
            max={30000}
            step={500}
            onChange={(e) => props.onTargetWords(Number(e.target.value) || 5000)}
          />
        </label>
        <span style={{ marginLeft: 'auto' }}>Ctrl+Enter 发送 · 概要不会进成稿</span>
      </div>
    </div>
  );
}

/* ------------------------------- 分页 ------------------------------- */

export function PageFooter(props: {
  page: number;
  total: number;
  size: number;
  onPage: (p: number) => void;
  onSize: (s: 20 | 50 | 100) => void;
  chars: number;
}) {
  const pages = Math.max(1, Math.ceil(props.total / props.size));
  return (
    <div className="footer">
      <button className="ghost" disabled={props.page <= 1} onClick={() => props.onPage(props.page - 1)}>
        ‹
      </button>
      <span>
        {props.page} / {pages} 页 · 共 {props.total} 个气泡 · 本章 {props.chars.toLocaleString()} 字
      </span>
      <button className="ghost" disabled={props.page >= pages} onClick={() => props.onPage(props.page + 1)}>
        ›
      </button>
      <div className="spacer" />
      <span>每页</span>
      <div className="seg">
        {[20, 50, 100].map((n) => (
          <button
            key={n}
            className={props.size === n ? 'on' : ''}
            onClick={() => props.onSize(n as 20 | 50 | 100)}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------- 右栏 ------------------------------- */

export function RightPanel(props: {
  tab: 'beats' | 'pipeline' | 'settings';
  onTab: (t: 'beats' | 'pipeline' | 'settings') => void;
  beatsTurn: (Turn & { beats: Beat[] }) | null;
  onSaveBeats: (beats: { id: string; text: string; must?: boolean }[]) => void;
  pipeline: PipelinePayload | null;
  settings: SettingsPayload | null;
  settingsSpec: { key: string; label: string; group: string; kind: string; options?: readonly string[]; min?: number; max?: number; step?: number; hint?: string }[];
  scope: 'app' | 'project';
  onScope: (s: 'app' | 'project') => void;
  onSaveSetting: (key: string, value: unknown) => void;
  onResetSetting: (key: string) => void;
  hasKey: boolean;
  onSaveKey: (key: string) => void;
}) {
  return (
    <aside className="panel">
      <div className="tabs">
        <button className={props.tab === 'beats' ? 'on' : ''} onClick={() => props.onTab('beats')}>
          要点
        </button>
        <button className={props.tab === 'pipeline' ? 'on' : ''} onClick={() => props.onTab('pipeline')}>
          管线
        </button>
        <button className={props.tab === 'settings' ? 'on' : ''} onClick={() => props.onTab('settings')}>
          设置
        </button>
      </div>
      <div className="panel-body">
        {props.tab === 'beats' && <BeatsPanel {...props} />}
        {props.tab === 'pipeline' && <PipelinePanel pipeline={props.pipeline} />}
        {props.tab === 'settings' && <SettingsPanel {...props} />}
      </div>
    </aside>
  );
}

function BeatsPanel(props: {
  beatsTurn: (Turn & { beats: Beat[] }) | null;
  onSaveBeats: (beats: { id: string; text: string; must?: boolean }[]) => void;
}) {
  const turn = props.beatsTurn;
  const [draft, setDraft] = useState<{ id: string; text: string; must?: boolean }[]>([]);

  useEffect(() => {
    setDraft((turn?.beats ?? []).map((b) => ({ id: b.id, text: b.text, must: b.must })));
  }, [turn?.id, turn?.beats]);

  if (!turn) return <div className="hint" style={{ color: 'var(--ink-3)' }}>还没有轮次。在下面写一句概要，要点会出现在这里。</div>;

  return (
    <>
      <div className="notice">
        改一条要点再重跑，比改三百字正文快十倍。要点是每次生成的不变量——换一版不会重新解析它们。
      </div>
      {draft.map((b, i) => (
        <div className="beat-edit" key={b.id}>
          <span style={{ color: 'var(--ink-3)', fontSize: 11, width: 14 }}>{i + 1}</span>
          <input value={b.text} onChange={(e) => setDraft(draft.map((x) => (x.id === b.id ? { ...x, text: e.target.value } : x)))} />
          <button className="ghost" onClick={() => setDraft(draft.filter((x) => x.id !== b.id))}>
            ×
          </button>
        </div>
      ))}
      <button onClick={() => setDraft([...draft, { id: crypto.randomUUID(), text: '' }])}>＋ 补一条</button>
      <div style={{ marginTop: 10 }}>
        <button
          className="primary"
          onClick={() => props.onSaveBeats(draft.filter((x) => x.text.trim()))}
          disabled={!draft.length}
        >
          保存要点
        </button>
      </div>
    </>
  );
}

function PipelinePanel({ pipeline }: { pipeline: PipelinePayload | null }) {
  if (!pipeline) return <div style={{ color: 'var(--ink-3)' }}>先在下面写一句概要，这里会显示这一轮到底送了什么。</div>;
  const max = Math.max(...pipeline.segments.map((s) => s.tokens), 1);
  return (
    <>
      <div className="kv">
        <span>输入</span>
        <b>{pipeline.inputTokens.toLocaleString()}</b>
      </div>
      <div className="kv">
        <span>输出预留</span>
        <b>{pipeline.outputReserve.toLocaleString()}</b>
      </div>
      <div className="kv">
        <span>窗口</span>
        <b>{pipeline.contextWindow.toLocaleString()}</b>
      </div>
      <div className="kv">
        <span>降级</span>
        <b>{pipeline.degradeLevel} 级</b>
      </div>
      {pipeline.warnings.map((w, i) => (
        <div className="notice err" key={i}>
          {w}
        </div>
      ))}
      <h3 style={{ marginTop: 14 }}>13 段（可关）</h3>
      {pipeline.segments.map((s) => (
        <div className={`tokrow ${s.enabled ? '' : 'empty'} ${s.locked ? 'locked' : ''}`} key={s.key}>
          <span style={{ width: 62 }}>{s.label}</span>
          <span className="bar">
            <i style={{ width: `${(s.tokens / max) * 100}%` }} />
          </span>
          <span className="n">{s.tokens}</span>
        </div>
      ))}
      <h3 style={{ marginTop: 14 }}>这一轮实际发送的内容</h3>
      <pre
        style={{
          whiteSpace: 'pre-wrap',
          fontSize: 11,
          lineHeight: 1.6,
          color: 'var(--ink-2)',
          background: '#fffdf9',
          border: '1px solid var(--line)',
          borderRadius: 8,
          padding: 8,
          maxHeight: 320,
          overflow: 'auto',
        }}
      >
        {pipeline.system}
        {'\n\n--- user ---\n\n'}
        {pipeline.user}
      </pre>
    </>
  );
}

function SettingsPanel(props: {
  settings: SettingsPayload | null;
  settingsSpec: { key: string; label: string; group: string; kind: string; options?: readonly string[]; min?: number; max?: number; step?: number; hint?: string }[];
  scope: 'app' | 'project';
  onScope: (s: 'app' | 'project') => void;
  onSaveSetting: (key: string, value: unknown) => void;
  onResetSetting: (key: string) => void;
  hasKey: boolean;
  onSaveKey: (key: string) => void;
}) {
  const [key, setKey] = useState('');
  const s = props.settings;
  if (!s) return null;

  const visible = props.settingsSpec.filter((x) =>
    ['writing.pov', 'writing.prefix', 'writing.suffix', 'generate.targetWords', 'model.model', 'model.baseUrl', 'model.temperature', 'model.contextWindow'].includes(x.key),
  );

  return (
    <>
      <div className="field">
        <label>
          API Key
          <span className="src">{props.hasKey ? '已配置' : '未配置'}</span>
        </label>
        <input
          type="password"
          placeholder={props.hasKey ? '已保存，输入新的可覆盖' : 'sk-…（不填则用演示文本）'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <div className="hint">存在本机 secrets.json。M0 明文，打包时换成系统加密存储。</div>
        <button style={{ marginTop: 6 }} onClick={() => { props.onSaveKey(key); setKey(''); }} disabled={!key.trim()}>
          保存 Key
        </button>
      </div>

      <div className="seg" style={{ marginBottom: 12, display: 'flex' }}>
        <button className={props.scope === 'app' ? 'on' : ''} onClick={() => props.onScope('app')} style={{ flex: 1 }}>
          全局
        </button>
        <button className={props.scope === 'project' ? 'on' : ''} onClick={() => props.onScope('project')} style={{ flex: 1 }}>
          本书
        </button>
      </div>

      {visible.map((spec) => {
        const value = s.values[spec.key];
        const src = s.source[spec.key];
        const overridden = (s.overrides[spec.key] ?? []).includes(props.scope);
        return (
          <div className="field" key={spec.key}>
            <label>
              {spec.label}
              <span className="src">{overridden ? `${props.scope === 'app' ? '全局' : '本书'}已改` : src === 'default' ? '默认' : '继承'}</span>
            </label>
            {spec.kind === 'text' ? (
              // 非受控 + 失焦才写：受控加逐字 onChange 会每敲一个字发一次请求
              <textarea
                key={`${spec.key}-${String(value ?? '')}-${src}`}
                defaultValue={String(value ?? '')}
                onBlur={(e) => props.onSaveSetting(spec.key, e.target.value)}
              />
            ) : spec.kind === 'enum' || spec.kind === 'string' ? (
              spec.options ? (
                <select value={String(value ?? '')} onChange={(e) => props.onSaveSetting(spec.key, e.target.value)}>
                  {spec.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  key={`${spec.key}-${String(value ?? '')}-${src}`}
                  defaultValue={String(value ?? '')}
                  onBlur={(e) => props.onSaveSetting(spec.key, e.target.value)}
                />
              )
            ) : (
              <input
                type="number"
                value={Number(value ?? 0)}
                min={spec.min}
                max={spec.max}
                step={spec.step}
                onChange={(e) => props.onSaveSetting(spec.key, Number(e.target.value))}
              />
            )}
            {spec.hint && <div className="hint">{spec.hint}</div>}
            {overridden && (
              <button className="ghost" onClick={() => props.onResetSetting(spec.key)}>
                恢复继承
              </button>
            )}
          </div>
        );
      })}
      {s.issues.length > 0 && <div className="notice">{s.issues.slice(0, 4).join('；')}</div>}
    </>
  );
}
