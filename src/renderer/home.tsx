import { useMemo, useRef, useState, type MouseEvent } from 'react';
import type { ProjectCard } from '../shared/types.js';
import { ACCENTS, ACCENT_LABEL, accentOf } from '../shared/accent.js';
import { api, hasUnlock } from './api.js';
import { makeCover, shrinkImage } from './cover.js';
import { ContextMenu, type MenuItem } from './book-menu.js';
import { PromptDialog } from './dialogs.js';

/**
 * 书架 —— 客户端的第一屏，也是打开任何一本书之后随时能回到的地方。
 *
 * 结构借的是 AI风月 首页那套：**左侧固定导航 + 顶部标题条 + 内容区卡片流**。
 * 四件事都是真的能用，不是摆样子：
 *   ① 栏目条（全部 / 最近 / 收藏 / 最长 + 搜索）对作品做真实筛选排序
 *   ② 封面可上传、可程序生成（canvas，离线可用，不花一次出图请求）
 *   ③ 网格 / 列表两种密度，列表给"书多到要找"的时候用
 *   ④ 右键任一作品出菜单：打开 / 编辑封面（二级）/ 改名 / 收藏 / 上锁 / 导出（二级）/ 删除
 */
type Tab = 'all' | 'recent' | 'fav' | 'long';

const TABS: { key: Tab; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'recent', label: '最近' },
  { key: 'fav', label: '收藏' },
  { key: 'long', label: '最长' },
];

const TEMPLATES = [
  {
    title: '长夜',
    tag: '悬疑',
    line: '旧案重开，雨夜，两个都在说谎的人。',
    start: '雨停前，他必须问出那句话。',
  },
  {
    title: '山鬼',
    tag: '志怪',
    line: '山中有人等了她十年，等的不是她。',
    start: '她第三次上山，庙里的灯还亮着。',
  },
  {
    title: '旧港',
    tag: '都市',
    line: '分手三年，他回到那座台风刚过的城。',
    start: '渡轮靠岸时，来接他的人不是她。',
  },
] as const;

const fmtWords = (n: number) =>
  n >= 10000 ? `${(n / 10000).toFixed(1)} 万字` : `${n.toLocaleString('zh-CN')} 字`;

function fmtDate(ts: number): string {
  const d = new Date(ts);
  const pad = (x: number) => String(x).padStart(2, '0');
  const now = new Date();
  if (d.getFullYear() !== now.getFullYear()) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function HomePage(props: {
  projects: ProjectCard[];
  hasKey: boolean;
  dataDir: string;
  onOpen: (id: string) => void;
  onCreate: (title: string, brief?: string) => void;
  onExport: (id: string, fmt: 'md' | 'txt') => void;
  /** 打开导出弹窗：格式、排版、作者都在里面选 */
  onExportDialog: (p: ProjectCard) => void;
  /** 整本打包成 .inkdesk：换机器、给别人、给自己留底都靠它 */
  onExportPackage: (id: string) => void;
  /** 导入别人给的 .inkdesk */
  onImportPackage: (file: File) => void;
  onRefresh: () => Promise<void>;
  onSettings: () => void;
  /** 回收站：删掉的书在这儿躺着，能捞回来 */
  onTrash: () => void;
  notify: (msg: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('all');
  const [q, setQ] = useState('');
  const [density, setDensity] = useState<'grid' | 'list'>(() =>
    localStorage.getItem('inkdesk.shelf.density') === 'list' ? 'list' : 'grid',
  );
  const [newTitle, setNewTitle] = useState('');
  const [pendingCover, setPendingCover] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState<ProjectCard | null>(null);

  /** 右键菜单：位置是光标坐标，目标是那本书 */
  const [ctx, setCtx] = useState<{ p: ProjectCard; x: number; y: number } | null>(null);
  /** 改名弹窗 */
  const [nameFor, setNameFor] = useState<ProjectCard | null>(null);
  const [nameErr, setNameErr] = useState('');
  /** 口令弹窗：open = 临时打开，lock = 设口令上锁，remove = 输口令去锁 */
  const [pwFor, setPwFor] = useState<{ p: ProjectCard; mode: 'open' | 'lock' | 'remove' } | null>(null);
  const [pwErr, setPwErr] = useState('');
  const [busy, setBusy] = useState(false);
  /** 输完口令之后要做的事：一次只存一件事，够用了 */
  const pending = useRef<(() => void) | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const pkgRef = useRef<HTMLInputElement>(null);
  const fileTarget = useRef<string | null>(null);

  const totalWords = props.projects.reduce((n, p) => n + p.chars, 0);
  const favCount = props.projects.filter((p) => p.favorite).length;

  const visible = useMemo(() => {
    const key = q.trim().toLowerCase();
    let arr = props.projects.filter(
      (p) => !key || p.title.toLowerCase().includes(key) || p.synopsis.toLowerCase().includes(key),
    );
    if (tab === 'fav') arr = arr.filter((p) => p.favorite);
    arr = [...arr].sort((a, b) => {
      if (tab === 'long') return b.chars - a.chars;
      if (tab === 'recent') return b.lastEditedAt - a.lastEditedAt;
      // 全部：收藏先钉在上面，其余按最近改过的排
      return Number(b.favorite) - Number(a.favorite) || b.updatedAt - a.updatedAt;
    });
    return tab === 'recent' ? arr.slice(0, 12) : arr;
  }, [props.projects, tab, q]);

  const selectDensity = (d: 'grid' | 'list') => {
    setDensity(d);
    localStorage.setItem('inkdesk.shelf.density', d);
  };

  const create = (title?: string, brief?: string) => {
    const name = (title ?? newTitle).trim();
    if (!name) {
      props.notify('先给这本书起个名字');
      return;
    }
    setNewTitle('');
    props.onCreate(name, brief);
  };

  /* ------------------------------ 封面 ------------------------------ */

  const pickFile = (id: string) => {
    fileTarget.current = id;
    setCtx(null);
    fileRef.current?.click();
  };

  const onFile = async (file: File | undefined) => {
    const id = fileTarget.current;
    fileTarget.current = null;
    if (!file || !id) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      props.notify('只收 png / jpeg / webp');
      return;
    }
    setPendingCover(id);
    try {
      const blob = await shrinkImage(file, 640);
      await api.uploadCover(id, blob);
      await props.onRefresh();
      props.notify('封面已换');
    } catch (e) {
      props.notify(`封面没换成功：${(e as Error).message}`);
    } finally {
      setPendingCover(null);
    }
  };

  const genCover = async (p: ProjectCard) => {
    setCtx(null);
    setPendingCover(p.id);
    try {
      const blob = await makeCover({ title: p.title, variant: Date.now() });
      await api.uploadCover(p.id, blob);
      await props.onRefresh();
      props.notify('生成了新封面，不满意再点一次');
    } catch (e) {
      props.notify(`封面生成失败：${(e as Error).message}`);
    } finally {
      setPendingCover(null);
    }
  };

  const clearCover = async (p: ProjectCard) => {
    setCtx(null);
    setPendingCover(p.id);
    try {
      await api.removeCover(p.id);
      await props.onRefresh();
    } catch (e) {
      props.notify(`移除失败：${(e as Error).message}`);
    } finally {
      setPendingCover(null);
    }
  };

  const toggleFav = async (p: ProjectCard) => {
    try {
      await api.setFavorite(p.id, !p.favorite);
      await props.onRefresh();
    } catch (e) {
      props.notify(`收藏没改成功：${(e as Error).message}`);
    }
  };

  /** 换专色是外观，不改「最近编辑」的顺序——服务端那边也不碰 updatedAt */
  const setAccent = async (p: ProjectCard, accent: string | null) => {
    try {
      await api.setAccent(p.id, accent);
      await props.onRefresh();
    } catch (e) {
      props.notify(`专色没改成功：${(e as Error).message}`);
    }
  };

  const doDelete = async () => {
    const p = confirmDel;
    setConfirmDel(null);
    if (!p) return;
    try {
      await api.deleteProject(p.id);
      await props.onRefresh();
      props.notify(`《${p.title}》已移到回收站（数据还在库里）`);
    } catch (e) {
      props.notify(`删除失败：${(e as Error).message}`);
    }
  };

  /* ----------------------------- 右键菜单 ----------------------------- */

  const onContext = (p: ProjectCard) => (e: MouseEvent) => {
    // 拦掉浏览器/壳子的默认菜单：右键在书架里是「对这本书做事」，不是「查看网页源码」
    e.preventDefault();
    e.stopPropagation();
    setCtx({ p, x: e.clientX, y: e.clientY });
  };

  /**
   * 上锁之后，打开、导出、删除都要先给口令。
   *
   * 三样都拦，是因为它们都能拿到正文（导出是整本，删除是不可逆）。
   * 改名和换封面不拦：它们不暴露正文，而每次都要输口令会把锁变成麻烦。
   */
  const requireOpen = (p: ProjectCard, then: () => void) => {
    if (!p.locked || hasUnlock(p.id)) {
      then();
      return;
    }
    pending.current = then;
    setPwErr('');
    setPwFor({ p, mode: 'open' });
  };

  const itemsFor = (p: ProjectCard): MenuItem[] => [
    { key: 'open', label: '打开', hint: p.locked ? '需口令' : undefined },
    {
      key: 'cover',
      label: '编辑封面',
      children: [
        { key: 'cover:upload', label: '上传图片…' },
        { key: 'cover:gen', label: '生成一张' },
        ...(p.cover ? [{ key: 'cover:clear', label: '移除封面' }] : []),
      ],
    },
    { key: 'rename', label: '修改名字…' },
    {
      key: 'accent',
      label: '专色',
      hint: ACCENT_LABEL[accentOf(p.title, p.accent)],
      children: [
        { key: 'accent:auto', label: '自动（按书名）', checked: !p.accent },
        ...ACCENTS.map((a) => ({ key: `accent:${a}`, label: ACCENT_LABEL[a], checked: p.accent === a })),
      ],
    },
    { key: 'fav', label: p.favorite ? '取消收藏' : '收藏', checked: p.favorite },
    { key: 'lock', label: p.locked ? '解除锁定…' : '上锁…', hint: p.locked ? '已锁' : undefined },
    { key: 'sep-1', label: '', separator: true },
    {
      key: 'export',
      label: '导出',
      children: [
        { key: 'export:txt', label: '纯文本', hint: '.txt' },
        { key: 'export:md', label: 'Markdown', hint: '.md' },
        { key: 'export:epub', label: '电子书（可选排版）', hint: '.epub' },
        { key: 'export:pkg', label: '作品包（连设定与存档）', hint: '.inkdesk' },
      ],
    },
    { key: 'sep-2', label: '', separator: true },
    { key: 'delete', label: '删除…', danger: true },
  ];

  const onPick = (key: string) => {
    const p = ctx?.p;
    setCtx(null);
    if (!p) return;
    if (key.startsWith('accent:')) {
      const want = key.slice('accent:'.length);
      void setAccent(p, want === 'auto' ? null : want);
      return;
    }
    switch (key) {
      case 'open':
        return requireOpen(p, () => props.onOpen(p.id));
      case 'rename':
        setNameErr('');
        setNameFor(p);
        return;
      case 'fav':
        void toggleFav(p);
        return;
      case 'lock':
        setPwErr('');
        setPwFor({ p, mode: p.locked ? 'remove' : 'lock' });
        return;
      case 'export:txt':
        return requireOpen(p, () => props.onExport(p.id, 'txt'));
      case 'export:md':
        return requireOpen(p, () => props.onExport(p.id, 'md'));
      case 'export:epub':
        return requireOpen(p, () => props.onExportDialog(p));
      case 'export:pkg':
        return requireOpen(p, () => props.onExportPackage(p.id));
      case 'delete':
        return requireOpen(p, () => setConfirmDel(p));
      case 'cover:upload':
        return pickFile(p.id);
      case 'cover:gen':
        void genCover(p);
        return;
      case 'cover:clear':
        void clearCover(p);
        return;
      default:
        return;
    }
  };

  const submitPassword = async (value: string) => {
    const job = pwFor;
    if (!job) return;
    setBusy(true);
    setPwErr('');
    try {
      if (job.mode === 'open') {
        await api.openLock(job.p.id, value);
        const then = pending.current;
        pending.current = null;
        setPwFor(null);
        await props.onRefresh();
        then?.();
        return;
      }
      if (job.mode === 'lock') {
        await api.lockProject(job.p.id, value);
        props.notify(`《${job.p.title}》已上锁`);
      } else {
        await api.removeLock(job.p.id, value);
        props.notify(`《${job.p.title}》已解除锁定`);
      }
      setPwFor(null);
      await props.onRefresh();
    } catch (e) {
      // 错口令留在弹窗里重试，别让人从头找一遍书
      setPwErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitName = async (value: string) => {
    const p = nameFor;
    if (!p) return;
    setBusy(true);
    setNameErr('');
    try {
      await api.renameProject(p.id, { title: value.trim() });
      setNameFor(null);
      await props.onRefresh();
      props.notify('书名已改');
    } catch (e) {
      setNameErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /* ------------------------------ 分格 ------------------------------ */

  /**
   * 分格规则：每四本一组，第一本占六列并斜切，其余各三列。
   * 12 列一行，6+3+3 正好一行；剩下的由「新的一格」和「回收站」补，
   * 还凑不满就垫一格说明条——宁可留一格字，也不留一片黑。
   */
  const spanOf = (i: number) => (i % 4 === 0 ? 6 : 3);

  const acts = (p: ProjectCard) => (
    <div className="book-acts" onClick={(e) => e.stopPropagation()}>
      <button
        className={`act ${p.favorite ? 'on' : ''}`}
        title={p.favorite ? '取消收藏' : '收藏'}
        onClick={() => void toggleFav(p)}
      >
        {p.favorite ? '★' : '☆'}
      </button>
      {/* 一个看得见的入口：右键这件事不是每个用户都会去试 */}
      <button
        className="act"
        title="更多操作（也可以直接在格子上右键）"
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setCtx({ p, x: r.left - 150, y: r.bottom + 4 });
        }}
      >
        ⋯
      </button>
    </div>
  );

  const bookPanel = (p: ProjectCard, i: number) => {
    const wide = spanOf(i) === 6;
    const tag = p.genre || (p.favorite ? '收藏' : '');
    const open = () => requireOpen(p, () => props.onOpen(p.id));
    return (
      <article
        key={p.id}
        className={`cell w${wide ? 6 : 3} ${wide ? 'slant' : ''} ${p.locked ? 'is-locked' : ''}`}
        data-accent={accentOf(p.title, p.accent)}
        onContextMenu={onContext(p)}
      >
        <div className="cell-no">No.{String(i + 1).padStart(2, '0')}</div>
        {tag && <div className="cell-tag">{tag}</div>}
        <div className="cell-cover clickable" onClick={open}>
          {p.cover ? (
            <img className="cell-cover-img" src={api.coverUrl(p.id, p.cover)} alt="" loading="lazy" />
          ) : (
            <>
              {/* 首字当水印：色块不能只是一片纯色，得有个"封面的主图"。
                  书名不再上封面——格子下面已经印了一遍，重复两次像没排版 */}
              <span className="cover-mark" aria-hidden="true">
                {p.title.slice(0, 1)}
              </span>
              <span className="cover-kicker">{p.genre || '长篇'}</span>
            </>
          )}
          {p.locked && (
            <div className="book-lock" title="已上锁：打开、导出、删除都要口令">
              锁
            </div>
          )}
          {pendingCover === p.id && <div className="book-cover-busy">换封面…</div>}
        </div>
        <div className="cell-foot">
          <div className="cell-meta clickable" onClick={open}>
            <div className="cell-name">
              {p.favorite && <span className="pin">★</span>}
              {p.title}
            </div>
            {/* 只有打头那格够宽，才放得下简介 */}
            {wide && <div className="cell-syn">{p.synopsis || '还没有简介'}</div>}
            <div className="cell-info">
              {p.chapters} 章 · {fmtWords(p.chars)} · {fmtDate(p.lastEditedAt)}
            </div>
          </div>
          {acts(p)}
        </div>
      </article>
    );
  };

  const newPanel = (
    <div className="cell w3 new">
      <div className="cell-new-plus">＋</div>
      <div className="cell-new-label">新的一格</div>
      <div className="book-input-row">
        <input
          className="book-input"
          value={newTitle}
          placeholder="书名，如《长夜》"
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') create();
          }}
        />
        <button className="primary" onClick={() => create()}>
          建
        </button>
      </div>
    </div>
  );

  const spans = props.projects.length === 0 ? TEMPLATES.map(() => 3) : visible.map((_p, i) => spanOf(i));
  const extras = (tab === 'all' && !q ? 3 : 0) + 3;
  const used = spans.reduce((a, b) => a + b, 0) + extras;
  const filler = used % 12 ? 12 - (used % 12) : 0;

  return (
    <div className="shelf" onClick={() => ctx && setCtx(null)}>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* 左侧导航：跟工作台里的 rail 是同一套视觉语言 */}
      <aside className="shelf-rail">
        <div className="shelf-logo">
          <span className="shelf-logo-mark">墨台</span>
          <span className="shelf-logo-sub">InkDesk</span>
        </div>

        <div className="shelf-rail-group">
          作品库
          {props.projects.length > 0 && <span className="shelf-rail-count">{props.projects.length}</span>}
        </div>
        <div className="shelf-rail-list">
          {props.projects.length === 0 && <div className="shelf-rail-empty">还没有作品</div>}
          {props.projects.map((p) => (
            <button
              key={p.id}
              className="shelf-rail-item"
              onClick={() => requireOpen(p, () => props.onOpen(p.id))}
              onContextMenu={onContext(p)}
              title={p.locked ? `${p.title}（已上锁）` : p.title}
            >
              {p.favorite && <span className="pin">★</span>}
              <span className="nm">{p.title}</span>
              {p.locked ? <span className="rail-lock">锁</span> : <span className="ct">{p.chapters}</span>}
            </button>
          ))}
        </div>

        {/* 图标位用黑色方块（CSS 画），不用彩色 emoji：整页只有黑白 + 一本书一种专色 */}
        <button className="shelf-new" onClick={() => create()}>
          <span className="plus">＋</span> 新建作品
        </button>

        <button className="shelf-set" onClick={props.onSettings} title="模型接口、Key、生成与界面参数">
          <span className="nm">设置</span>
          <span className="ct">{props.hasKey ? '已配模型' : '未配模型'}</span>
        </button>

        <button className="shelf-set" onClick={props.onTrash} title="回收站：删掉的书还能捞回来">
          <span className="nm">回收站</span>
          <span className="ct">删掉的书</span>
        </button>

        <button
          className="shelf-set"
          onClick={() => pkgRef.current?.click()}
          title="导入 .inkdesk 作品包：正文、设定、记忆、MOD、存档一起进来"
        >
          <span className="nm">导入作品包</span>
          <span className="ct">.inkdesk</span>
        </button>
        <input
          ref={pkgRef}
          type="file"
          accept=".inkdesk,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) props.onImportPackage(f);
            e.target.value = '';
          }}
        />

        <div className="shelf-rail-spacer" />

        <div className="shelf-rail-foot">
          <button className="shelf-status" onClick={props.onSettings}>
            <span className={`dot ${props.hasKey ? 'ok' : 'off'}`} />
            {props.hasKey ? '模型已配置' : '未配模型 · 点这里设置'}
          </button>
          <div className="muted">数据在本地</div>
        </div>
      </aside>

      {/* 右侧内容区 */}
      <div className="shelf-main">
        <header className="shelf-head">
          <div>
            <div className="shelf-title">书架</div>
            <div className="shelf-sub">
              {props.projects.length} 部作品 · 共 {fmtWords(totalWords)} · 本地优先，稿子不出这台机器
            </div>
          </div>
          <div className="shelf-head-right">
            <div className="seg small">
              <button className={density === 'grid' ? 'on' : ''} onClick={() => selectDensity('grid')} title="网格">
                ▦
              </button>
              <button className={density === 'list' ? 'on' : ''} onClick={() => selectDensity('list')} title="列表">
                ☰
              </button>
            </div>
          </div>
        </header>

        {/* 栏目条：真筛选，不是装饰 */}
        <div className="shelf-tabs">
          <div className="tabs">
            {TABS.map((t) => {
              const n =
                t.key === 'all'
                  ? props.projects.length
                  : t.key === 'fav'
                    ? favCount
                    : t.key === 'recent'
                      ? Math.min(props.projects.length, 12)
                      : props.projects.length;
              return (
                <button key={t.key} className={`tab ${tab === t.key ? 'on' : ''}`} onClick={() => setTab(t.key)}>
                  {t.label}
                  {n > 0 && <span className="n">{n}</span>}
                </button>
              );
            })}
          </div>
          <div className="shelf-search">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索书名或简介"
              aria-label="搜索作品"
            />
            {q && (
              <button className="clear" onClick={() => setQ('')} title="清空">
                ✕
              </button>
            )}
          </div>
        </div>

        <div className="shelf-body">
          {density === 'grid' ? (
            <div className="cells">
              {tab === 'all' && !q && newPanel}

              {props.projects.length === 0
                ? TEMPLATES.map((t, i) => (
                    <article key={t.title} className="cell w3" data-accent={accentOf(t.title, null)}>
                      <div className="cell-no">No.{String(i + 1).padStart(2, '0')}</div>
                      <div className="cell-tag">{t.tag}</div>
                      <div className="cell-cover clickable" onClick={() => create(t.title, t.start)}>
                        <span className="cover-mark" aria-hidden="true">
                          {t.title.slice(0, 1)}
                        </span>
                        <span className="cover-kicker">{t.tag}</span>
                      </div>
                      <div className="cell-foot">
                        <div className="cell-meta">
                          <div className="cell-name">{t.title}</div>
                          <div className="cell-info">{t.line}</div>
                        </div>
                      </div>
                    </article>
                  ))
                : visible.map(bookPanel)}

              <div className="cell w3 trash" onClick={props.onTrash} title="回收站：删掉的书还能捞回来">
                <div className="cell-no">回收站</div>
                <div className="cell-trash">
                  <b>删掉的书</b>
                  <span>在这儿躺着，能捞回来</span>
                </div>
              </div>

              {/* 补位格：一排书脊色带既是装饰，也是"本页有哪几本"的索引 */}
              {filler > 0 && (
                <div className={`cell w${filler} filler`}>
                  <div className="cell-filler">
                    <div className="filler-band">
                      {visible.map((p) => (
                        <i key={p.id} data-accent={accentOf(p.title, p.accent)} title={p.title} />
                      ))}
                    </div>
                    <b>未完待续</b>
                    <span>
                      本页 {visible.length} 部 · 共 {fmtWords(totalWords)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="shelf-list">
              {tab === 'all' && !q && (
                <div className="row row-new">
                  <input
                    className="book-input"
                    value={newTitle}
                    placeholder="新建作品：输入书名，回车"
                    onChange={(e) => setNewTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') create();
                    }}
                  />
                  <button className="primary" onClick={() => create()}>
                    建
                  </button>
                </div>
              )}
              {visible.map((p) => (
                <div
                  key={p.id}
                  className={`row ${p.locked ? 'is-locked' : ''}`}
                  data-accent={accentOf(p.title, p.accent)}
                  onContextMenu={onContext(p)}
                >
                  {/* 缩略图跟书架格同一套：实色专色 + 首字，不再用随机渐变 */}
                  <div className="row-thumb" onClick={() => requireOpen(p, () => props.onOpen(p.id))}>
                    {p.cover ? (
                      <img src={api.coverUrl(p.id, p.cover)} alt="" loading="lazy" />
                    ) : (
                      <span>{Array.from(p.title)[0]}</span>
                    )}
                    {p.locked && <i className="row-lock">锁</i>}
                  </div>
                  <div className="row-main" onClick={() => requireOpen(p, () => props.onOpen(p.id))}>
                    <div className="row-title">
                      {p.favorite && <span className="pin">★</span>}
                      {p.title}
                    </div>
                    <div className="row-line">{p.synopsis || '还没有简介'}</div>
                  </div>
                  <div className="row-meta">
                    {p.locked && <span className="locklet">已锁</span>}
                    {p.chapters} 章 · {fmtWords(p.chars)}
                    <span className="dim"> · 改于 {fmtDate(p.lastEditedAt)}</span>
                  </div>
                  {acts(p)}
                </div>
              ))}
            </div>
          )}

          {props.projects.length > 0 && visible.length === 0 && (
            <div className="shelf-none">
              {tab === 'fav' ? '还没有收藏的书。点卡片右上角的 ☆ 收起来。' : `没有匹配「${q}」的作品。`}
            </div>
          )}

          {props.projects.length === 0 && (
            <div className="shelf-tip">
              点示例卡会直接建书，并把起手那句概要填进输入框 —— 你只需要按「写」。
            </div>
          )}

          <div className="shelf-foot">
            <span>数据在 {props.dataDir}</span>
          </div>
        </div>
      </div>

      {ctx && (
        <ContextMenu x={ctx.x} y={ctx.y} items={itemsFor(ctx.p)} onPick={onPick} onClose={() => setCtx(null)} />
      )}

      {nameFor && (
        <PromptDialog
          spec={{
            title: `重命名《${nameFor.title}》`,
            label: '书名',
            value: nameFor.title,
            placeholder: '书名',
            required: true,
            confirmText: '改名',
            busy,
            error: nameErr,
          }}
          onConfirm={(v) => void submitName(v)}
          onCancel={() => setNameFor(null)}
        />
      )}

      {pwFor && (
        <PromptDialog
          key={`${pwFor.p.id}-${pwFor.mode}`}
          spec={{
            title:
              pwFor.mode === 'lock'
                ? `给《${pwFor.p.title}》上锁`
                : pwFor.mode === 'remove'
                  ? `解除《${pwFor.p.title}》的锁`
                  : `《${pwFor.p.title}》上着锁`,
            label: pwFor.mode === 'lock' ? '设一个口令（至少 4 位）' : '输入口令',
            secret: true,
            placeholder: '口令',
            required: true,
            minLength: pwFor.mode === 'lock' ? 4 : 1,
            confirmText: pwFor.mode === 'lock' ? '上锁' : pwFor.mode === 'remove' ? '解除锁定' : '打开',
            busy,
            error: pwErr,
            hint:
              pwFor.mode === 'lock'
                ? '这把锁挡的是「别人坐下来随手点开」：打开、导出、删除都要口令。正文没有加密，库文件被整个拷走仍然读得出来。'
                : pwFor.mode === 'remove'
                  ? '解除后这本书不再需要口令，直接打开。'
                  : '两小时内不用再输；关掉窗口就要重来。',
          }}
          onConfirm={(v) => void submitPassword(v)}
          onCancel={() => {
            pending.current = null;
            setPwFor(null);
          }}
        />
      )}

      {confirmDel && (
        <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && setConfirmDel(null)}>
          <div className="dialog">
            <div className="dialog-title">删除《{confirmDel.title}》？</div>
            <div className="dialog-hint">
              只是移出书架，正文、要点、版本都还在库里，可以恢复。
              {confirmDel.chars > 0 && ` 这本书有 ${fmtWords(confirmDel.chars)} 成稿。`}
            </div>
            <div className="dialog-actions">
              <button className="ghost" onClick={() => setConfirmDel(null)}>
                取消
              </button>
              <button className="danger" onClick={() => void doDelete()}>
                删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
