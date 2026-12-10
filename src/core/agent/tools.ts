/**
 * 六个工具的说明书。
 *
 * 工具不是新东西，是笔轨函数多了一个调用者（M0 写 generateScene 时就已经在写工具了）。
 * 真正到 M5 才做的是**决策层**：谁先上、失败了怎么办、什么时候算完。
 *
 * 这份表是纯数据：界面用它告诉作者"编排到底会做什么"，服务端按名字分发。
 * 两边读同一份，就不会再出现"界面上说会查设定，实际没查"这种事。
 */

import type { StepKind } from './job.js';

export type ToolName = 'lore_search' | 'draft' | 'critique' | 'memory_write' | 'timeline_check' | 'snapshot';

export interface ToolSpec {
  name: ToolName;
  title: string;
  /** 为什么非有不可 */
  why: string;
  /** 入参长什么样 */
  input: string;
  /** 没接模型时它还能做什么——不许假装能做 */
  offline: string;
}

export const AGENT_TOOLS: ToolSpec[] = [
  {
    name: 'lore_search',
    title: '查设定',
    why: '替代全量注入，长篇省下的 token 是它存在的全部理由',
    input: '这一场的概要',
    offline: '照常能查：命中判断是纯文本匹配，不花模型',
  },
  {
    name: 'draft',
    title: '写一场',
    why: '正文只走笔轨：采样可控、多候选、接缝与要点核对都在里面',
    input: '场名 + 这一场要发生什么 + 目标字数',
    offline: '走演示文本，链路与真生成完全一致',
  },
  {
    name: 'critique',
    title: '审一场',
    why: '让审校成为独立角色，不是自己检查自己',
    input: '这一场刚写出来的正文',
    offline: '只做本地检查（重复句、超长段）',
  },
  {
    name: 'memory_write',
    title: '写记忆',
    why: '边写边积累，不等全书写完再回头补',
    input: '本章各场正文 + 已有人物与未收线索',
    offline: '只更新本章摘要；状态与线索不编，没接模型就留空',
  },
  {
    name: 'timeline_check',
    title: '查时间线',
    why: '长篇最容易崩的地方：状态断档、线索逾期',
    input: '作品现有的状态 / 线索 / 摘要 / 设定',
    offline: '照常能查：体检是纯规则',
  },
  {
    name: 'snapshot',
    title: '留回退点',
    why: '编排前自动留一个回退点，写坏了整章都能退回去',
    input: '标签',
    offline: '照常能用',
  },
];

/**
 * 步骤 → 工具。
 *
 * 「拆场」和「按意见重写」是链路本身的环节，不在六工具里：
 * 拆场是决策（把一章切成几场），重写是笔轨的第二次调用。
 * 写成 null 是为了不让人以为工具表漏了两项。
 */
export const STEP_TOOL: Record<StepKind, ToolName | null> = {
  snapshot: 'snapshot',
  plan: null,
  lore_search: 'lore_search',
  draft: 'draft',
  critique: 'critique',
  revise: 'draft',
  memory_write: 'memory_write',
  timeline_check: 'timeline_check',
};

export function toolSpec(name: ToolName): ToolSpec {
  const hit = AGENT_TOOLS.find((t) => t.name === name);
  if (!hit) throw new Error(`没有这个工具：${name}`);
  return hit;
}
