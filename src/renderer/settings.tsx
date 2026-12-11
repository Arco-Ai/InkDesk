import { useEffect, useMemo, useRef, useState } from 'react';
import type { SettingSpec } from '../shared/settings.js';
import {
  checkProviderId,
  needsKeyFor,
  normalizeBaseUrl,
  PRESETS,
  PROTOCOLS,
  PROVIDER_TINT,
  type ProviderPublic,
} from '../shared/providers.js';
import { api, type DataDirPayload, type ProvidersPayload, type SettingsPayload } from './api.js';
import { DataDirDialog } from './datadir.js';

/**
 * 设置面板。
 *
 * 三条原则：
 *   ① 一屏之内能改完：模型接口、Key、采样、生成、记忆、界面、数据都在这里，
 *      不用在右栏和顶栏之间来回找；
 *   ② 文本输入不做逐字保存：失焦才写。受控 + onChange 保存会每敲一个字发一次请求，
 *      而且服务端夹取后回填的光标位置会把人逼疯；
 *   ③ 模型这一段的结构是"提供商列表 + 单个提供商表单"，不是一张大平铺表单。
 *      一个地址一个 Key 只能描述一套端点；真配了 DeepSeek + 中转 + 本地 Ollama
 *      时，平铺表单装不下，而"哪一套是当前的"必须一眼看见。
 */

type SectionKey = 'model' | 'generate' | 'writing' | 'memory' | 'page' | 'data';

const SECTIONS: { key: SectionKey; label: string; note: string }[] = [
  { key: 'model', label: '模型服务', note: '填入各提供商的 API 密钥即可使用其模型' },
  { key: 'generate', label: '生成', note: '字数、强度、节拍' },
  { key: 'writing', label: '写作', note: '视角与前后置词' },
  { key: 'memory', label: '记忆', note: '注入与摘要' },
  { key: 'page', label: '界面', note: '字号、行距、翻页' },
  { key: 'data', label: '数据', note: '存储位置与备份' },
];

/** 16px 线性图标。不引图标库：六条 path 不值得多 200KB 依赖 */
function NavIcon({ name }: { name: SectionKey }) {
  const common = {
    viewBox: '0 0 16 16',
    width: 15,
    height: 15,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.4,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (name) {
    case 'model':
      return (
        <svg {...common}>
          <rect x="4.5" y="4.5" width="7" height="7" rx="1.6" />
          <path d="M6.5 1.5v3M9.5 1.5v3M6.5 11.5v3M9.5 11.5v3M1.5 6.5h3M1.5 9.5h3M11.5 6.5h3M11.5 9.5h3" />
        </svg>
      );
    case 'generate':
      return (
        <svg {...common}>
          <path d="M2 4.5h12M2 8h12M2 11.5h12" />
          <circle cx="5.5" cy="4.5" r="1.7" fill="currentColor" stroke="none" />
          <circle cx="10.5" cy="8" r="1.7" fill="currentColor" stroke="none" />
          <circle cx="4.5" cy="11.5" r="1.7" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'writing':
      return (
        <svg {...common}>
          <path d="M2.8 13.2l.7-2.9 7-7a1.4 1.4 0 012 2l-7 7z" />
          <path d="M9.4 4.6l2 2" />
        </svg>
      );
    case 'memory':
      return (
        <svg {...common}>
          <path d="M8 2.2l5.8 2.9L8 8 2.2 5.1z" />
          <path d="M2.2 8L8 10.9 13.8 8" />
          <path d="M2.2 10.9L8 13.8l5.8-2.9" />
        </svg>
      );
    case 'page':
      return (
        <svg {...common}>
          <rect x="2.2" y="3" width="11.6" height="10" rx="1.6" />
          <path d="M2.2 6.2h11.6" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <ellipse cx="8" cy="4" rx="4.8" ry="1.9" />
          <path d="M3.2 4v8c0 1.05 2.15 1.9 4.8 1.9s4.8-.85 4.8-1.9V4" />
          <path d="M3.2 8c0 1.05 2.15 1.9 4.8 1.9s4.8-.85 4.8-1.9" />
        </svg>
      );
  }
}

/** 单个字段：数字与文本都先落到本地 draft，失焦/回车才发请求 */
function Field(props: {
  spec: SettingSpec;
  value: unknown;
  scope: 'app' | 'project';
  overridden: boolean;
  /** 这一级没改，但上一级改过——不能显示成"默认"，否则用户以为值还是出厂的 */
  inherited: boolean;
  onSave: (key: string, value: unknown) => void;
  onReset: (key: string) => void;
}) {
  const { spec, value, scope, overridden, inherited, onSave, onReset } = props;
  const [draft, setDraft] = useState(String(value ?? ''));
  const timer = useRef<number | null>(null);
  /** 上一次真正提交出去的值：用来判断"改回原样"就不用发请求 */
  const sent = useRef(String(value ?? ''));
  /** 正在输入时不回填服务端的值，否则打到一半会被覆盖掉 */
  const focused = useRef(false);

  useEffect(() => {
    if (focused.current) return;
    setDraft(String(value ?? ''));
    sent.current = String(value ?? '');
  }, [value]);

  const flush = (raw: string) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (raw === sent.current) return;
    sent.current = raw;
    if (spec.kind === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) return;
      onSave(spec.key, n);
    } else {
      onSave(spec.key, raw);
    }
  };

  // 输入停下来 700ms 就落库：某些环境下 blur 不一定触发（窗口没激活时 focusout 会丢），
  // 只靠失焦保存，用户很可能改了字号却发现没生效。
  const schedule = (raw: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flush(raw), 700);
  };

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  return (
    <div className="set-field">
      <div className="set-field-head">
        <span className="set-label">{spec.label}</span>
        {overridden ? (
          <button className="set-badge on" onClick={() => onReset(spec.key)} title="点一下恢复为上一级的值">
            {scope === 'app' ? '已改全局 · 恢复' : '本书已改 · 恢复'}
          </button>
        ) : inherited ? (
          <span className="set-badge" title="值来自全局设置">继承全局</span>
        ) : (
          <span className="set-badge">默认</span>
        )}
      </div>

      {spec.kind === 'text' && (
        <textarea
          className="set-area"
          value={draft}
          placeholder={spec.hint ?? ''}
          onChange={(e) => {
            setDraft(e.target.value);
            schedule(e.target.value);
          }}
          onFocus={() => { focused.current = true; }}
          onBlur={() => { focused.current = false; flush(draft); }}
          spellCheck={false}
        />
      )}

      {spec.kind === 'enum' && spec.options && (
        <div className="seg small set-seg">
          {spec.options.map((o) => (
            <button
              key={o}
              className={String(value ?? '') === o ? 'on' : ''}
              onClick={() => onSave(spec.key, o)}
            >
              {o}
            </button>
          ))}
        </div>
      )}

      {spec.kind === 'boolean' && (
        <button
          className={`toggle ${value ? 'on' : ''}`}
          onClick={() => onSave(spec.key, !value)}
          aria-pressed={Boolean(value)}
        >
          <span className="knob" />
          <span>{value ? '开着' : '关着'}</span>
        </button>
      )}

      {(spec.kind === 'number' || (spec.kind === 'string' && !spec.options)) && (
        <input
          className="set-input"
          type={spec.kind === 'number' ? 'number' : 'text'}
          value={draft}
          min={spec.min}
          max={spec.max}
          step={spec.step}
          onChange={(e) => {
            setDraft(e.target.value);
            schedule(e.target.value);
          }}
          onFocus={() => { focused.current = true; }}
          onBlur={() => { focused.current = false; flush(draft); }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // 回车直接提交，不靠 blur：焦点在输入框里时回车就是"我改完了"的直觉动作
            e.preventDefault();
            flush(draft);
          }}
          spellCheck={false}
        />
      )}

      {spec.hint && spec.kind !== 'text' && <div className="set-hint">{spec.hint}</div>}
    </div>
  );
}

/* --------------------------- 提供商表单 --------------------------- */

interface FormState {
  mode: 'create' | 'edit';
  tab: 'preset' | 'custom';
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  models: string[];
  apiKey: string;
  /** 编辑时把原 id 留着：改名不改 id，id 是主键 */
  originalId: string;
  busy: boolean;
  error: string | null;
  test: { busy: boolean; ok?: boolean; msg?: string; latency?: number };
  addModel: string | null;
}

const emptyForm = (): FormState => ({
  mode: 'create',
  tab: 'preset',
  id: '',
  name: '',
  baseUrl: '',
  protocol: 'openai',
  models: [],
  apiKey: '',
  originalId: '',
  busy: false,
  error: null,
  test: { busy: false },
  addModel: null,
});

function ProviderForm(props: {
  form: FormState;
  providers: ProviderPublic[];
  onChange: (patch: Partial<FormState>) => void;
  onCancel: () => void;
  onSubmit: () => void;
  onDelete?: () => void;
}) {
  const { form } = props;
  const idCheck = checkProviderId(form.id);
  const urlCheck = normalizeBaseUrl(form.baseUrl);
  const dup = form.mode === 'create' && props.providers.some((p) => p.id === form.id.trim().toLowerCase());
  const canSubmit =
    !form.busy &&
    idCheck.ok &&
    urlCheck.ok &&
    !dup &&
    (form.mode === 'edit' || Boolean(form.name.trim() || form.id.trim()));

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    const used = props.providers.map((x) => x.id);
    // 同一个提供商加两次是正常的（比如两个中转站），所以撞了就往 id 后面挂序号
    let id = p.id;
    let n = 2;
    while (used.includes(id)) id = `${p.id}-${n++}`;
    props.onChange({
      tab: 'custom',
      id,
      name: p.name,
      baseUrl: p.baseUrl,
      protocol: 'openai',
      models: [p.model],
    });
  };

  const tabPreset = form.mode === 'create' && form.tab === 'preset';

  return (
    <div
      className="prov-mask"
      onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}
    >
      <div className="prov-form" role="dialog" aria-modal="true" aria-label="模型提供商">
        {form.mode === 'edit' && (
          <div className="prov-tabs">
            <span className="prov-form-title">编辑提供商 · {form.name || form.id}</span>
          </div>
        )}
        {form.mode === 'create' && (
          <div className="prov-tabs">
            <button className={`prov-tab ${tabPreset ? 'on' : ''}`} onClick={() => props.onChange({ tab: 'preset' })}>
              第三方模型提供商
            </button>
            <button className={`prov-tab ${!tabPreset ? 'on' : ''}`} onClick={() => props.onChange({ tab: 'custom' })}>
              自定义模型 API
            </button>
          </div>
        )}

        {tabPreset ? (
          <div className="prov-form-body">
            <p className="prov-lead">
              连中转站、自部署服务或其他兼容 OpenAI 协议的接口，也可以直接用下面这些常见端点，选一个就好。
            </p>
            <div className="prov-presets">
              {PRESETS.map((p) => {
                const used = props.providers.some((x) => x.baseUrl === p.baseUrl);
                return (
                  <button key={p.id} className="prov-preset" onClick={() => applyPreset(p)}>
                    <span className="prov-preset-main">
                      <span className="prov-preset-name">{p.name}</span>
                      {used && <span className="prov-tag">已有</span>}
                    </span>
                    <span className="prov-preset-url">{p.baseUrl}</span>
                    <span className="prov-preset-foot">
                      <code>{p.model}</code>
                      <span>{p.where}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="prov-form-body">
            <p className="prov-lead">
              连接中转站、自部署服务或其他兼容 OpenAI / Anthropic / Gemini 协议的接口，需填写 API 地址、协议和模型。
            </p>

            <label className="prov-field">
              <span className="prov-label">Provider ID</span>
              <input
                className="set-input prov-input"
                value={form.id}
                placeholder="acme-gateway"
                readOnly={form.mode === 'edit'}
                onChange={(e) => props.onChange({ id: e.target.value })}
                spellCheck={false}
              />
              <span className={`prov-hint ${form.id && !idCheck.ok ? 'bad' : ''}`}>
                {form.mode === 'edit'
                  ? 'ID 创建后不可改：它同时是密钥的存档名'
                  : form.id && !idCheck.ok
                    ? idCheck.why
                    : '以小写字母开头的标识，在请求中唯一标识该提供商，并用于派生凭据命名。'}
              </span>
            </label>

            <label className="prov-field">
              <span className="prov-label">显示名称</span>
              <input
                className="set-input prov-input"
                value={form.name}
                placeholder="显示名称"
                onChange={(e) => props.onChange({ name: e.target.value })}
                spellCheck={false}
              />
            </label>

            <label className="prov-field">
              <span className="prov-label">API 地址</span>
              <input
                className="set-input prov-input"
                value={form.baseUrl}
                placeholder="https://gateway.example/v1"
                onChange={(e) => props.onChange({ baseUrl: e.target.value })}
                spellCheck={false}
              />
              {form.baseUrl && !urlCheck.ok && <span className="prov-hint bad">{urlCheck.why}</span>}
            </label>

            <label className="prov-field">
              <span className="prov-label">API 协议</span>
              <select
                className="set-input prov-input prov-select"
                value={form.protocol}
                onChange={(e) => props.onChange({ protocol: e.target.value })}
              >
                {PROTOCOLS.map((p) => (
                  <option key={p.id} value={p.id} disabled={!p.supported}>
                    {p.label}
                    {p.supported ? '' : '（暂不支持）'}
                  </option>
                ))}
              </select>
            </label>

            <label className="prov-field">
              <span className="prov-label">API 密钥</span>
              <input
                className="set-input prov-input"
                type="password"
                value={form.apiKey}
                placeholder={
                  form.mode === 'edit'
                    ? '留空则不修改；输入新的会覆盖已保存的'
                    : needsKeyFor(form.baseUrl)
                      ? '输入 API 密钥'
                      : '本地端点，可以不填'
                }
                onChange={(e) => props.onChange({ apiKey: e.target.value })}
                spellCheck={false}
              />
            </label>

            <div className="prov-field">
              <div className="prov-label-row">
                <span className="prov-label">模型目录</span>
                <button
                  className="prov-link"
                  disabled={form.test.busy || !urlCheck.ok}
                  onClick={async () => {
                    props.onChange({ test: { busy: true } });
                    try {
                      const r = await api.testModel({
                        baseUrl: normalizeBaseUrl(form.baseUrl).url,
                        model: form.models[0] ?? '',
                        apiKey: form.apiKey.trim() || undefined,
                        providerId: form.mode === 'edit' ? form.originalId : undefined,
                      });
                      props.onChange({
                        test: { busy: false, ok: r.ok, msg: r.message, latency: r.latencyMs },
                        models: r.models.length ? r.models : form.models,
                      });
                    } catch (e) {
                      props.onChange({ test: { busy: false, ok: false, msg: (e as Error).message } });
                    }
                  }}
                >
                  {form.test.busy ? '读取中…' : '获取可用模型'}
                </button>
              </div>

              {form.models.length > 0 ? (
                <div className="prov-catalog">
                  {form.models.map((m) => (
                    <span key={m} className="prov-chip">
                      {m}
                      <button
                        className="prov-chip-x"
                        title="从目录里移除（不影响直发目录外 ID）"
                        onClick={() => props.onChange({ models: form.models.filter((x) => x !== m) })}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <div className={`prov-catalog-empty ${form.test.ok === false ? 'bad' : ''}`}>
                  {form.test.msg ?? '模型选择器中不显示任何模型；目录外 ID 仍可直接发送。'}
                </div>
              )}

              {form.addModel === null ? (
                <button className="prov-add-model" onClick={() => props.onChange({ addModel: '' })}>
                  ＋ 添加模型
                </button>
              ) : (
                <input
                  className="set-input prov-input prov-add-input"
                  autoFocus
                  value={form.addModel}
                  placeholder="模型 ID，回车添加"
                  onChange={(e) => props.onChange({ addModel: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') props.onChange({ addModel: null });
                    if (e.key !== 'Enter') return;
                    const v = (form.addModel ?? '').trim();
                    if (!v) return props.onChange({ addModel: null });
                    props.onChange({
                      models: [...new Set([...form.models, v])].sort((a, b) => a.localeCompare(b)),
                      addModel: '',
                    });
                  }}
                  onBlur={() => props.onChange({ addModel: null })}
                  spellCheck={false}
                />
              )}

              {form.test.ok !== undefined && form.models.length > 0 && (
                <span className={`prov-hint ${form.test.ok ? 'ok' : 'bad'}`}>
                  {form.test.ok ? '连上了' : '连不上'} · {form.test.msg}
                  {form.test.latency !== undefined && ` · ${form.test.latency} ms`}
                </span>
              )}
            </div>

            {form.error && <div className="prov-error">{form.error}</div>}
          </div>
        )}

        <div className="prov-foot">
          {form.mode === 'edit' && props.onDelete && (
            <button className="prov-danger" onClick={props.onDelete}>
              删除
            </button>
          )}
          <span className="set-side-spacer" />
          <button className="ghost" onClick={props.onCancel}>
            取消
          </button>
          {/* 预设页还没有"这一家"的存在，先选一个再说；不给一个按下去无用的按钮 */}
          {!tabPreset && (
            <button className="primary" disabled={!canSubmit} onClick={props.onSubmit}>
              {form.busy ? '保存中…' : form.mode === 'edit' ? '保存' : '创建提供商'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------- 设置面板 ---------------------------- */

export function SettingsDialog(props: {
  open: boolean;
  onClose: () => void;
  settings: SettingsPayload | null;
  spec: readonly SettingSpec[];
  hasProject: boolean;
  scope: 'app' | 'project';
  onScope: (s: 'app' | 'project') => void;
  onSaveSetting: (key: string, value: unknown) => void;
  onResetSetting: (key: string) => void;
  hasKey: boolean;
  /** 提供商变了要让外层重取 bootstrap：书架的状态点、演示标记都跟着它走 */
  onProvidersChanged: () => void;
  projectId?: string;
  dataDir: string;
}) {
  const { open, onClose, settings, spec } = props;
  const [sec, setSec] = useState<SectionKey>('model');
  const [prov, setProv] = useState<ProvidersPayload | null>(null);
  const [provErr, setProvErr] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  /** 删除是两步：点一下先变成"确认？"，避免手滑删掉一个填了半天的中转站 */
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  /** 存储位置：只有"数据"这一页要，点了才取 */
  const [dirInfo, setDirInfo] = useState<DataDirPayload | null>(null);
  const [dirOpen, setDirOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setForm(null);
    setConfirmDel(null);
    setProvErr(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 表单开着时 Esc 先关表单：一次退一层，不要一按就全没了
      setForm((f) => {
        if (f) return null;
        onClose();
        return null;
      });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const reloadProviders = async () => {
    try {
      const p = await api.providers(props.projectId);
      setProv(p);
      props.onProvidersChanged();
    } catch (e) {
      setProvErr((e as Error).message);
    }
  };

  useEffect(() => {
    if (!open) return;
    void reloadProviders();
    // 只在打开时拉一次；之后由各操作自己刷新，避免每次切换分组都打一次网络
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** 只有"数据"这一页要存储位置的信息；切过去才取 */
  useEffect(() => {
    if (!open || sec !== 'data') return;
    let alive = true;
    api
      .dataDir()
      .then((p) => alive && setDirInfo(p))
      .catch(() => {
        /* 取不到就不显示那几行说明，不影响别的设置 */
      });
    return () => {
      alive = false;
    };
  }, [open, sec]);

  const byKey = useMemo(() => new Map(spec.map((s) => [s.key, s])), [spec]);

  if (!open) return null;

  const values = settings?.values ?? {};
  const overrides = settings?.overrides ?? {};
  const str = (k: string, d = ''): string => (typeof values[k] === 'string' ? (values[k] as string) : d);

  const field = (key: string) => {
    const s = byKey.get(key);
    if (!s) return null;
    return (
      <Field
        key={key}
        spec={s}
        value={values[key] ?? s.default}
        scope={props.scope}
        overridden={(overrides[key] ?? []).includes(props.scope)}
        inherited={props.scope === 'project' && (overrides[key] ?? []).includes('app')}
        onSave={props.onSaveSetting}
        onReset={props.onResetSetting}
      />
    );
  };

  const active = prov?.providers.find((p) => p.active) ?? null;
  const currentModel = str('model.model');

  const submitForm = async (f: FormState) => {
    setForm({ ...f, busy: true, error: null });
    try {
      if (f.mode === 'create') {
        const r = await api.createProvider({
          id: f.id.trim(),
          name: f.name.trim() || f.id.trim(),
          baseUrl: normalizeBaseUrl(f.baseUrl).url,
          protocol: f.protocol,
          models: f.models,
          apiKey: f.apiKey.trim() || undefined,
        });
        setProv({ ...r, issues: r.issues ?? [] });
        setForm(null);
      } else {
        const r = await api.updateProvider(f.originalId, {
          name: f.name.trim(),
          baseUrl: normalizeBaseUrl(f.baseUrl).url,
          protocol: f.protocol,
          models: f.models,
          // 留空 = 不动已存的 Key；想清掉得明确说 clear
          apiKey: f.apiKey.trim() || undefined,
        });
        setProv({ ...r, issues: r.issues ?? [] });
        setForm(null);
      }
      props.onProvidersChanged();
    } catch (e) {
      setForm({ ...f, busy: false, error: (e as Error).message });
    }
  };

  const activate = async (id: string) => {
    try {
      setProv(await api.activateProvider(id));
      props.onProvidersChanged();
    } catch (e) {
      setProvErr((e as Error).message);
    }
  };

  const remove = async (id: string) => {
    try {
      setProv(await api.removeProvider(id));
      setConfirmDel(null);
      props.onProvidersChanged();
    } catch (e) {
      setProvErr((e as Error).message);
      setConfirmDel(null);
    }
  };

  return (
    <div className="mask set-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="set-panel" ref={panelRef} role="dialog" aria-modal="true" aria-label="设置">
        <aside className="set-side">
          <div className="set-side-title">设置</div>
          {SECTIONS.map((s) => (
            <button
              key={s.key}
              className={`set-nav ${sec === s.key ? 'on' : ''}`}
              onClick={() => setSec(s.key)}
              title={s.note}
            >
              <span className="set-nav-icon">
                <NavIcon name={s.key} />
              </span>
              <span className="set-nav-label">{s.label}</span>
              {s.key === 'model' && prov && (
                <span className={`set-nav-dot ${active?.hasKey ? 'ok' : ''}`} />
              )}
            </button>
          ))}
          <div className="set-side-spacer" />
          <div className="set-side-foot">
            {props.hasKey ? '模型已配置' : '未配模型 · 演示文本'}
            <br />
            设置存本机，不上传
          </div>
        </aside>

        <section className="set-main">
          <header className="set-head">
            <div>
              <div className="set-title">{SECTIONS.find((s) => s.key === sec)?.label}</div>
              <div className="set-sub">{SECTIONS.find((s) => s.key === sec)?.note}</div>
            </div>
            <div className="set-head-right">
              {props.hasProject && (
                <div className="seg small">
                  <button className={props.scope === 'app' ? 'on' : ''} onClick={() => props.onScope('app')}>
                    全局
                  </button>
                  <button className={props.scope === 'project' ? 'on' : ''} onClick={() => props.onScope('project')}>
                    这本书
                  </button>
                </div>
              )}
              <button className="set-close" onClick={onClose} title="关闭（Esc）">
                ✕
              </button>
            </div>
          </header>

          <div className="set-body">
            {!settings && <div className="set-hint">正在读设置…</div>}

            {settings && sec === 'model' && (
              <>
                {prov && active && (
                  <div className="prov-now">
                    <span className="prov-now-label">当前使用</span>
                    <span className="prov-now-name">{active.name}</span>
                    <span className={`prov-dot ${active.hasKey ? 'ok' : ''}`} />
                    {(() => {
                      const list = [...new Set([currentModel, ...active.models].filter(Boolean))];
                      if (!list.length) {
                        return (
                          <span className="prov-now-empty">
                            这家提供商还没模型目录，去「编辑 → 获取可用模型」
                          </span>
                        );
                      }
                      return (
                        <select
                          className="prov-model-select"
                          value={list.includes(currentModel) ? currentModel : list[0]}
                          onChange={(e) => props.onSaveSetting('model.model', e.target.value)}
                        >
                          {list.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      );
                    })()}
                    {prov.demo && <span className="prov-warn">没配 Key，现在生成的是演示文本</span>}
                  </div>
                )}

                <div className="set-block">
                  <div className="set-block-title">
                    模型提供商
                    <span className="set-count">{prov?.providers.length ?? 0}</span>
                  </div>

                  {!prov && !provErr && <div className="set-hint">正在读提供商…</div>}
                  {provErr && <div className="notice bad">{provErr}</div>}
                  {prov?.secrets === 'locked' && (
                    <div className="notice bad">
                      这座库的密钥是加密存的，而当前形态（浏览器 / 开发模式）解不开。Key 没有丢，
                      用桌面版打开就能看到；在这里改 Key 会被拒绝，以免覆盖掉原来那份。
                    </div>
                  )}
                  {prov?.issues.map((i) => (
                    <div key={i} className="notice">
                      {i}
                    </div>
                  ))}

                  <div className="prov-list">
                    {prov?.providers.map((p) => (
                      <div key={p.id} className={`prov-row ${p.active ? 'on' : ''}`}>
                        <span
                          className="prov-avatar"
                          style={{ background: PROVIDER_TINT[p.id] ?? PROVIDER_TINT[p.protocol] ?? 'var(--ink-3)' }}
                        >
                          {Array.from(p.name)[0] ?? '?'}
                        </span>
                        <span className="prov-row-main">
                          <span className="prov-name">{p.name}</span>
                          {!p.builtin && <span className="prov-tag">自定义</span>}
                          <span className={`prov-dot ${p.hasKey ? 'ok' : ''}`} />
                          <span className="prov-state">
                            {!p.needsKey
                              ? '本地端点 · 免密钥'
                              : p.hasKey
                                ? p.keyHint
                                  ? `已配密钥 ${p.keyHint}`
                                  : '已配密钥'
                                : '未配密钥'}
                          </span>
                        </span>
                        <span className="prov-actions">
                          {p.active ? (
                            <span className="prov-current">当前</span>
                          ) : (
                            <button className="prov-link" onClick={() => void activate(p.id)}>
                              设为当前
                            </button>
                          )}
                          <button
                            className="prov-outline"
                            onClick={() =>
                              setForm({
                                ...emptyForm(),
                                mode: 'edit',
                                tab: 'custom',
                                id: p.id,
                                originalId: p.id,
                                name: p.name,
                                baseUrl: p.baseUrl,
                                protocol: p.protocol,
                                models: p.models,
                              })
                            }
                          >
                            编辑
                          </button>
                          {!p.builtin &&
                            (confirmDel === p.id ? (
                              <span className="prov-confirm">
                                <button className="prov-danger" onClick={() => void remove(p.id)}>
                                  确认删除
                                </button>
                                <button className="prov-link" onClick={() => setConfirmDel(null)}>
                                  算了
                                </button>
                              </span>
                            ) : (
                              <button className="prov-danger" onClick={() => setConfirmDel(p.id)}>
                                删除
                              </button>
                            ))}
                        </span>
                      </div>
                    ))}

                    <button className="prov-add" onClick={() => setForm(emptyForm())}>
                      ＋ 添加模型提供商
                    </button>
                  </div>

                  <div className="set-hint">
                    密钥按提供商分开存在本机 <code>secrets.json</code>
                    {prov?.secrets === 'encrypted'
                      ? '（用系统钥匙串加密，桌面版打开才解得开）'
                      : prov?.secrets === 'plain'
                        ? '（当前形态没有加密器，明文存）'
                        : ''}
                    。本地端点不填也能用。
                  </div>
                </div>

                <div className="set-block">
                  <div className="set-block-title">采样与容量</div>
                  {field('model.temperature')}
                  {field('model.topP')}
                  {field('model.maxOutputTokens')}
                  {field('model.contextWindow')}
                </div>
              </>
            )}

            {settings && sec === 'generate' && (
              <>
                <div className="set-block">
                  <div className="set-block-title">默认生成参数</div>
                  {field('generate.targetWords')}
                  {field('generate.strength')}
                  {field('generate.segments')}
                </div>
                <div className="set-hint">
                  底部输入区在每一轮都能临时改这三项；这里只是它的初始值。
                </div>
              </>
            )}

            {settings && sec === 'writing' && (
              <>
                <div className="set-block">
                  <div className="set-block-title">视角与提示词</div>
                  {field('writing.pov')}
                  {field('writing.prefix')}
                  {field('writing.suffix')}
                </div>
                <div className="set-hint">
                  前置词 / 后置词每轮都带；后置词紧贴概要之后，冲突时它更优先。
                </div>
              </>
            )}

            {settings && sec === 'memory' && (
              <div className="set-block">
                <div className="set-block-title">上下文里的记忆</div>
                {field('memory.injectCount')}
                {field('memory.digestChars')}
              </div>
            )}

            {settings && sec === 'page' && (
              <div className="set-block">
                <div className="set-block-title">阅读与分页</div>
                {field('page.bubblesPerPage')}
                {field('page.fontSize')}
                {field('page.lineHeight')}
                {field('page.width')}
              </div>
            )}

            {settings && sec === 'data' && (
              <>
                <div className="set-block">
                  <div className="set-block-title">存储位置</div>
                  <div className="set-path">
                    <code>{props.dataDir}</code>
                    <button
                      className="ghost"
                      onClick={() => {
                        void navigator.clipboard?.writeText(props.dataDir);
                      }}
                    >
                      复制
                    </button>
                    <button className="ghost" disabled={dirInfo?.locked} onClick={() => setDirOpen(true)}>
                      更改位置…
                    </button>
                  </div>
                  <div className="set-hint">整个作品库就是这一个目录：数据库、封面、备份都在里面，拷走即可搬家。</div>
                  {dirInfo?.source === 'env' && (
                    <div className="set-hint">当前由环境变量 INKDESK_DATA 指定，不能在这里改。</div>
                  )}
                  {dirInfo?.pointer && dirInfo.source === 'pointer' && (
                    <div className="set-hint">
                      默认位置是 {dirInfo.home}；换过位置之后，那里只留一张记着新位置的纸条。
                    </div>
                  )}
                  {dirInfo?.pending && (
                    <div className="notice">已改到 {dirInfo.pending.dataDir}，重启墨台后生效。</div>
                  )}
                  {dirInfo?.warning && <div className="notice">{dirInfo.warning}</div>}
                </div>
                <div className="set-block">
                  <div className="set-block-title">备份</div>
                  {field('data.autoBackup')}
                </div>
              </>
            )}

            {settings && settings.issues.length > 0 && (
              <div className="notice">设置里有几处没生效：{settings.issues.slice(0, 3).join('；')}</div>
            )}
          </div>

          <footer className="set-foot">
            <span className="set-hint">改动立即保存，只对之后新生成的段落生效。</span>
            <button onClick={onClose}>关 闭</button>
          </footer>
        </section>

        {form && (
          <ProviderForm
            form={form}
            providers={prov?.providers ?? []}
            onChange={(patch) => setForm((f) => (f ? { ...f, ...patch } : f))}
            onCancel={() => setForm(null)}
            onSubmit={() => form && void submitForm(form)}
            onDelete={
              form.mode === 'edit'
                ? () => {
                    void remove(form.originalId);
                    setForm(null);
                  }
                : undefined
            }
          />
        )}
        {dirOpen && (
          <DataDirDialog
            onClose={() => setDirOpen(false)}
            onChanged={(p) => setDirInfo(p)}
          />
        )}
      </div>
    </div>
  );
}
