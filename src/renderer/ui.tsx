import { useEffect, useMemo, useRef, useState } from 'react';
import type { Beat, Block, Project, ProjectCard, Scene, Strength, Turn } from '../shared/types.js';
import type { PipelinePayload, ReferenceMeta, ScenePayload, TreeChapter } from './api.js';
import type { LoreEntry } from '../shared/lore.js';
import { LorePanel } from './lore.js';
import type { MemoryPayload } from './api.js';
import { MemoryPanel } from './memory.js';
import { ModsPanel, type ModsPanelProps } from './mods.js';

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
  onExport: () => void;
  onSettings: () => void;
  onShelf: () => void;
  hasKey: boolean;
  /** 1 级问题数：0 时按钮上不挂红点 */
  issueCount: number;
  onHealth: () => void;
  onPlan: () => void;
  /** 编排：正在跑或排队的任务数，0 时不挂角标 */
  agentRunning: number;
  onAgent: () => void;
  onCast: () => void;
  onArchive: () => void;
  onReview: () => void;
}) {
  const {
    project,
    view,
    onView,
    budget,
    onExport,
    onSettings,
    onShelf,
    hasKey,
    issueCount,
    onHealth,
    onPlan,
    agentRunning,
    onAgent,
    onCast,
    onArchive,
    onReview,
  } = props;
  return (
    <div className="topbar">
      <button className="brand" onClick={onShelf} title="回书架">
        墨台
      </button>
      <span className="crumb">书架 /</span>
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
      <button className="plan-entry" onClick={onPlan} title="写一章：拆成几场逐场写">
        写一章
      </button>
      <button onClick={onAgent} title="编排：把这一章交给它写，写完你只做终审">
        编排
        {agentRunning > 0 && <span className="issue-dot agent-dot">{agentRunning}</span>}
      </button>
      <button onClick={onCast} title="多角色同台：同一场让几个写法各写一版，并排挑">
        同台
      </button>
      <button onClick={onHealth} title="体检：查设定、状态、线索、摘要里会在几十章后才炸的问题">
        体检
        {issueCount > 0 && <span className="issue-dot">{issueCount}</span>}
      </button>
      <button onClick={onReview} title="审稿：把这一章过一遍，指出会在几十章后变成问题的地方">
        审稿
      </button>
      <button onClick={onArchive} title="存档：把现在的正文存一份，改坏了能回">
        存档
      </button>
      <button onClick={onExport} title="导出：电子书 / 纯文本 / Markdown，可选排版">
        导出
      </button>
      <button onClick={onSettings} title={hasKey ? '已配置 Key' : '还没有配置 Key'}>
        设置
      </button>
    </div>
  );
}

/* ------------------------------- 左栏 ------------------------------- */

export function LeftRail(props: {
  tree: { project: Project; chapters: TreeChapter[] } | null;
  currentSceneId: string | null;
  onShelf: () => void;
  onAddChapter: () => void;
  onOpenScene: (id: string) => void;
  /** 导入资料：跟着作品走，给模型当大纲/前文读 */
  references: ReferenceMeta[];
  onImportReference: () => void;
  onOpenReference: (id: string) => void;
  onDeleteReference: (id: string) => void;
  onInjectReference: (id: string) => void;
}) {
  const { tree, currentSceneId } = props;
  const refKindLabel: Record<ReferenceMeta['kind'], string> = {
    outline: '大纲',
    previous: '前文',
    reference: '资料',
  };
  return (
    <aside className="rail">
      <button className="rail-shelf" onClick={props.onShelf}>
        ← 书架
      </button>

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

      <h3>资料</h3>
      {props.references.map((r) => (
        <div key={r.id} className="item ref-item" onClick={() => props.onOpenReference(r.id)} title={r.name}>
          <span className="ref-name">
            <span className="ref-kind">{refKindLabel[r.kind]}</span>
            {r.name}
          </span>
          <button
            className="ref-inject"
            title="注入正文，作为上文接着写"
            onClick={(e) => {
              e.stopPropagation();
              props.onInjectReference(r.id);
            }}
          >
            ↳ 正文
          </button>
          <button
            className="ref-del"
            title="删除这份资料"
            onClick={(e) => {
              e.stopPropagation();
              props.onDeleteReference(r.id);
            }}
          >
            ✕
          </button>
        </div>
      ))}
      <div className="item" onClick={props.onImportReference} style={{ color: 'var(--accent)' }}>
        ＋ 导入 docx / txt
      </div>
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
  /** 这一场的出场角色：对话框的头像与名字牌。没角色就不画头像 */
  speaker?: string | null;
  onAccept: () => void;
  onDiscard: () => void;
  onRegenerate: () => void;
  onEditProse: (blockId: string) => void;
}) {
  const { turn, prose, brief } = props;
  const accepted = turn.accepted;
  const time = new Date(turn.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const speaker = props.speaker?.trim() || null;

  return (
    <div className={`turn ${accepted ? 'accepted' : 'pending'}`}>
      {/* 旁白框：概要与要点。它们是"这一场要发生什么"，不是正文 */}
      {(brief || turn.beats.length > 0) && (
        <div className="narration">
          <span className="tag">概要</span>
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
        </div>
      )}

      {/* 已接受 = 对话框；待接受 = 思考泡泡。同一段内容，状态不同、框不同 */}
      <div className={accepted ? 'dialogue' : 'thought'}>
        {speaker && (
          <div className="who">
            <div className="face">{Array.from(speaker)[0]}</div>
            <div className="name">{speaker}</div>
          </div>
        )}
        <div className="turn-head">
          <span>{accepted ? '已接受' : '待接受'}</span>
          <span>·</span>
          <span>{time}</span>
          <span>·</span>
          <span>{STRENGTH_LABEL[turn.strength]}</span>
          {turn.segments > 1 && <span>· 节拍 {turn.segments}</span>}
          {turn.targetWords > 0 && <span>· 目标 {turn.targetWords.toLocaleString()} 字</span>}
        </div>

        <div className="turn-body prose">
          {/*
            一块一个容器，并带上 data-block-id：划词改写要知道选区落在哪一块，
            双击改段落也要改对那一块（早先无论双击哪一段都改的是第一块）。
          */}
          {prose.map((blk) => (
            <div key={blk.id} className="prose-block" data-block-id={blk.id}>
              {paragraphs(blk.text).map((p, i) => (
                <p key={i} onDoubleClick={() => props.onEditProse(blk.id)}>
                  {p}
                </p>
              ))}
            </div>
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
    </div>
  );
}

/**
 * 从资料注入的上文：整份是一篇连贯正文，不是被切成的一堆碎片卡。
 *
 * 正文放在**一个文本节点**里（white-space: pre-wrap 保留换行），
 * 这样划词得到的 DOM 偏移能直接当 block.text 的下标用——框选局部改/删全靠它。
 * 卡片头只出现一次，标出"框选可改可删"这一个提示，不再每段刷屏。
 */
export function InjectedProse(props: {
  block: Block;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="turn accepted injected-prose">
      <div className="turn-head">
        <span>资料上文</span>
        <span>·</span>
        <span>框选一句就能改或删，模型接着它往下写</span>
      </div>
      <div className="turn-body prose">
        <div className="prose-block injected-text" data-block-id={props.block.id}>
          {props.block.text}
        </div>
      </div>
      <div className="turn-actions">
        <button className="ghost" onClick={() => props.onDelete(props.block.id)}>
          整段移出正文
        </button>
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
    <div className="streaming thought">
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
  /** 首页示例卡带进来的预填概要；消费掉之后要 onSeedUsed 清空，否则会一直重填 */
  seed?: string;
  onSeedUsed?: () => void;
  /** 当前使用的模型：输入框旁就能换，不用钻进设置面板 */
  model?: string;
  models?: string[];
  onModel?: (m: string) => void;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!props.seed) return;
    setText(props.seed);
    props.onSeedUsed?.();
    requestAnimationFrame(() => ref.current?.focus());
  }, [props.seed, props]);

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
        {props.onModel && props.models && props.models.length > 0 && (
          <label className="model-pick" title="当前使用的模型，随时切换">
            当前使用
            <select value={props.model} onChange={(e) => props.onModel?.(e.target.value)}>
              {(props.model && !props.models.includes(props.model)
                ? [props.model, ...props.models]
                : props.models
              ).map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        )}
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
  tab: 'beats' | 'pipeline' | 'lore' | 'memory' | 'mods';
  onTab: (t: 'beats' | 'pipeline' | 'lore' | 'memory' | 'mods') => void;
  beatsTurn: (Turn & { beats: Beat[] }) | null;
  onSaveBeats: (beats: { id: string; text: string; must?: boolean }[]) => void;
  pipeline: PipelinePayload | null;
  lore: LoreEntry[];
  loreMatchText: string;
  loreBusy: boolean;
  memory: MemoryPayload | null;
  sceneId: string | null;
  onAddState: (v: { name: string; state: string; alive: boolean }) => void;
  onDelState: (id: string) => void;
  onAddThread: (v: { title: string; detail: string; dueAt: number | null }) => void;
  onThreadStatus: (t: { id: string; status: string }, status: 'open' | 'resolved' | 'dropped') => void;
  onRecomputeSummary: () => void;
  onOpenScene: (sceneId: string) => void;
  onNewLore: () => void;
  onEditLore: (e: LoreEntry) => void;
  onToggleLore: (e: LoreEntry) => void;
  /** 导入角色卡：解析在外面做，这里只把文件交出去 */
  onImportCard: (file: File) => void;
  cardErr: string;
  /** MOD 栈：整块传进来，面板自己只管画 */
  mods: ModsPanelProps;
  /** 设置已经是一个独立面板了，这里只留一个入口，不再放第二套半截表单 */
  onSettings: () => void;
}) {
  const hitCount = props.lore.length;
  const modCount = props.mods.payload?.mods.filter((m) => m.active).length ?? 0;
  return (
    <aside className="panel">
      <div className="tabs">
        <button className={props.tab === 'beats' ? 'on' : ''} onClick={() => props.onTab('beats')}>
          要点
        </button>
        <button className={props.tab === 'lore' ? 'on' : ''} onClick={() => props.onTab('lore')}>
          设定
          {hitCount > 0 && <span className="tab-badge">{hitCount}</span>}
        </button>
        <button className={props.tab === 'memory' ? 'on' : ''} onClick={() => props.onTab('memory')} title="角色状态 · 线索 · 摘要">
          记忆
        </button>
        <button className={props.tab === 'mods' ? 'on' : ''} onClick={() => props.onTab('mods')} title="写作模块：可开关、可调参、带作用域">
          MOD
          {modCount > 0 && <span className="tab-badge">{modCount}</span>}
        </button>
        <button className={props.tab === 'pipeline' ? 'on' : ''} onClick={() => props.onTab('pipeline')}>
          管线
        </button>
        <button className="tab-gear" onClick={props.onSettings} title="设置（模型、Key、生成参数）">
          设
        </button>
      </div>
      <div className="panel-body">
        {props.tab === 'beats' && <BeatsPanel {...props} />}
        {props.tab === 'lore' && (
          <LorePanel
            entries={props.lore}
            matchText={props.loreMatchText}
            busy={props.loreBusy}
            onNew={props.onNewLore}
            onEdit={props.onEditLore}
            onToggle={props.onToggleLore}
            onImportCard={props.onImportCard}
            importErr={props.cardErr}
          />
        )}
        {props.tab === 'memory' &&
          (props.memory ? (
            <MemoryPanel
              chapterIdx={props.memory.chapterIdx}
              states={props.memory.states}
              threads={props.memory.threads}
              summaries={props.memory.summaries}
              current={props.memory.current}
              busy={props.loreBusy}
              sceneId={props.sceneId}
              onAddState={props.onAddState}
              onDelState={props.onDelState}
              onAddThread={props.onAddThread}
              onThreadStatus={(t, status) =>
                props.onThreadStatus(t as { id: string; status: string }, status)
              }
              onRecompute={props.onRecomputeSummary}
              onOpenScene={props.onOpenScene}
            />
          ) : (
            <div className="hint" style={{ color: 'var(--ink-3)' }}>
              还没有记忆。打开一本书之后这里会有角色状态、线索与摘要。
            </div>
          ))}
        {props.tab === 'pipeline' && <PipelinePanel pipeline={props.pipeline} />}
        {props.tab === 'mods' && <ModsPanel {...props.mods} />}
      </div>
    </aside>
  );
}

/**
 * 划词入库。
 *
 * 写作时最常冒出来的一句话是"这人刚才写的设定挺好，存一下"——
 * 要人去右边开面板、打一遍标题、再把句子贴一遍，就不会有人用。
 * 所以选完直接在选区旁边给一个按钮。
 *
 * 用 mouseup 而不是 selectionchange：后者在拖选过程中一直触发，
 * 浮标会跟着手指抖；而且点击浮标本身会先清掉选区。
 */
export function SelectionGrab(props: {
  onGrab: (
    pos: {
      x: number;
      y: number;
      text: string;
      blockId: string | null;
      /** 选区在块文本里的起止下标（UTF-16），仅当选区完整落在一个块内时给出 */
      start: number | null;
      end: number | null;
      /** 落在资料注入块上：可以本地直接改/删，不必走模型改写 */
      injected: boolean;
    } | null,
  ) => void;
  enabled: boolean;
}) {
  useEffect(() => {
    if (!props.enabled) return;
    const onUp = (e: MouseEvent) => {
      // 点工具条本身不算新选区
      if (e.target instanceof Element && e.target.closest('.sel-toolbar')) return;
      // 等浏览器把选区定下来
      setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? '';
        if (!sel || sel.rangeCount === 0 || text.length < 2 || text.length > 400) {
          props.onGrab(null);
          return;
        }
        // 只认正文区里的选区：菜单、设置里的选中不该弹这个
        const node = sel.anchorNode;
        const host = node && (node.nodeType === 1 ? (node as HTMLElement) : node.parentElement);
        if (!host?.closest('.canvas')) {
          props.onGrab(null);
          return;
        }
        const range = sel.getRangeAt(0);
        const r = range.getBoundingClientRect();
        const blockEl = host.closest('[data-block-id]');
        const blockId = blockEl?.getAttribute('data-block-id') ?? null;

        // 选区必须完整落在同一个块里，才算得出块内下标。
        // 注入块是一个文本节点，DOM 偏移 == block.text 的 UTF-16 下标，可直接喂给 splice。
        let start: number | null = null;
        let end: number | null = null;
        if (blockEl && blockEl.contains(range.startContainer) && blockEl.contains(range.endContainer)) {
          const pre = document.createRange();
          pre.selectNodeContents(blockEl);
          pre.setEnd(range.startContainer, range.startOffset);
          start = pre.toString().length;
          end = start + range.toString().length;
        }
        props.onGrab({
          x: r.left + r.width / 2,
          y: r.top - 10,
          text,
          blockId,
          start,
          end,
          injected: Boolean(blockEl?.classList.contains('injected-text')),
        });
      }, 10);
    };
    document.addEventListener('mouseup', onUp);
    return () => document.removeEventListener('mouseup', onUp);
  }, [props]);
  return null;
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

