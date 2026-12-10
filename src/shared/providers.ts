/**
 * 模型提供商的形状、校验与预设。
 *
 * 为什么把校验放共享层：创建表单要在打字时就报「ID 只能小写字母开头」，
 * 服务端也要在落库前再挡一次。两处各写一份规则，迟早会不一致——
 * 界面放过了、服务端拒了，用户看到的是"点了没反应"。
 */

/** 目前只有 OpenAI 兼容协议真的能打通；其余两项在表单里显式标「暂不支持」 */
export const PROTOCOLS = [
  { id: 'openai', label: 'OpenAI Chat Completions', supported: true },
  { id: 'anthropic', label: 'Anthropic Messages', supported: false },
  { id: 'gemini', label: 'Gemini generateContent', supported: false },
] as const;

export type ProtocolId = (typeof PROTOCOLS)[number]['id'];

export const DEFAULT_PROTOCOL: ProtocolId = 'openai';

export interface ProviderRecord {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  /** 模型目录：只是给界面列选项用，目录外的 ID 照样可以直发 */
  models: string[];
  /** 内置的那一个不可删除——删到零个，model.provider 就没处可指了 */
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderPublic extends ProviderRecord {
  /** 有 Key（或端点根本不需要 Key） */
  hasKey: boolean;
  /** 本机地址（Ollama 之类）不需要 Key，不算"没配好" */
  needsKey: boolean;
  /** 就是 model.provider 指向的那一个 */
  active: boolean;
  /** 已存 Key 的尾巴，给用户一个"是不是这个"的确认，不泄露全文 */
  keyHint: string | null;
}

/** 小写字母开头，后面允许小写字母 / 数字 / 下划线 / 连字符 */
const ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;

export const RESERVED_IDS = new Set(['all', 'default', 'none', 'active']);

export function checkProviderId(raw: string): { ok: boolean; id: string; why?: string } {
  const id = raw.trim().toLowerCase();
  if (!id) return { ok: false, id, why: 'ID 不能为空' };
  if (!ID_RE.test(id)) {
    return { ok: false, id, why: '只能用小写字母、数字、下划线、连字符，且以小写字母开头（最长 40 位）' };
  }
  if (RESERVED_IDS.has(id)) return { ok: false, id, why: `${id} 是保留名，换一个` };
  return { ok: true, id };
}

export function normalizeBaseUrl(raw: string): { ok: boolean; url: string; why?: string } {
  // 末尾斜杠会让拼接出 //chat/completions，有的网关直接 404
  const url = raw.trim().replace(/\/+$/, '');
  if (!url) return { ok: false, url, why: '接口地址不能为空' };
  if (!/^https?:\/\//i.test(url)) return { ok: false, url, why: '要以 http:// 或 https:// 开头' };
  if (/\/chat\/completions$/i.test(url)) {
    return { ok: false, url, why: '不要带 /chat/completions，只填到 /v1 这一层' };
  }
  try {
    new URL(url);
  } catch {
    return { ok: false, url, why: '这不是一个合法的地址' };
  }
  return { ok: true, url };
}

/** 本机 / 局域端点不需要 Key：把"没 Key"显示成红色会让人白折腾 */
export function needsKeyFor(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return !(
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host === '::1' ||
      host.endsWith('.local') ||
      /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)
    );
  } catch {
    return true;
  }
}

export function cleanModels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  for (const m of raw) {
    const s = String(m ?? '').trim();
    if (!s || s.length > 120) continue;
    seen.add(s);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** 添加表单里的「第三方」标签页：只是预填，不是账号登录 */
export const PRESETS: readonly {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  where: string;
}[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', where: 'platform.deepseek.com' },
  { id: 'moonshot', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-32k', where: 'platform.moonshot.cn' },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-plus', where: 'open.bigmodel.cn' },
  { id: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', where: 'DashScope 控制台' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', where: 'platform.openai.com' },
  { id: 'ollama', name: '本地 Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:14b', where: '不用 Key' },
];

/** 品牌色：列表里的小圆点用它，比全灰底更容易一眼认出是谁 */
export const PROVIDER_TINT: Record<string, string> = {
  deepseek: '#4d6bfe',
  moonshot: '#111827',
  zhipu: '#3859ff',
  dashscope: '#615ced',
  openai: '#10a37f',
  ollama: '#6b7280',
};
