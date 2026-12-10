/**
 * 设置项的注册表与三级作用域。
 *
 * 为什么要有"注册表"而不是随便存 key/value：
 * ① 界面要按分组渲染、要显示"建议 6–10"、要 clamp 范围——这些信息必须和 key 住在一起
 * ② 未知 key 不能静默丢（用户从旧版本导回的配置），resolve 会原样带过来并给 warning
 * ③ 每个字段要知道自己的默认值，否则「恢复继承」之后不知道恢复到什么
 */

export type SettingScope = 'app' | 'project';
export type SettingGroup = 'writing' | 'memory' | 'model' | 'generate' | 'page' | 'data';

export interface SettingSpec {
  key: string;
  label: string;
  group: SettingGroup;
  kind: 'string' | 'text' | 'number' | 'boolean' | 'enum';
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: readonly string[];
  /** 界面上那行小字：建议值 + 影响。设置项不写建议值，用户就会乱填 */
  hint?: string;
}

export const SETTINGS_SPEC: readonly SettingSpec[] = [
  {
    key: 'writing.pov',
    label: '叙述视角',
    group: 'writing',
    kind: 'enum',
    default: '第三人称有限',
    options: ['第一人称', '第三人称有限', '第三人称全知'],
    hint: '影响整部作品，改动只对新生成的段落生效',
  },
  {
    key: 'writing.prefix',
    label: '前置词',
    group: 'writing',
    kind: 'text',
    default: '',
    hint: '每轮都带，紧贴概要之前。变量：{{pov}} {{title}} {{chapter}}',
  },
  {
    key: 'writing.suffix',
    label: '后置词',
    group: 'writing',
    kind: 'text',
    default: '',
    hint: '紧贴概要之后。与前置词冲突时后置词优先（越靠近生成点权重越高）',
  },
  {
    key: 'generate.targetWords',
    label: '默认目标字数',
    group: 'generate',
    kind: 'number',
    default: 5000,
    min: 500,
    max: 30000,
    step: 500,
    hint: '是"目标"不是"上限"。超过 12000 会分成 8 次调用，段落感变弱',
  },
  {
    key: 'generate.strength',
    label: '默认强度',
    group: 'generate',
    kind: 'enum',
    default: 'balanced',
    options: ['strict', 'balanced', 'free'],
    hint: 'strict 只写要点里的事；balanced 可补细节；free 可往前推一步',
  },
  {
    key: 'generate.segments',
    label: '默认节拍',
    group: 'generate',
    kind: 'number',
    default: 1,
    min: 1,
    max: 3,
    step: 1,
    hint: '1 只写这一段；2 续到钩子；3 连推两拍。节拍越高 token 越多',
  },
  {
    key: 'memory.injectCount',
    label: '记忆注入条数',
    group: 'memory',
    kind: 'number',
    default: 8,
    min: 0,
    max: 40,
    step: 1,
    hint: '本轮放进 prompt 的按章快照条数 · 建议 6–10',
  },
  {
    key: 'memory.digestChars',
    label: '前情摘要字数',
    group: 'memory',
    kind: 'number',
    default: 600,
    min: 0,
    max: 4000,
    step: 100,
    hint: '前情压多长。压太短会丢伏笔，这属于有损操作',
  },
  {
    key: 'model.provider',
    label: '提供商',
    group: 'model',
    kind: 'string',
    default: 'deepseek',
    hint: '任何 OpenAI 兼容端点都可以：deepseek / openai / 本地 ollama',
  },
  {
    key: 'model.model',
    label: '模型',
    group: 'model',
    kind: 'string',
    default: 'deepseek-chat',
  },
  {
    key: 'model.baseUrl',
    label: '接口地址',
    group: 'model',
    kind: 'string',
    default: 'https://api.deepseek.com/v1',
    hint: '不含 /chat/completions',
  },
  {
    key: 'model.temperature',
    label: 'temperature',
    group: 'model',
    kind: 'number',
    default: 0.9,
    min: 0,
    max: 2,
    step: 0.05,
    hint: '写小说一般 0.85–1.0。太低会干，太高会飘',
  },
  {
    key: 'model.topP',
    label: 'top_p',
    group: 'model',
    kind: 'number',
    default: 1,
    min: 0,
    max: 1,
    step: 0.05,
  },
  {
    key: 'model.maxOutputTokens',
    label: '单次输出上限',
    group: 'model',
    kind: 'number',
    default: 4096,
    min: 256,
    max: 32768,
    step: 256,
    hint: '决定单次调用最多写多少字。1800 汉字约需 3000 token',
  },
  {
    key: 'model.contextWindow',
    label: '上下文窗口',
    group: 'model',
    kind: 'number',
    default: 65536,
    min: 4096,
    max: 1048576,
    step: 1024,
    hint: '长气泡要求 ≥32k，推荐 64k。填小了设定和前文会被砍掉',
  },
  {
    key: 'page.bubblesPerPage',
    label: '每页气泡数',
    group: 'page',
    kind: 'enum',
    default: '20',
    options: ['20', '50', '100'],
    hint: '20 逐段写，50 半章，100 整章。这是节奏旋钮，不是长度参数',
  },
  {
    key: 'page.fontSize',
    label: '正文字号',
    group: 'page',
    kind: 'number',
    default: 17,
    min: 13,
    max: 24,
    step: 1,
  },
  {
    key: 'page.lineHeight',
    label: '行距',
    group: 'page',
    kind: 'number',
    default: 1.9,
    min: 1.2,
    max: 2.6,
    step: 0.1,
    hint: '1.9 是长文阅读的舒适区，比网页默认的 1.6 松',
  },
  {
    key: 'page.width',
    label: '正文宽度',
    group: 'page',
    kind: 'number',
    default: 68,
    min: 40,
    max: 120,
    step: 2,
    hint: '单位是字符。68 约等于中文 34 个字一行',
  },
  {
    key: 'data.autoBackup',
    label: '退出时自动快照',
    group: 'data',
    kind: 'boolean',
    default: true,
    hint: '整库备份到 backups/，保留最近 20 份',
  },
];

export const SPEC_BY_KEY: ReadonlyMap<string, SettingSpec> = new Map(
  SETTINGS_SPEC.map((s) => [s.key, s]),
);

export interface SettingRow {
  scope: SettingScope;
  refId: string;
  key: string;
  value: unknown;
  /** true = 这一级故意没改，落回上一级。注意 value 仍然保留，方便恢复 */
  inherit: boolean;
}

export interface ResolvedSettings {
  values: Record<string, unknown>;
  source: Record<string, 'default' | SettingScope>;
  /** 未知 key：原样带过来，不参与强类型视图 */
  extra: Record<string, unknown>;
  issues: string[];
}

function coerce(spec: SettingSpec, raw: unknown): { ok: boolean; value?: unknown; why?: string } {
  switch (spec.kind) {
    case 'number': {
      const n = typeof raw === 'string' ? Number(raw) : raw;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, why: '不是数字' };
      const min = spec.min ?? -Infinity;
      const max = spec.max ?? Infinity;
      if (n < min || n > max) {
        return { ok: true, value: Math.min(max, Math.max(min, n)), why: `超出 ${min}–${max}，已夹取` };
      }
      return { ok: true, value: n };
    }
    case 'boolean':
      return { ok: true, value: raw === true || raw === 'true' || raw === 1 };
    case 'enum':
      if (typeof raw !== 'string' || !spec.options?.includes(raw)) {
        return { ok: false, why: `只能是 ${spec.options?.join(' / ')}` };
      }
      return { ok: true, value: raw };
    case 'string':
    case 'text':
      return typeof raw === 'string' ? { ok: true, value: raw } : { ok: false, why: '不是字符串' };
    default:
      return { ok: false, why: '未知类型' };
  }
}

/**
 * 三级合并：project → app → default。
 *
 * `inherit` 的语义是"这一级故意没改"，和"改了但改回默认值"是两件事。
 * 没有这一位，用户就没法表达"我要跟着全局走"——他只能手动抄一遍全局值，
 * 而全局一改，作品里那份就悄悄落后了。
 */
export function resolveSettings(rows: readonly SettingRow[]): ResolvedSettings {
  const appRows = new Map<string, SettingRow>();
  const projRows = new Map<string, SettingRow>();
  for (const r of rows) {
    if (r.scope === 'app') appRows.set(r.key, r);
    else if (r.scope === 'project') projRows.set(r.key, r);
  }

  const values: Record<string, unknown> = {};
  const source: Record<string, 'default' | SettingScope> = {};
  const extra: Record<string, unknown> = {};
  const issues: string[] = [];

  for (const spec of SETTINGS_SPEC) {
    const fromProject = projRows.get(spec.key);
    const fromApp = appRows.get(spec.key);

    const candidates: [SettingRow | undefined, 'default' | SettingScope][] = [
      [fromProject && !fromProject.inherit ? fromProject : undefined, 'project'],
      [fromApp && !fromApp.inherit ? fromApp : undefined, 'app'],
    ];

    let settled = false;
    for (const [row, src] of candidates) {
      if (!row) continue;
      const c = coerce(spec, row.value);
      if (c.ok) {
        values[spec.key] = c.value;
        source[spec.key] = src;
        if (c.why) issues.push(`${spec.label}（${src}）：${c.why}`);
        settled = true;
        break;
      }
      issues.push(`${spec.label}（${src}）取值无效：${c.why ?? '未知原因'}，已忽略`);
    }
    if (!settled) {
      values[spec.key] = spec.default;
      source[spec.key] = 'default';
    }
  }

  const known = new Set(SETTINGS_SPEC.map((s) => s.key));
  for (const r of [...appRows.values(), ...projRows.values()]) {
    if (known.has(r.key) || r.inherit) continue;
    extra[r.key] = r.value;
    issues.push(`未知设置项 ${r.key}，已保留但不生效`);
  }

  return { values, source, extra, issues };
}

/** 每一个 key 在哪几级被显式覆盖了——界面上那个「已覆盖 · 恢复」小标签靠它 */
export function overrideMap(rows: readonly SettingRow[]): Record<string, SettingScope[]> {
  const out: Record<string, SettingScope[]> = {};
  for (const r of rows) {
    if (r.inherit) continue;
    (out[r.key] ??= []).push(r.scope);
  }
  return out;
}

export interface PatchEntry {
  key: string;
  value: unknown;
  inherit: boolean;
}

/**
 * 把界面提交的一次改动规整成待 upsert 的行。
 *
 * 约定：patch 里值为 `undefined` 等于「恢复继承」——这一级不再覆盖，
 * 但库里旧的 value 保留着，用户手滑恢复错了还能改回来。
 */
export function normalizePatch(patch: Record<string, unknown>): {
  entries: PatchEntry[];
  issues: string[];
} {
  const entries: PatchEntry[] = [];
  const issues: string[] = [];
  for (const [key, raw] of Object.entries(patch)) {
    if (raw === undefined) {
      entries.push({ key, value: undefined, inherit: true });
      continue;
    }
    const spec = SPEC_BY_KEY.get(key);
    if (!spec) {
      entries.push({ key, value: raw, inherit: false });
      issues.push(`未知设置项 ${key}，已按原值保存`);
      continue;
    }
    const c = coerce(spec, raw);
    if (!c.ok) {
      issues.push(`${spec.label}：${c.why ?? '取值无效'}，未保存`);
      continue;
    }
    entries.push({ key, value: c.value, inherit: false });
    if (c.why) issues.push(`${spec.label}：${c.why}`);
  }
  return { entries, issues };
}

export interface ComposeSettings {
  pov: string;
  prefix: string;
  suffix: string;
  targetWords: number;
  strength: 'strict' | 'balanced' | 'free';
  segments: 1 | 2 | 3;
  contextWindow: number;
  temperature: number;
  topP: number;
  maxOutputTokens: number;
  provider: string;
  model: string;
  baseUrl: string;
  injectCount: number;
  digestChars: number;
}

export function readComposeSettings(r: ResolvedSettings): ComposeSettings {
  const v = r.values;
  const num = (k: string, d: number) => (typeof v[k] === 'number' ? (v[k] as number) : d);
  const str = (k: string, d: string) => (typeof v[k] === 'string' ? (v[k] as string) : d);
  const seg = num('generate.segments', 1);
  return {
    pov: str('writing.pov', '第三人称有限'),
    prefix: str('writing.prefix', ''),
    suffix: str('writing.suffix', ''),
    targetWords: num('generate.targetWords', 5000),
    strength: str('generate.strength', 'balanced') as ComposeSettings['strength'],
    segments: (seg >= 3 ? 3 : seg >= 2 ? 2 : 1) as 1 | 2 | 3,
    contextWindow: num('model.contextWindow', 65536),
    temperature: num('model.temperature', 0.9),
    topP: num('model.topP', 1),
    maxOutputTokens: num('model.maxOutputTokens', 4096),
    provider: str('model.provider', 'deepseek'),
    model: str('model.model', 'deepseek-chat'),
    baseUrl: str('model.baseUrl', 'https://api.deepseek.com/v1'),
    injectCount: num('memory.injectCount', 8),
    digestChars: num('memory.digestChars', 600),
  };
}
