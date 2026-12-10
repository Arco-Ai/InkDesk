import type { ModEntry, ModParam, ModPresets } from '../../shared/mods.js';
import type { ModFragment } from '../../shared/types.js';
import { estimateTokens } from '../pipeline/tokens.js';

/**
 * MOD 栈。纯函数：服务端注入与界面预览共用同一份。
 *
 * 四件事：谁在这一场生效（作用域）、按什么顺序拼（有序栈）、
 * 谁和谁打架（冲突）、各自吃多少 token（占用）。
 */

export interface ModPosition {
  volumeId?: string | null;
  chapterId?: string | null;
  sceneId?: string | null;
}

/** 作用域是"逐级收窄"：写了哪一级就必须对得上，三级都写就是只对这一场 */
export function inScope(mod: ModEntry, at: ModPosition): boolean {
  const s = mod.scope;
  if (s.sceneId && s.sceneId !== at.sceneId) return false;
  if (s.chapterId && s.chapterId !== at.chapterId) return false;
  if (s.volumeId && s.volumeId !== at.volumeId) return false;
  return true;
}

/** 这一场真正会进 prompt 的 MOD：启用 + 在作用域内，按 idx 排 */
export function activeMods(mods: ModEntry[], at: ModPosition): ModEntry[] {
  return mods
    .filter((m) => m.enabled && inScope(m, at))
    .sort((a, b) => a.idx - b.idx || a.createdAt - b.createdAt);
}

/**
 * 变量名的字符集：除 `}` 和空白之外都算。
 *
 * 不能用 `[\w.-]+`——\w 只认 ASCII，而写 MOD 的是中文作者，`{{内心}}` 这种键很常见。
 * 认不出来就等于"写了没生效还不提示"，比认错更糟。
 */
const VAR_RE = /\{\{\s*([^}\s]+)\s*\}\}/g;

/**
 * 把提示词里的 {{变量}} 换掉。
 *
 * 未知的变量**原样留下**：静默删掉会让作者以为写对了，
 * 而实际那段话根本没进 prompt——这种错在界面上看不出来。
 */
export function renderModPrompt(mod: ModEntry, vars: Record<string, string | number> = {}): string {
  const map = new Map<string, string>();
  for (const p of mod.params) map.set(p.key, String(p.value));
  for (const [k, v] of Object.entries(vars)) map.set(k, String(v));
  return mod.prompt.replace(VAR_RE, (whole, key: string) => {
    const v = map.get(key);
    return v === undefined ? whole : v;
  });
}

/** 提示词里还有没被替换的变量：界面上要提示，不然作者不知道它没生效 */
export function unresolvedVars(mod: ModEntry, vars: Record<string, string | number> = {}): string[] {
  const known = new Set<string>([...mod.params.map((p) => p.key), ...Object.keys(vars)]);
  const out: string[] = [];
  for (const m of mod.prompt.matchAll(VAR_RE)) {
    if (!known.has(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export function toFragments(
  mods: ModEntry[],
  at: ModPosition,
  vars: Record<string, string | number> = {},
): ModFragment[] {
  return activeMods(mods, at).map((m, i) => ({
    id: m.id,
    name: m.name,
    text: renderModPrompt(m, vars),
    order: i,
    enabled: true,
  }));
}

export interface ModConflict {
  claim: string;
  mods: { id: string; name: string }[];
}

/**
 * 冲突：两个及以上生效的 MOD 声明了同一个 claim。
 *
 * 只报不拦——写作时"这一场我偏要两个都带"是合法选择，
 * 但界面上必须有一条黄条，否则两套人称规矩同时进 prompt，模型会写出四不像。
 */
export function detectConflicts(active: ModEntry[]): ModConflict[] {
  const byClaim = new Map<string, { id: string; name: string }[]>();
  for (const m of active) {
    for (const c of m.claims) {
      const list = byClaim.get(c) ?? [];
      list.push({ id: m.id, name: m.name });
      byClaim.set(c, list);
    }
  }
  return [...byClaim.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([claim, list]) => ({ claim, mods: list }));
}

/** 这个 MOD 吃多少 token：提示词正文 + 标题与包裹它的标签 */
export function modTokens(mod: ModEntry, vars: Record<string, string | number> = {}): number {
  const text = renderModPrompt(mod, vars);
  if (!text.trim()) return 0;
  return estimateTokens(`【写作模块 · ${mod.name}】\n${text.trim()}`);
}

export interface ModEffects {
  /** 拼在作品级前置词之后 */
  prefix: string;
  /** 拼在作品级后置词之后：越靠近生成点权重越高，所以 MOD 的排在后面 */
  suffix: string;
  pov?: string;
  temperature?: number;
  topP?: number;
}

/**
 * MOD 带来的配置效果，按栈顺序合并。
 *
 * 前置词/后置词是**拼接**（多条规矩可以并存），pov 与采样参数是**覆盖**（只能有一个值）。
 * 冲突检测管的是"声明了同一个 claim"，这里管的是"实际值"。
 */
export function modEffects(active: ModEntry[]): ModEffects {
  const prefixes: string[] = [];
  const suffixes: string[] = [];
  let pov: string | undefined;
  let temperature: number | undefined;
  let topP: number | undefined;

  for (const m of active) {
    const p: ModPresets = m.presets ?? {};
    if (p.prefix?.trim()) prefixes.push(p.prefix.trim());
    if (p.suffix?.trim()) suffixes.push(p.suffix.trim());
    if (p.pov?.trim()) pov = p.pov.trim();
    if (typeof p.temperature === 'number') temperature = p.temperature;
    if (typeof p.topP === 'number') topP = p.topP;
  }

  return { prefix: prefixes.join('\n'), suffix: suffixes.join('\n'), pov, temperature, topP };
}

/** 参数字段校验：界面上能改的只有 value，范围仍然按声明夹住 */
export function clampParam(p: ModParam): ModParam {
  if (p.kind !== 'number') return p;
  let v = Number(p.value);
  if (!Number.isFinite(v)) v = p.min ?? 0;
  if (p.min !== undefined) v = Math.max(p.min, v);
  if (p.max !== undefined) v = Math.min(p.max, v);
  return { ...p, value: v };
}
