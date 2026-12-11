import type { Beat, Block, Chapter, Project, ProjectCard, Scene, Strength, Turn } from '../shared/types.js';
import type { LoreEntry } from '../shared/lore.js';
import type { CharacterStateSnapshot, SceneSummary, StoryThread } from '../shared/memory.js';
import type { CharacterState } from '../shared/types.js';
import type { HealthIssue } from '../core/health/check.js';
import type { DiffSummary, SnapshotData } from '../core/archive/snapshot.js';
import type { ModConflict } from '../core/mods/stack.js';
import type { ModEntry, ModInput, ModPackage } from '../shared/mods.js';
import type { ProjectPackage } from '../shared/package.js';
import type { ReviewIssue } from '../core/rewrite/review.js';
import type { AgentJob, JobProgress, JobSummary } from '../core/agent/job.js';
import type { StyleProfile } from '../core/style/profile.js';

/** 存储位置：库在哪、为什么在那、能不能改 */
export interface DataDirPayload {
  dataDir: string;
  /** 默认位置（指针文件摆在这儿，永远不动） */
  home: string;
  source: 'env' | 'pointer' | 'default';
  /** 环境变量指定的：界面上改不动，改了也不生效 */
  locked: boolean;
  pointer: { version: number; dataDir: string; previous: string | null; changedAt: string } | null;
  warning: string | null;
  /** 改完了还没重启：引擎手里攥着的还是旧库 */
  pending: { dataDir: string; previous: string; mode: 'copy' | 'point' } | null;
  restartable: boolean;
}

/** 目标目录探测结果：copy=复制过去，point=指向已有的库，blocked=不能这么改 */
export interface DataDirTarget {
  path: string;
  exists: boolean;
  mode: 'copy' | 'point' | 'blocked';
  reason: string;
  hasLibrary: boolean;
  projects: number | null;
  userVersion: number | null;
  bytes: number;
  free: number | null;
  sameAsCurrent: boolean;
}

export interface DataDirChange {
  dataDir: string;
  previous: string;
  mode: 'copy' | 'point';
  bytes: number;
  files: number;
  projects: number;
}

/** 学文风：统计结果 + 已经拼好的提示词（界面上还能改） */export interface StylePayload {
  profile: StyleProfile;
  prompt: string;
  summary: string;
  scenes: number;
}

/** 改写提案：before 是选中的原句，after 是新句。接受之前正文不动 */
export interface RewriteProposal {
  blockId: string;
  action: string;
  before: string;
  after: string;
  by: 'model' | 'local';
  note: string;
  changed: boolean;
}

export interface ReviewPayload {
  issues: ReviewIssue[];
  by: 'model' | 'local';
  note: string;
  blocks: number;
}

/** 列表里的 MOD 多了三样"这一场算出来的"东西：是否生效、吃多少 token、有没有没替换的变量 */
export interface ModView extends ModEntry {
  active: boolean;
  tokens: number;
  unresolved: string[];
}

export interface ModsPayload {
  mods: ModView[];
  conflicts: ModConflict[];
  tokens: number;
  /** 没传 sceneId 时是"整本书视角"：带作用域的条目一律不生效 */
  scoped: boolean;
}

/** 同台的一个候选：正文已经落库但被标成丢弃，等作者挑 */
export interface CastCandidate {
  name: string;
  persona: string;
  turnId: string;
  blockId: string;
  chars: number;
  error: string;
  text: string;
}

/** 任务队列里的一条：任务本体 + 界面要的三样算好的东西 */
export interface AgentJobView extends AgentJob {
  progress: JobProgress;
  summary: JobSummary;
  /** 跑着但 15 秒没动过：界面要提示，而不是让人干等 */
  stalled: boolean;
}

export interface SnapshotMeta {
  id: string;
  projectId: string;
  label: string;
  reason: string;
  chars: number;
  blocks: number;
  createdAt: number;
}
import type { TurnEvent } from '../shared/events.js';
import type { SettingSpec } from '../shared/settings.js';
import type { ProviderPublic } from '../shared/providers.js';

export interface TreeChapter extends Chapter {
  scenes: (Scene & { chars: number })[];
}

/** 导入资料。目录里只给元信息，点开某一份才拿全文 */
export interface ReferenceMeta {
  id: string;
  projectId: string;
  name: string;
  kind: 'outline' | 'previous' | 'reference';
  chars: number;
  createdAt: number;
}
export interface ReferenceDoc extends ReferenceMeta {
  text: string;
}

export interface ScenePayload {
  scene: Scene;
  blocks: Block[];
  turns: (Turn & { beats: (Beat & { turnId: string })[] })[];
}

/** 设定条目的写入口。keys 传数组；栏里是逗号混写也没关系，服务端会拆 */
export interface LorePayload {
  kind?: string;
  title?: string;
  keys?: string[];
  trigger?: string;
  body?: string;
  priority?: number;
  enabled?: boolean;
}

/** 记忆一次性拿全：界面一屏要同时看角色状态、线索、摘要 */
export interface MemoryPayload {
  chapterIdx: number;
  states: CharacterStateSnapshot[];
  threads: StoryThread[];
  summaries: SceneSummary[];
  current: { characters: CharacterState[]; digest: string; threads: string[] };
}

export interface SettingsPayload {
  values: Record<string, unknown>;
  source: Record<string, string>;
  issues: string[];
  overrides: Record<string, string[]>;
}

export interface PipelinePayload {
  segments: { key: string; label: string; text: string; tokens: number; where: string; locked: boolean; enabled: boolean }[];
  inputTokens: number;
  outputReserve: number;
  contextWindow: number;
  degradeLevel: number;
  dropped: string[];
  warnings: string[];
  fits: boolean;
  system: string;
  user: string;
}

export interface ProvidersPayload {
  providers: ProviderPublic[];
  activeId: string;
  model: string;
  demo: boolean;
  issues: string[];
  /** 密钥文件的状态：加密 / 明文 / 解不开（用错形态打开了一座加密过的库） */
  secrets?: 'none' | 'plain' | 'encrypted' | 'locked';
}

/**
 * 解锁令牌：解一次锁，这本书两小时内不用再输口令。
 *
 * 只放在内存里，页面一刷新就没了——这是有意的。锁不是加密，
 * 它的作用是「别人坐下来点不开」，而刷新后重新输一次口令正是这个意思。
 */
const unlockTokens = new Map<string, string>();

/**
 * 当前打开的是哪本书。
 *
 * 服务端改成"默认上锁"之后，**每一条**碰到内容的请求都要带令牌。
 * 而 api 里有四十来个方法只拿到 sceneId / chapterId / blockId / turnId，
 * 压根不知道项目 id——让它们各自去参数里补一遍，漏一个就是"解锁了还是 423"。
 *
 * 写作台同一时刻只开一本书，所以记一个"当前作品"就够了：
 * `req()` 默认按它带令牌，显式传了 projectId 的仍然以显式的为准。
 */
let activeProjectId = '';
export const setActiveProject = (projectId: string): void => {
  activeProjectId = projectId;
};

const unlockHeaders = (projectId?: string): Record<string, string> => {
  const t = unlockTokens.get(projectId || activeProjectId);
  return t ? { 'x-unlock': t } : {};
};

export const hasUnlock = (projectId: string): boolean => unlockTokens.has(projectId);

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...unlockHeaders(), ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* 导出的纯文本走的是别的路子，这里不该出现 */
  }
  if (!res.ok) {
    const msg = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : text;
    throw new Error(msg || `请求失败（${res.status}）`);
  }
  return body as T;
}

export const api = {
  bootstrap: () =>
    req<{
      projects: ProjectCard[];
      hasKey: boolean;
      provider: { id: string; name: string; model: string } | null;
      settingsSpec: SettingSpec[];
      dataDir: string;
    }>('/api/bootstrap'),
  tree: (projectId: string) =>
    req<{ project: Project; chapters: TreeChapter[] }>(`/api/projects/${projectId}/tree`, {
      headers: unlockHeaders(projectId),
    }),
  createProject: (title: string) =>
    req<{ project: Project; scene: Scene }>('/api/projects', { method: 'POST', body: JSON.stringify({ title }) }),

  /* ------------------------------ 存储位置 ------------------------------ */
  dataDir: () => req<DataDirPayload>('/api/data-dir'),
  inspectDataDir: (target: string) =>
    req<{ info: DataDirTarget; busy: boolean }>('/api/data-dir/inspect', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),
  changeDataDir: (target: string, mode: 'copy' | 'point') =>
    req<{ result: DataDirChange } & DataDirPayload>('/api/data-dir', {
      method: 'POST',
      body: JSON.stringify({ target, mode }),
    }),
  restartApp: () => req<{ ok: boolean }>('/api/restart', { method: 'POST' }),
  deleteProject: (projectId: string) =>
    req(`/api/projects/${projectId}`, { method: 'DELETE', headers: unlockHeaders(projectId) }),

  /* ------------------------------- 设定库 ------------------------------- */
  // 设定读的是正文的"世界"，锁着也要令牌——否则锁一本书，设定库照样能翻
  lore: (projectId: string) =>
    req<{ entries: LoreEntry[] }>(`/api/projects/${projectId}/lore`, {
      headers: unlockHeaders(projectId),
    }),
  createLore: (projectId: string, body: LorePayload) =>
    req<{ entry: LoreEntry }>(`/api/projects/${projectId}/lore`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  updateLore: (id: string, body: LorePayload) =>
    req<{ entry: LoreEntry }>(`/api/lore/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLore: (id: string) => req<{ ok: boolean }>(`/api/lore/${id}`, { method: 'DELETE' }),

  /* ------------------------------- 导入资料 ------------------------------- */
  references: (projectId: string) =>
    req<{ docs: ReferenceMeta[] }>(`/api/projects/${projectId}/references`, {
      headers: unlockHeaders(projectId),
    }),
  reference: (id: string) => req<{ doc: ReferenceDoc }>(`/api/references/${id}`),
  importReference: (
    projectId: string,
    body: { name: string; kind: 'outline' | 'previous' | 'reference'; b64: string },
  ) =>
    req<{ doc: ReferenceDoc }>(`/api/projects/${projectId}/references`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  deleteReference: (id: string) => req<{ ok: boolean }>(`/api/references/${id}`, { method: 'DELETE' }),

  /** 块内局部改/删：框选 [start,end) 替换成 replacement（删就传空串） */
  spliceBlock: (blockId: string, start: number, end: number, replacement: string) =>
    req<{ ok: boolean; text: string }>(`/api/blocks/${blockId}/splice`, {
      method: 'PATCH',
      body: JSON.stringify({ start, end, replacement }),
    }),
  /** 把资料切段写进场景正文，pos: start | end | after:<blockId> */
  injectReference: (id: string, body: { sceneId: string; pos: string }) =>
    req<{ blocks: Block[]; chars: number }>(`/api/references/${id}/inject`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /* -------------------------------- 记忆 -------------------------------- */
  memory: (projectId: string, sceneId?: string | null) =>
    req<MemoryPayload>(`/api/projects/${projectId}/memory${sceneId ? `?sceneId=${sceneId}` : ''}`, {
      headers: unlockHeaders(projectId),
    }),
  addState: (projectId: string, body: { sceneId: string; name: string; state: string; alive: boolean }) =>
    req<{ state: CharacterStateSnapshot }>(`/api/projects/${projectId}/states`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  delState: (id: string) => req<{ ok: boolean }>(`/api/states/${id}`, { method: 'DELETE' }),
  addThread: (
    projectId: string,
    body: { sceneId: string; title: string; detail: string; dueAt: number | null },
  ) =>
    req<{ thread: StoryThread }>(`/api/projects/${projectId}/threads`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  updateThread: (id: string, body: { status?: string; sceneId?: string; dueAt?: number | null }) =>
    req<{ thread: StoryThread }>(`/api/threads/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  delThread: (id: string) => req<{ ok: boolean }>(`/api/threads/${id}`, { method: 'DELETE' }),
  recomputeSummary: (sceneId: string) =>
    req<{ summary: SceneSummary }>(`/api/scenes/${sceneId}/summary`, { method: 'POST', body: '{}' }),

  /* ------------------------- 划词改写 / 审稿修稿 ------------------------- */
  rewrite: (body: { projectId: string; blockId: string; action: string; text: string; hint?: string }) =>
    req<{ proposal: RewriteProposal }>('/api/rewrite', { method: 'POST', body: JSON.stringify(body) }),
  applyRewrite: (blockId: string, body: { before: string; after: string }) =>
    req<{ block: Block; versionId: string }>(`/api/blocks/${blockId}/apply-rewrite`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reviewChapter: (chapterId: string) =>
    req<ReviewPayload>(`/api/chapters/${chapterId}/review`, { method: 'POST', body: '{}' }),

  /* --------------------------- .inkdesk 分享包 --------------------------- */
  exportPackage: (projectId: string) =>
    req<{ package: ProjectPackage; name: string }>(`/api/projects/${projectId}/package`, {
      headers: unlockHeaders(projectId),
    }),
  importPackage: (pkg: ProjectPackage) =>
    req<{ project: Project }>('/api/projects/import', {
      method: 'POST',
      body: JSON.stringify({ package: pkg }),
    }),

  /* ------------------------------ MOD 栈（M4） ------------------------------ */
  mods: (projectId: string, sceneId?: string | null) =>
    req<ModsPayload>(`/api/projects/${projectId}/mods${sceneId ? `?sceneId=${sceneId}` : ''}`, {
      headers: unlockHeaders(projectId),
    }),
  createMod: (projectId: string, body: ModInput) =>
    req<{ mod: ModEntry }>(`/api/projects/${projectId}/mods`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  saveModFromConfig: (projectId: string, body: { name: string; desc?: string; includeLore?: boolean }) =>
    req<{ mod: ModEntry }>(`/api/projects/${projectId}/mods/from-config`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  importMod: (projectId: string, pkg: ModPackage) =>
    req<{ mod: ModEntry }>(`/api/projects/${projectId}/mods/import`, {
      method: 'POST',
      body: JSON.stringify({ package: pkg }),
      headers: unlockHeaders(projectId),
    }),
  updateMod: (id: string, body: ModInput) =>
    req<{ mod: ModEntry }>(`/api/mods/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMod: (id: string) => req<{ ok: boolean }>(`/api/mods/${id}`, { method: 'DELETE' }),
  moveMod: (id: string, dir: 'up' | 'down') =>
    req<{ mod: ModEntry }>(`/api/mods/${id}/move`, { method: 'POST', body: JSON.stringify({ dir }) }),
  exportMod: (id: string) =>
    req<{ package: ModPackage; name: string }>(`/api/mods/${id}/export`),

  /* ------------------------------ 存档（M3） ------------------------------ */
  snapshots: (projectId: string) =>
    req<{ snapshots: SnapshotMeta[] }>(`/api/projects/${projectId}/snapshots`, {
      headers: unlockHeaders(projectId),
    }),
  createSnapshot: (projectId: string, label?: string) =>
    req<{ snapshot: SnapshotMeta }>(`/api/projects/${projectId}/snapshots`, {
      method: 'POST',
      body: JSON.stringify({ label }),
      headers: unlockHeaders(projectId),
    }),
  snapshotDiff: (id: string) =>
    req<{ diff: DiffSummary; snapshot: SnapshotMeta }>(`/api/snapshots/${id}/diff`),
  restoreSnapshot: (id: string) =>
    req<{ restored: number; removed: number; created: number; safetySnapshotId: string }>(
      `/api/snapshots/${id}/restore`,
      { method: 'POST', body: '{}' },
    ),
  deleteSnapshot: (id: string) => req<{ ok: boolean }>(`/api/snapshots/${id}`, { method: 'DELETE' }),

  /* ------------------------------ 回收站 ------------------------------ */
  trash: () => req<{ projects: (ProjectCard & { deletedAt: number })[] }>('/api/trash'),
  restoreTrash: (id: string) => req<{ project: Project }>(`/api/trash/${id}/restore`, { method: 'POST', body: '{}' }),
  /**
   * 彻底删除。
   *
   * 上锁的书要口令：DELETE 也可以带请求体，把口令放在 body 里而不是 URL 里——
   * URL 会进日志、进历史记录，口令不该走那条路。
   */
  purgeTrash: (id: string, password?: string) =>
    req<{ ok: boolean }>(`/api/trash/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ password: password ?? '' }),
    }),
  storage: () => req<{ dirs: { name: string; bytes: number }[]; total: number }>('/api/storage'),

  /* ------------------------------ 拆场（M2.5） ------------------------------ */
  planChapter: (chapterId: string, body: { brief: string; count: number; wordsPerScene: number }) =>
    req<{ items: { title: string; brief: string }[]; by: 'model' | 'fallback'; note?: string }>(
      `/api/chapters/${chapterId}/plan`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  applyPlan: (chapterId: string, body: { items: { title: string; brief: string }[]; targetWords: number }) =>
    req<{ scenes: { sceneId: string; turnId: string; title: string | null; brief: string }[] }>(
      `/api/chapters/${chapterId}/plan/apply`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  /* -------------------------------- 体检 -------------------------------- */
  health: (projectId: string, sceneId?: string | null) =>
    req<{ issues: HealthIssue[]; chapterIdx: number }>(
      `/api/projects/${projectId}/health${sceneId ? `?sceneId=${sceneId}` : ''}`,
      { headers: unlockHeaders(projectId) },
    ),
  lockProject: (projectId: string, password: string, current?: string) =>
    req<{ project: Project }>(`/api/projects/${projectId}/lock`, {
      method: 'POST',
      body: JSON.stringify({ password, current }),
    }),
  openLock: (projectId: string, password: string) =>
    req<{ token: string | null; locked: boolean }>(`/api/projects/${projectId}/unlock`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }).then((r) => {
      if (r.token) unlockTokens.set(projectId, r.token);
      return r;
    }),
  removeLock: (projectId: string, password: string) =>
    req<{ project: Project }>(`/api/projects/${projectId}/lock`, {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    }).then((r) => {
      unlockTokens.delete(projectId);
      return r;
    }),
  /**
   * 导出走 fetch + blob，不用 window.open。
   * 桌面版里 window.open 会被壳子拦下转给系统浏览器，而引擎端口是随机的，
   * 转出去就是一个打不开的地址——表现同样是"点了没反应"。
   */
  exportProject: async (
    projectId: string,
    fmt: 'md' | 'txt' | 'epub',
    extra: { indent?: boolean; template?: string; author?: string; sceneHeadings?: boolean } = {},
  ): Promise<{ blob: Blob; name: string }> => {
    const q = new URLSearchParams({ format: fmt });
    if (extra.indent) q.set('indent', '1');
    if (extra.template) q.set('template', extra.template);
    if (extra.author) q.set('author', extra.author);
    if (extra.sceneHeadings) q.set('scenes', '1');
    const res = await fetch(`/api/projects/${projectId}/export?${q.toString()}`, {
      headers: unlockHeaders(projectId),
    });
    if (!res.ok) {
      let msg = `导出失败（${res.status}）`;
      try {
        const body = JSON.parse(await res.text()) as { error?: string };
        if (body.error) msg = body.error;
      } catch {
        /* 非 JSON 就保留状态码 */
      }
      throw new Error(msg);
    }
    const cd = res.headers.get('content-disposition') ?? '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    return { blob: await res.blob(), name: m ? decodeURIComponent(m[1]) : `未命名.${fmt}` };
  },
  /* ------------------------------ 批量改写 ------------------------------ */

  batchRewrite: (chapterId: string, body: { action: string; sceneId?: string; limit?: number }) =>
    req<{ proposals: RewriteProposal[]; skipped: number; by: 'model' | 'local' }>(
      `/api/chapters/${chapterId}/batch-rewrite`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  /* ---------------------------- 多角色同台 ---------------------------- */

  castScene: (
    projectId: string,
    sceneId: string,
    body: { brief: string; targetWords: number; cast: { name: string; persona: string }[] },
  ) =>
    req<{ candidates: CastCandidate[]; demo: boolean }>(`/api/scenes/${sceneId}/cast`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  pickCast: (projectId: string, sceneId: string, body: { blockIds: string[]; keep: string | null }) =>
    req<{ ok: boolean; kept: string | null }>(`/api/scenes/${sceneId}/cast/pick`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),

  /* ------------------------------ 风格学习 ------------------------------ */

  style: (projectId: string) =>
    req<StylePayload>(`/api/projects/${projectId}/style`, { headers: unlockHeaders(projectId) }),

  /* -------------------------------- 编排 -------------------------------- */

  agentJobs: (projectId: string) =>
    req<{ jobs: AgentJobView[] }>(`/api/projects/${projectId}/agent/jobs`, { headers: unlockHeaders(projectId) }),
  createAgentJob: (
    projectId: string,
    body: { chapterId: string; brief: string; targetWords?: number; count?: number; budget?: number; autoFix?: boolean },
  ) =>
    req<{ job: AgentJobView }>(`/api/projects/${projectId}/agent/jobs`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: unlockHeaders(projectId),
    }),
  agentJob: (projectId: string, jobId: string) =>
    req<{ job: AgentJobView }>(`/api/agent/jobs/${jobId}`, { headers: unlockHeaders(projectId) }),
  cancelAgentJob: (projectId: string, jobId: string) =>
    req<{ job: AgentJobView }>(`/api/agent/jobs/${jobId}/cancel`, { method: 'POST', headers: unlockHeaders(projectId) }),
  resumeAgentJob: (projectId: string, jobId: string) =>
    req<{ job: AgentJobView }>(`/api/agent/jobs/${jobId}/resume`, { method: 'POST', headers: unlockHeaders(projectId) }),
  /** 终审通过：这次写出来的轮次全部标成接受 */
  acceptAgentJob: (projectId: string, jobId: string) =>
    req<{ ok: boolean; accepted: number }>(`/api/agent/jobs/${jobId}/accept`, {
      method: 'POST',
      headers: unlockHeaders(projectId),
    }),
  /** 终审不通过：整章退回到编排前 */
  rejectAgentJob: (projectId: string, jobId: string) =>
    req<{ ok: boolean; scenes: number; restored: number; removed: number; created: number }>(
      `/api/agent/jobs/${jobId}/reject`,
      { method: 'POST', headers: unlockHeaders(projectId) },
    ),
  agentJobDiff: (projectId: string, jobId: string) =>
    req<{ diff: DiffSummary }>(`/api/agent/jobs/${jobId}/diff`, { headers: unlockHeaders(projectId) }),

  renameProject: (projectId: string, patch: { title?: string; synopsis?: string }) =>
    req<{ project: Project }>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  setFavorite: (projectId: string, favorite: boolean) =>
    req<{ project: Project }>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ favorite }) }),
  /** 传 null = 改回"按书名自动算一个" */
  setAccent: (projectId: string, accent: string | null) =>
    req<{ project: Project }>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ accent }) }),
  markOpened: (projectId: string) =>
    req<{ project: Project }>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ opened: true }) }),
  uploadCover: (projectId: string, image: Blob) =>
    req<{ project: Project }>(`/api/projects/${projectId}/cover`, {
      method: 'POST',
      // 覆盖 req() 默认的 application/json，这个接口收的是图片字节
      headers: { 'content-type': image.type || 'image/png' },
      body: image,
    }),
  removeCover: (projectId: string) =>
    req<{ project: Project }>(`/api/projects/${projectId}/cover`, { method: 'DELETE' }),
  coverUrl: (projectId: string, cover: string) =>
    `/api/projects/${projectId}/cover?v=${encodeURIComponent(cover)}`,
  addChapter: (projectId: string, title?: string) =>
    req<{ chapter: Chapter; scene: Scene }>(`/api/projects/${projectId}/chapters`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  scene: (sceneId: string) => req<ScenePayload>(`/api/scenes/${sceneId}`),
  settings: (projectId?: string) =>
    req<SettingsPayload>(`/api/settings${projectId ? `?projectId=${projectId}` : ''}`),
  saveSettings: (scope: 'app' | 'project', projectId: string, patch: Record<string, unknown>) =>
    req<SettingsPayload>('/api/settings', { method: 'POST', body: JSON.stringify({ scope, projectId, patch }) }),
  providers: (projectId?: string) =>
    req<ProvidersPayload>(`/api/providers${projectId ? `?projectId=${projectId}` : ''}`),
  createProvider: (input: {
    id: string;
    name: string;
    baseUrl: string;
    protocol: string;
    models: string[];
    apiKey?: string;
  }) =>
    req<{ provider: ProviderPublic; activated: boolean } & ProvidersPayload>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateProvider: (
    id: string,
    patch: { name?: string; baseUrl?: string; protocol?: string; models?: string[]; apiKey?: string },
  ) =>
    req<{ provider: ProviderPublic } & ProvidersPayload>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  removeProvider: (id: string) =>
    req<{ removed: string } & ProvidersPayload>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  activateProvider: (id: string, model?: string) =>
    req<ProvidersPayload>(`/api/providers/${encodeURIComponent(id)}/activate`, {
      method: 'POST',
      body: JSON.stringify({ model }),
    }),
  testModel: (input: { baseUrl: string; model: string; apiKey?: string; providerId?: string }) =>
    req<{ ok: boolean; via: string; latencyMs: number; models: string[]; message: string }>('/api/models/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  pipeline: (projectId: string, sceneId: string, turnId?: string) =>
    req<PipelinePayload>(
      `/api/pipeline?projectId=${projectId}&sceneId=${sceneId}${turnId ? `&turnId=${turnId}` : ''}`,
    ),
  createTurn: (
    sceneId: string,
    input: { projectId: string; brief: string; mode: 'brief' | 'prose'; strength: Strength; segments: 1 | 2 | 3; targetWords: number },
  ) =>
    req<{ turn: Turn; beats: Beat[]; issues: string[]; by: string; briefBlockId: string }>(`/api/scenes/${sceneId}/turn`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  saveBeats: (turnId: string, beats: { id: string; text: string; kind?: string; must?: boolean }[]) =>
    req<{ beats: Beat[] }>(`/api/turns/${turnId}/beats`, { method: 'PATCH', body: JSON.stringify({ beats }) }),
  accept: (turnId: string) => req(`/api/turns/${turnId}/accept`, { method: 'POST' }),
  discard: (turnId: string, retracted = true) =>
    req(`/api/turns/${turnId}/discard`, { method: 'POST', body: JSON.stringify({ retracted }) }),
  editBlock: (blockId: string, text: string) =>
    req(`/api/blocks/${blockId}`, { method: 'PATCH', body: JSON.stringify({ text }) }),
  /** 只删 role='note' 的注入块，AI 正文服务端会挡回 */
  deleteBlock: (blockId: string) => req<{ ok: boolean }>(`/api/blocks/${blockId}`, { method: 'DELETE' }),
  versions: (sceneId: string) => req<{ versions: { id: string; reason: string; createdAt: number; count: number }[] }>(`/api/scenes/${sceneId}/versions`),
  restore: (versionId: string) => req(`/api/versions/${versionId}/restore`, { method: 'POST' }),
  stats: (projectId: string) => req<{ stats: { chapters: number; scenes: number; chars: number; longestNarration: number } }>(`/api/projects/${projectId}/stats`),
};

/**
 * 生成：读 SSE，逐事件回调。
 *
 * 用 fetch + reader 而不是 EventSource：EventSource 只能 GET，
 * 而且一旦断线会自动重连——生成断线重连会重复写一份正文，这是不能接受的。
 */
export async function streamGenerate(
  turnId: string,
  projectId: string,
  onEvent: (e: TurnEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/turns/${turnId}/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...unlockHeaders(projectId) },
    body: JSON.stringify({ projectId }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`生成请求失败（${res.status}）`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx = buf.indexOf('\n\n');
    while (idx >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      idx = buf.indexOf('\n\n');
      const line = raw.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      try {
        onEvent(JSON.parse(data) as TurnEvent);
      } catch {
        /* 半包，忽略 */
      }
    }
  }
}
