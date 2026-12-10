import type { SnapshotData } from '../core/archive/snapshot.js';
import type { ModLoreItem, ModParam, ModPresets, ModScope } from './mods.js';

/**
 * `.inkdesk` 分享包：一部作品的全部家当，单文件。
 *
 * 用户换机器、给别人看、给自己留底，靠的都是它。所以它必须包含
 * 「正文 + 轮次与要点 + 设定 + 记忆 + MOD + 存档 + 本书设置」——
 * 少一样，导进来就是另一本书。
 *
 * 引用关系一律用**包内 id**：导出时原样带走，导入时重新映射。
 * 快照是例外——它本来就按位置定位，不存 id。
 */

export interface PackageBlock {
  id: string;
  idx: number;
  role: string;
  kind: string;
  text: string;
  turnId: string | null;
  retracted: boolean;
  createdAt: number;
}

export interface PackageBeat {
  idx: number;
  text: string;
  kind: string | null;
  must: boolean;
  landed: string;
  evidenceBlockId: string | null;
}

export interface PackageTurn {
  id: string;
  idx: number;
  mode: string;
  input: string;
  strength: string;
  segments: number;
  targetWords: number;
  briefBlockId: string | null;
  model: string | null;
  params: string | null;
  accepted: boolean;
  createdAt: number;
  beats: PackageBeat[];
}

export interface PackageScene {
  id: string;
  idx: number;
  title: string | null;
  status: string;
  blocks: PackageBlock[];
  turns: PackageTurn[];
}

export interface PackageChapter {
  id: string;
  idx: number;
  title: string | null;
  status: string;
  targetWords: number | null;
  scenes: PackageScene[];
}

export interface PackageVolume {
  id: string;
  idx: number;
  title: string | null;
  chapters: PackageChapter[];
}

export interface PackageLore {
  kind: string;
  title: string;
  keys: string[];
  trigger: string;
  body: string;
  priority: number;
  enabled: boolean;
}

export interface PackageState {
  name: string;
  chapterIdx: number;
  state: string;
  alive: boolean;
}

export interface PackageThread {
  title: string;
  detail: string;
  status: string;
  openedAt: number;
  dueAt: number | null;
  resolvedAt: number | null;
}

export interface PackageSummary {
  sceneId: string;
  chapterIdx: number;
  text: string;
  chars: number;
  source: string;
}

export interface PackageMod {
  name: string;
  desc: string;
  prompt: string;
  claims: string[];
  params: ModParam[];
  presets: ModPresets;
  lore: ModLoreItem[];
  scope: ModScope;
  idx: number;
  enabled: boolean;
  source: string;
}

export interface PackageSnapshot {
  label: string;
  reason: string;
  chars: number;
  blocks: number;
  createdAt: number;
  data: SnapshotData;
}

export interface ProjectPackage {
  format: 'inkdesk';
  version: 1;
  exportedAt: number;
  schemaVersion: number;
  project: {
    title: string;
    synopsis: string;
    pov: string;
    genre: string | null;
    favorite: boolean;
    cover: string | null;
  };
  /** 本书作用域的设置（原样 key/value） */
  settings: Record<string, unknown>;
  volumes: PackageVolume[];
  lore: PackageLore[];
  states: PackageState[];
  threads: PackageThread[];
  summaries: PackageSummary[];
  mods: PackageMod[];
  snapshots: PackageSnapshot[];
}

export function isProjectPackage(v: unknown): v is ProjectPackage {
  if (!v || typeof v !== 'object') return false;
  const p = v as Partial<ProjectPackage>;
  return p.format === 'inkdesk' && typeof p.version === 'number' && Array.isArray(p.volumes) && !!p.project;
}
