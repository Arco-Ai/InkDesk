/**
 * MOD：写作模块。
 *
 * 一个 MOD 是「一段可以单独开关的写作规矩」，来源有三种：
 *   local   手写（manifest + prompt）
 *   config  从当前配置「存为 MOD」得到（带着前置词/后置词/参数/设定）
 *   import  别人给的单文件
 *
 * 四个必备机制都在这层数据里留了位置：作用域（scope）、有序栈（idx + enabled）、
 * 冲突声明（claims）、参数（params）。占用量不在数据里——它是算出来的。
 *
 * 纯文本，不执行代码：MOD 只是一段提示词加几张表，没有任何"运行"能力。
 */

/** 冲突检测靠它：两个 MOD 声明同一个 claim 就是打架 */
export const MOD_CLAIMS: { value: string; label: string; hint: string }[] = [
  { value: 'pov', label: '人称视角', hint: '第一人称 / 第三人称这类硬规矩，两个 MOD 说了不算' },
  { value: 'tense', label: '时态', hint: '过去时 / 现在时' },
  { value: 'tone', label: '语气', hint: '冷、暖、戏谑' },
  { value: 'style', label: '文风', hint: '短句、白描、繁复' },
  { value: 'pacing', label: '节奏', hint: '慢推、快切、留白' },
  { value: 'taboo', label: '禁例', hint: '不许出现的东西' },
  { value: 'format', label: '排版', hint: '分段、对话格式' },
];

export function claimLabel(claim: string): string {
  return MOD_CLAIMS.find((c) => c.value === claim)?.label ?? claim;
}

export interface ModParam {
  key: string;
  label: string;
  kind: 'number' | 'text';
  value: number | string;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
}

/** 「存为 MOD」时带走的配置。启用时按栈顺序合并：前置/后置拼接，其余后者覆盖 */
export interface ModPresets {
  prefix?: string;
  suffix?: string;
  pov?: string;
  temperature?: number;
  topP?: number;
}

/** 随 MOD 一起走的设定条目：MOD 启用且在作用域内才参与匹配 */
export interface ModLoreItem {
  kind: string;
  title: string;
  keys: string[];
  trigger: string;
  body: string;
  priority: number;
  enabled: boolean;
}

/** 作用域：写了哪一级就只对哪一级生效，三级都写就是"这一场" */
export interface ModScope {
  volumeId?: string;
  chapterId?: string;
  sceneId?: string;
}

export interface ModEntry {
  id: string;
  projectId: string;
  name: string;
  desc: string;
  /** 提示词正文，支持 {{参数key}} 与 {{pov}} {{title}} {{chapter}} */
  prompt: string;
  claims: string[];
  params: ModParam[];
  presets: ModPresets;
  lore: ModLoreItem[];
  scope: ModScope;
  /** 栈顺序，小的在前 */
  idx: number;
  enabled: boolean;
  source: 'local' | 'config' | 'import';
  createdAt: number;
  updatedAt: number;
}

/** 写入口：字段全可选，缺省即「没动」 */
export interface ModInput {
  name?: string;
  desc?: string;
  prompt?: string;
  claims?: string[];
  params?: ModParam[];
  presets?: ModPresets;
  lore?: ModLoreItem[];
  scope?: ModScope;
  idx?: number;
  enabled?: boolean;
  source?: ModEntry['source'];
}

/** 单文件分享的形状：给人和机器看的同一份 */
export interface ModPackage {
  format: 'inkdesk-mod';
  version: 1;
  name: string;
  desc: string;
  prompt: string;
  claims: string[];
  params: ModParam[];
  presets: ModPresets;
  lore: ModLoreItem[];
}

export function isModPackage(v: unknown): v is ModPackage {
  if (!v || typeof v !== 'object') return false;
  const p = v as Partial<ModPackage>;
  return p.format === 'inkdesk-mod' && typeof p.name === 'string' && typeof p.prompt === 'string';
}
