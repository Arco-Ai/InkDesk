import type { Beat, Block, Chapter, Project, Scene, Strength, Turn } from '../shared/types.js';
import type { TurnEvent } from '../shared/events.js';
import type { SettingSpec } from '../shared/settings.js';

export interface TreeChapter extends Chapter {
  scenes: (Scene & { chars: number })[];
}

export interface ScenePayload {
  scene: Scene;
  blocks: Block[];
  turns: (Turn & { beats: (Beat & { turnId: string })[] })[];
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

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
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
    req<{ projects: (Project & { chapterCount: number })[]; hasKey: boolean; settingsSpec: SettingSpec[]; dataDir: string }>(
      '/api/bootstrap',
    ),
  tree: (projectId: string) => req<{ project: Project; chapters: TreeChapter[] }>(`/api/projects/${projectId}/tree`),
  createProject: (title: string) =>
    req<{ project: Project; scene: Scene }>('/api/projects', { method: 'POST', body: JSON.stringify({ title }) }),
  deleteProject: (projectId: string) => req(`/api/projects/${projectId}`, { method: 'DELETE' }),
  addChapter: (projectId: string, title?: string) =>
    req<{ chapter: Chapter; scene: Scene }>(`/api/projects/${projectId}/chapters`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  scene: (sceneId: string) => req<ScenePayload>(`/api/scenes/${sceneId}`),
  settings: (projectId: string) => req<SettingsPayload>(`/api/settings?projectId=${projectId}`),
  saveSettings: (scope: 'app' | 'project', projectId: string, patch: Record<string, unknown>) =>
    req<SettingsPayload>('/api/settings', { method: 'POST', body: JSON.stringify({ scope, projectId, patch }) }),
  saveKey: (apiKey: string) => req<{ hasKey: boolean }>('/api/secrets', { method: 'POST', body: JSON.stringify({ apiKey }) }),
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
    headers: { 'content-type': 'application/json' },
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
