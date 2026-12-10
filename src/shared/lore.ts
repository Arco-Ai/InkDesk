/**
 * 设定条目。
 *
 * 三种触发方式不是三种功能，是同一张表的三个档：
 *   always 常驻 —— 世界观铁律、人称规矩这类"不写就错"的东西
 *   key    关键词 —— 名字被提到才带（写了「林昭」才需要他的外貌档案）
 *   auto   检索 —— 命中就算，按命中数与优先级排，取前 K 条
 *
 * 为什么不用向量检索：写作时要查的是「这个人的名字」「这个地名」，
 * 关键词匹配精确且便宜；向量擅长"语义相似"，在写作场景反而会召回
 * 「气氛很压抑的段落」这种没用的东西。
 */
export type LoreKind = 'setting' | 'character' | 'place' | 'item' | 'rule';

export type LoreTrigger = 'always' | 'key' | 'auto';

export interface LoreEntry {
  id: string;
  projectId: string;
  kind: LoreKind;
  title: string;
  /** 触发词：命中任意一个就算命中；always 档不用 */
  keys: string[];
  trigger: LoreTrigger;
  body: string;
  /** 越大越靠前；auto 档排序的第二权重 */
  priority: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 本轮实际带进去的一条，以及"为什么带它" */
export interface LoreHit {
  id: string;
  title: string;
  kind: LoreKind;
  trigger: LoreTrigger;
  reason: 'always' | 'key' | 'auto';
  /** 命中了哪几个词（always 为空） */
  matchedKeys: string[];
  tokens: number;
}

/** 没带进去的，也要说清原因——不然用户只会觉得"我建的设定没生效" */
export interface LoreSkip {
  id: string;
  title: string;
  reason: 'disabled' | 'no-keys' | 'no-hit' | 'over-topk' | 'empty';
}

export const LORE_KINDS: { value: LoreKind; label: string; hint: string }[] = [
  { value: 'setting', label: '世界观', hint: '时代、地理、规则' },
  { value: 'character', label: '人物', hint: '外貌、性格、关系' },
  { value: 'place', label: '地点', hint: '场所与方位' },
  { value: 'item', label: '物件', hint: '兵器、信物、道具' },
  { value: 'rule', label: '禁例', hint: '不许出现的东西' },
];

export const LORE_TRIGGERS: { value: LoreTrigger; label: string; hint: string }[] = [
  { value: 'always', label: '常驻', hint: '每轮都带，永不被预算砍掉' },
  { value: 'key', label: '关键词', hint: '正文或概要里出现词才带' },
  { value: 'auto', label: '检索', hint: '命中即算，按命中数与优先级取前几条' },
];

export const LORE_KIND_LABEL: Record<LoreKind, string> = LORE_KINDS.reduce(
  (acc, k) => {
    acc[k.value] = k.label;
    return acc;
  },
  {} as Record<LoreKind, string>,
);

export const LORE_TRIGGER_LABEL: Record<LoreTrigger, string> = LORE_TRIGGERS.reduce(
  (acc, t) => {
    acc[t.value] = t.label;
    return acc;
  },
  {} as Record<LoreTrigger, string>,
);

export function isLoreKind(v: unknown): v is LoreKind {
  return typeof v === 'string' && LORE_KINDS.some((k) => k.value === v);
}

export function isLoreTrigger(v: unknown): v is LoreTrigger {
  return typeof v === 'string' && LORE_TRIGGERS.some((t) => t.value === v);
}

/**
 * 把关键词输入框里的东西拆成数组。
 *
 * 允许用逗号、顿号、分号、换行混着写——用户不会记得我们规定用哪个，
 * 与其给一条格式错误提示，不如都认。
 */
export function splitKeys(raw: string): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? '').split(/[,，、;；\n\r\t]+/)) {
    const k = part.trim();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}
