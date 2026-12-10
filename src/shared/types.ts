export type Strength = 'strict' | 'balanced' | 'free';
export type TurnMode = 'brief' | 'prose';
export type Landed = 'ok' | 'suspect' | 'unknown';

export interface Beat {
  id: string;
  idx: number;
  text: string;
  kind?: 'action' | 'dialog' | 'info' | 'emotion';
  /** 不可省略的要点：缺失时直接判 suspect，而不是 unknown */
  must?: boolean;
  landed?: Landed;
  evidenceBlockId?: string;
}

export interface Block {
  id: string;
  sceneId: string;
  idx: number;
  role: 'user' | 'ai' | 'note';
  kind: 'prose' | 'brief' | 'directive';
  text: string;
  turnId?: string;
  /** 被丢弃的候选：不删，只标记，用户随时能捞回来 */
  retracted?: boolean;
  createdAt: number;
}

export interface Project {
  id: string;
  title: string;
  synopsis: string;
  pov: string;
  genre: string | null;
  schemaVersion: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  /** 书架置顶用 */
  favorite: boolean;
  /** covers/ 下的文件名；null 表示用程序画的渐变封面 */
  cover: string | null;
  /** 上次打开的时间，只给「最近」排序用 */
  openedAt: number | null;
  /** 上着锁：不是加密，是「打开、导出、删除、换封面」都要先给口令 */
  locked: boolean;
  /** 专色 id（见 shared/accent.ts）；null 表示没挑过，按书名算一个 */
  accent: string | null;
}

/** 书架卡片：作品本身 + 一次聚合算出来的展示数 */
export interface ProjectCard extends Project {
  chapters: number;
  chars: number;
  lastEditedAt: number;
}

export interface Volume {
  id: string;
  projectId: string;
  idx: number;
  title: string | null;
}

export interface Chapter {
  id: string;
  volumeId: string;
  idx: number;
  title: string | null;
  status: 'draft' | 'final' | 'dropped';
  targetWords: number | null;
}

export interface Scene {
  id: string;
  chapterId: string;
  idx: number;
  title: string | null;
  status: 'draft' | 'final' | 'dropped';
}

export interface Turn {
  id: string;
  sceneId: string;
  idx: number;
  mode: TurnMode;
  /** 你写的原话。原话是唯一能复现那次生成的东西，要点可以重算，原话丢了就没了 */
  input: string;
  strength: Strength;
  segments: 1 | 2 | 3;
  targetWords: number;
  briefBlockId: string | null;
  model: string | null;
  params: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  cost: number | null;
  accepted: boolean;
  createdAt: number;
}

export interface Invocation {
  id: string;
  turnId: string | null;
  segmentIdx: number;
  ts: number;
  role: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  cost: number;
  latency: number;
  finishReason: string | null;
  ok: boolean;
  error: string | null;
}

export interface ModFragment {
  id: string;
  name: string;
  text: string;
  order: number;
  enabled: boolean;
}

export interface LoreBundle {
  /** 常驻条目，永不因预算被砍 */
  always: string[];
  /** 关键词命中 */
  keyed: string[];
  /** 检索召回，预算紧张时优先减 */
  auto: string[];
}

export interface MemoryBundle {
  /** 滚动摘要 */
  digest: string;
  /** 时间轴快照条目，按章取 */
  items: string[];
}

export interface CharacterState {
  name: string;
  /** 一句话状态：位置 / 身体 / 情绪 / 关系 */
  state: string;
  chapterIdx?: number;
}

export interface Blueprint {
  goal?: string;
  beats?: string[];
  hook?: string;
}

/** 一次生成所需的全部上下文。compose 只读它，不碰数据库。 */
export interface PipelineContext {
  pov: string;
  mods: ModFragment[];
  blueprint?: Blueprint;
  characters: CharacterState[];
  lore: LoreBundle;
  memory: MemoryBundle;
  threads: string[];
  /** 上一轮正文；分段生成时是"上一段尾段"，由调用方截好 */
  previousText: string;
  reference: string[];

  /** ⑩ 作品级前置词 */
  prefix: string;
  /** ⑪ 你的原话 */
  brief: string;
  beats: Beat[];
  /** ⑬ 作品级后置词 */
  suffix: string;

  strength: Strength;
  segments: 1 | 2 | 3;
  targetWords: number;

  /** 分段续写时已经写出的字数，用于告诉模型"还差多少" */
  alreadyWritten?: number;
  /** 已落地的要点数，只用于提示，不用于硬切 */
  doneBeats?: number;
}

export type SegmentKey =
  | 'base'
  | 'mods'
  | 'blueprint'
  | 'characters'
  | 'lore'
  | 'memory'
  | 'threads'
  | 'previous'
  | 'reference'
  | 'prefix'
  | 'brief'
  | 'directive'
  | 'suffix';

export interface Segment {
  key: SegmentKey;
  label: string;
  text: string;
  tokens: number;
  /** 进 system 还是进 user */
  where: 'system' | 'user';
  /** 永不降级：前置词 / 概要 / 后置词 / 基底 */
  locked: boolean;
  enabled: boolean;
}

export interface ComposedPrompt {
  segments: Segment[];
  system: string;
  messages: { role: 'system' | 'user'; content: string }[];
  inputTokens: number;
  outputReserve: number;
  contextWindow: number;
  /** 实际降到了第几级（0 = 没降） */
  degradeLevel: number;
  /** 被降级砍掉或压短的部分，给界面显示 */
  dropped: string[];
  warnings: string[];
  fits: boolean;
}
