import type { SegmentKey } from '../../shared/types.js';

export interface SegmentSpec {
  key: SegmentKey;
  label: string;
  where: 'system' | 'user';
  locked: boolean;
}

/**
 * 管线固定顺序。这一段是产品契约，不许在运行期重排——
 * ① 顺序决定注意力（越靠后权重越高）
 * ② 界面上的「管线预览」按这个顺序渲染，顺序变了用户会以为送错了
 */
export const SEGMENT_ORDER: SegmentSpec[] = [
  { key: 'base', label: '基底', where: 'system', locked: true },
  { key: 'mods', label: 'MOD', where: 'system', locked: false },
  { key: 'blueprint', label: '本章蓝图', where: 'user', locked: false },
  { key: 'characters', label: '出场角色', where: 'user', locked: false },
  { key: 'lore', label: '设定', where: 'user', locked: false },
  { key: 'memory', label: '记忆', where: 'user', locked: false },
  { key: 'threads', label: '线索', where: 'user', locked: false },
  { key: 'previous', label: '前文', where: 'user', locked: false },
  { key: 'reference', label: '参考材料', where: 'user', locked: false },
  { key: 'prefix', label: '前置词', where: 'user', locked: true },
  { key: 'brief', label: '你的概要', where: 'user', locked: true },
  { key: 'directive', label: '落地指令', where: 'user', locked: true },
  { key: 'suffix', label: '后置词', where: 'user', locked: true },
];

export const SEGMENT_LABEL: Record<SegmentKey, string> = SEGMENT_ORDER.reduce(
  (acc, s) => {
    acc[s.key] = s.label;
    return acc;
  },
  {} as Record<SegmentKey, string>,
);

/**
 * 超预算时的降级顺序，固定，不许随机。
 *
 * 顺序的依据：越靠前的越是"背景知识"，砍掉之后模型还能靠上下文自己补；
 * 越靠后的越是"这次要写什么"，砍掉就等于换了任务。
 */
export const DEGRADE_STEPS = [
  { level: 1, action: 'drop-reference', label: '参考材料整段丢弃' },
  { level: 2, action: 'shrink-previous', label: '前文压到最近 1200 字' },
  { level: 3, action: 'shrink-lore-auto', label: '设定检索结果减到前 40%' },
  { level: 4, action: 'shrink-digest', label: '记忆摘要压到 60%' },
  { level: 5, action: 'warn-mods', label: 'MOD 不动，提示用户自己关' },
] as const;

export type DegradeAction = (typeof DEGRADE_STEPS)[number]['action'];

export const MAX_DEGRADE_LEVEL = 5;
