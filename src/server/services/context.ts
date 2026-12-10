import type { Db } from '../db/index.js';
import * as repo from '../db/repo.js';
import { readComposeSettings, resolveSettings, type ComposeSettings } from '../../shared/settings.js';
import type { PipelineContext, Turn } from '../../shared/types.js';
import { seamTail } from '../../core/generate/stitch.js';

export interface BuiltContext {
  ctx: PipelineContext;
  settings: ComposeSettings;
  /** 上一次生成到哪了：界面上的"上一段结尾"和 prompt 的 ⑧ 段都用它 */
  previousText: string;
}

/**
 * 从库里拼出一次生成所需的上下文。
 *
 * M0 只有 ⑤ 前文这一块是真实内容，设定 / 记忆 / 线索都要等 M1、M2——
 * 这不是偷懒，是那些表还不该存在（表在功能之前建，一定会建错）。
 * 但接口先按最终形态定：每个字段都有位置，后面填进去不用改调用方。
 */
export function buildContext(
  db: Db,
  input: {
    projectId: string;
    sceneId: string;
    turn: Turn;
    /** 覆盖前文：分段生成时传"这一段的接缝"，不传则取场景最后一段 */
    previousText?: string;
  },
): BuiltContext {
  const settings = readComposeSettings(resolveSettings(repo.listSettings(db, input.projectId)));
  const project = repo.getProject(db, input.projectId);

  const scene = repo.getScene(db, input.sceneId);
  const blocks = scene ? repo.listBlocks(db, scene.id) : [];
  const prose = blocks.filter((b) => b.kind === 'prose');
  const last = prose.length ? prose[prose.length - 1].text : '';

  const previousText = input.previousText ?? seamTail(last, 600);

  const ctx: PipelineContext = {
    pov: project?.pov ?? settings.pov,
    // MOD 是 M4 的事，这里先留空数组——管线里那一段会自然变成 disabled
    mods: [],
    blueprint: undefined,
    characters: [],
    lore: { always: [], keyed: [], auto: [] },
    memory: { digest: '', items: [] },
    threads: [],
    previousText,
    reference: [],
    prefix: settings.prefix,
    brief: input.turn.input,
    beats: repo.listBeats(db, input.turn.id),
    suffix: settings.suffix,
    strength: input.turn.strength,
    segments: input.turn.segments,
    targetWords: input.turn.targetWords,
  };

  return { ctx, settings, previousText };
}

/** 作品里最后一段正文：新开一轮时，界面用它在输入框上方显示"接着写" */
export function sceneTail(db: Db, sceneId: string, chars = 400): string {
  const blocks = repo.listBlocks(db, sceneId).filter((b) => b.kind === 'prose');
  if (!blocks.length) return '';
  return seamTail(blocks.map((b) => b.text).join(''), chars);
}
