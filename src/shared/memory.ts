/**
 * 记忆。三种东西，三种用途，不要混成一层抽象：
 *
 *   character_states  时间线快照 —— "第 N 章他是什么状态"
 *   summaries         滚动摘要 —— 让第 50 章还记得第 3 章发生了什么
 *   threads           线索/伏笔 —— 到期就该在本章落地，否则读者会忘
 *
 * 为什么不做 L0/L1/L2/L3 那套分层：写作时真正要问的是
 * "写到这里，他是什么样""这条线该收了吗"，而不是"这条属于第几层记忆"。
 */

export interface CharacterStateSnapshot {
  id: string;
  projectId: string;
  name: string;
  /** 章序号（从 0 起）。取"<= 当前章"的最近一条 */
  chapterIdx: number;
  state: string;
  alive: boolean;
  createdAt: number;
}

export type ThreadStatus = 'open' | 'resolved' | 'dropped';

export interface StoryThread {
  id: string;
  projectId: string;
  title: string;
  detail: string;
  status: ThreadStatus;
  /** 埋在第几章 */
  openedAt: number;
  /** 打算第几章收；null = 不限期 */
  dueAt: number | null;
  resolvedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface SceneSummary {
  id: string;
  projectId: string;
  sceneId: string;
  chapterIdx: number;
  text: string;
  chars: number;
  /** local = 本地抽句；model = 模型写的 */
  source: 'local' | 'model';
  createdAt: number;
}

export const THREAD_STATUS_LABEL: Record<ThreadStatus, string> = {
  open: '未收',
  resolved: '已收',
  dropped: '废弃',
};

export function isThreadStatus(v: unknown): v is ThreadStatus {
  return v === 'open' || v === 'resolved' || v === 'dropped';
}
