import { useEffect, useState } from 'react';
import { DEFAULT_TEMPLATE, EPUB_TEMPLATES } from '../core/export/templates.js';

/**
 * 导出弹窗。
 *
 * 顶栏原来只有两个按钮：「导出 txt」「md」。问题是这两个都不是成品——
 * 交稿要的是 epub，投稿要的是段首两格的 txt，而「排版」这件事
 * 以前根本没地方选。现在收成一个弹窗：格式、排版、作者，三件事一次定好。
 *
 * 选过的东西记在 localStorage 里：一个人写书，导出格式基本不会变，
 * 每次都重新选一遍是纯粹的烦。
 */

export type ExportFormat = 'epub' | 'txt' | 'md';

export interface ExportRequest {
  format: ExportFormat;
  /** txt / md：段首两个全角空格 */
  indent: boolean;
  /** epub：排版模板 id */
  template: string;
  /** epub：作者名 */
  author: string;
  /** epub：把场景小标题也导出去 */
  sceneHeadings: boolean;
}

const FORMATS: { key: ExportFormat; label: string; ext: string; hint: string }[] = [
  { key: 'epub', label: '电子书', ext: '.epub', hint: '能发阅读器、给编辑、走书店后台' },
  { key: 'txt', label: '纯文本', ext: '.txt', hint: '投稿平台只收这个' },
  { key: 'md', label: 'Markdown', ext: '.md', hint: '带 frontmatter，能进 Obsidian' },
];

const LS_KEY = 'inkdesk.export.prefs';

interface Prefs {
  format: ExportFormat;
  indent: boolean;
  template: string;
  author: string;
  sceneHeadings: boolean;
}

function loadPrefs(): Prefs {
  const base: Prefs = {
    format: 'epub',
    indent: false,
    template: DEFAULT_TEMPLATE,
    author: '',
    sceneHeadings: false,
  };
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw) as Partial<Prefs>;
    return {
      format: FORMATS.some((f) => f.key === p.format) ? (p.format as ExportFormat) : base.format,
      indent: p.indent === true,
      template: EPUB_TEMPLATES.some((t) => t.id === p.template) ? (p.template as string) : base.template,
      author: typeof p.author === 'string' ? p.author : '',
      sceneHeadings: p.sceneHeadings === true,
    };
  } catch {
    // 存档坏了、隐私模式禁了 localStorage——都不该让导出用不了
    return base;
  }
}

function savePrefs(p: Prefs): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(p));
  } catch {
    /* 存不了就算了，下次再选一遍 */
  }
}

export function ExportDialog(props: {
  title: string;
  busy: boolean;
  onClose: () => void;
  onExport: (req: ExportRequest) => void;
}) {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => setPrefs((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const isEpub = prefs.format === 'epub';

  const submit = () => {
    savePrefs(prefs);
    props.onExport(prefs);
  };

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog export" role="dialog" aria-modal="true">
        <div className="dialog-title">导出《{props.title}》</div>

        <div className="dialog-label">格式</div>
        <div className="export-formats">
          {FORMATS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={`export-fmt ${prefs.format === f.key ? 'on' : ''}`}
              onClick={() => set('format', f.key)}
            >
              <span className="export-fmt-name">
                {f.label} <em>{f.ext}</em>
              </span>
              <span className="export-fmt-hint">{f.hint}</span>
            </button>
          ))}
        </div>

        {isEpub ? (
          <>
            <div className="dialog-label">排版</div>
            <div className="export-templates">
              {EPUB_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`export-tpl ${prefs.template === t.id ? 'on' : ''}`}
                  onClick={() => set('template', t.id)}
                >
                  <span className="export-tpl-name">{t.name}</span>
                  <span className="export-tpl-desc">{t.desc}</span>
                </button>
              ))}
            </div>

            <div className="dialog-label">作者</div>
            <input
              className="dialog-input"
              value={prefs.author}
              placeholder="写在书名页上，留空就不写"
              onChange={(e) => set('author', e.target.value)}
            />

            <label className="export-check">
              <input
                type="checkbox"
                checked={prefs.sceneHeadings}
                onChange={(e) => set('sceneHeadings', e.target.checked)}
              />
              把场景小标题也导出去（默认不导，场景是写作单位不是阅读单位）
            </label>

            <div className="dialog-hint">
              概要、导演指令、被你丢掉的候选都不会进书。数据目录的 exports/ 里还会留一份。
            </div>
          </>
        ) : (
          <>
            <label className="export-check">
              <input type="checkbox" checked={prefs.indent} onChange={(e) => set('indent', e.target.checked)} />
              段首空两格（投稿平台的常见要求）
            </label>
            <div className="dialog-hint">数据目录的 exports/ 里还会留一份。</div>
          </>
        )}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            取消
          </button>
          <button className="primary" disabled={props.busy} onClick={submit}>
            {props.busy ? '正在导出…' : '导出'}
          </button>
        </div>
      </div>
    </div>
  );
}
