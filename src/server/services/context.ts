import type { Db } from '../db/index.js';
import * as repo from '../db/repo.js';
import { readComposeSettings, resolveSettings, type ComposeSettings } from '../../shared/settings.js';
import type { PipelineContext, Turn } from '../../shared/types.js';
import { seamTail } from '../../core/generate/stitch.js';
import { matchLore, matchSource } from '../../core/lore/match.js';
import { pickDigest, pickStates, pickThreads } from '../../core/memory/pick.js';
import { activeMods, detectConflicts, modEffects, modTokens, toFragments } from '../../core/mods/stack.js';
import { isLoreKind, isLoreTrigger, type LoreEntry } from '../../shared/lore.js';

export interface BuiltContext {
  ctx: PipelineContext;
  settings: ComposeSettings;
  /** 上一次生成到哪了：界面上的"上一段结尾"和 prompt 的 ⑧ 段都用它 */
  previousText: string;
  /** 这一场实际生效的 MOD：界面上的「谁吃了 token」和冲突黄条要跟注入保持一致 */
  mods: {
    activeIds: string[];
    conflicts: { claim: string; mods: { id: string; name: string }[] }[];
    tokens: number;
  };
}

/**
 * 从库里拼出一次生成所需的上下文。
 *
 * 真实的只有 ⑤ 设定（v5）与 ⑧ 前文；记忆、线索、角色还要等 M2。
 * 接口按最终形态定：每个字段都有位置，填进去不用改调用方。
 */
export function buildContext(
  db: Db,
  input: {
    projectId: string;
    sceneId: string;
    turn: Turn;
    /** 覆盖前文：分段生成时传"这一段的接缝"，不传则取场景最后一段 */
    previousText?: string;
    /**
     * 这一次生成额外加的后置词。
     *
     * 只给「多角色同台」用：同一场让几个写法各写一版，
     * 差别就落在这一句上。它排在作品设置与 MOD 之后，不覆盖它们。
     */
    extraSuffix?: string;
  },
): BuiltContext {
  const settings = readComposeSettings(resolveSettings(repo.listSettings(db, input.projectId)));
  const project = repo.getProject(db, input.projectId);

  const scene = repo.getScene(db, input.sceneId);
  const blocks = scene ? repo.listBlocks(db, scene.id) : [];
  const prose = blocks.filter((b) => b.kind === 'prose');
  const last = prose.length ? prose[prose.length - 1].text : '';

  const previousText = input.previousText ?? seamTail(last, 600);

  // 记忆全靠"这是第几章"：状态取 <= 这一章的最近一条，摘要取 <= 这一章的最近几条，
  // 线索只取这一章到期或逾期的
  const chapterIdx = repo.chapterIdxOfScene(db, input.sceneId);
  const characters = pickStates(repo.listStates(db, input.projectId), chapterIdx);
  const digest = pickDigest(repo.listSummaries(db, input.projectId), chapterIdx);
  const threads = pickThreads(repo.listThreads(db, input.projectId), chapterIdx);

  // MOD 栈：先算出这一场生效的，再让它的设定与配置一起进上下文
  const allMods = repo.listMods(db, input.projectId);
  const position = repo.scenePosition(db, input.sceneId) ?? {
    projectId: input.projectId,
    volumeId: null,
    chapterId: null,
    sceneId: input.sceneId,
  };
  const active = activeMods(allMods, position);
  const vars = {
    pov: project?.pov ?? settings.pov,
    title: project?.title ?? '',
    chapter: chapterIdx + 1,
  };
  const fx = modEffects(active);

  const lore = matchLore(
    [...repo.listEnabledLore(db, input.projectId), ...modLoreOf(active, input.projectId)],
    {
      // 用「上一段 + 概要 + 要点」当检索面。拿全书去匹配等于所有条目都命中
      text: matchSource({
        previousText,
        brief: input.turn.input,
        beats: repo.listBeats(db, input.turn.id).map((b) => b.text),
      }),
    },
  );

  // 导入资料进「参考资料」段。整份前文可能几十万字，直接塞进去会把别的段全挤掉，
  // 所以每份只取前 8000 字——大纲/设定都在文档开头，尾部多是正文，砍掉不影响理解。
  // 降级时这一段是第一个被丢的（degradeParams.level >= 1），不会硬撑预算。
  const REFERENCE_MAX = 8000;
  const reference = repo.listReferences(db, input.projectId).map((r) => {
    const body = [...r.text].slice(0, REFERENCE_MAX).join('');
    const cut = [...r.text].length > REFERENCE_MAX ? `\n…（这份资料还有后续，已截断）` : '';
    return `【${r.name}】\n${body}${cut}`;
  });

  const ctx: PipelineContext = {
    pov: fx.pov ?? project?.pov ?? settings.pov,
    // MOD 栈：按 idx 拼，带参数；compose 里那一段负责包成「【写作模块 · 名字】」
    mods: toFragments(allMods, position, vars),
    blueprint: undefined,
    characters,
    lore: lore.bundle,
    memory: { digest, items: [] },
    threads,
    previousText,
    reference,
    // MOD 的前置词拼在作品级之后：多条规矩并存，不是覆盖
    prefix: [settings.prefix, fx.prefix].filter((x) => x && x.trim()).join('\n'),
    brief: input.turn.input,
    beats: repo.listBeats(db, input.turn.id),
    suffix: [settings.suffix, fx.suffix, input.extraSuffix].filter((x) => x && x.trim()).join('\n'),
    strength: input.turn.strength,
    segments: input.turn.segments,
    targetWords: input.turn.targetWords,
  };

  // MOD 可以推荐采样参数：栈里靠后的覆盖靠前的，都没给就用作品设置
  const effective: ComposeSettings = {
    ...settings,
    temperature: fx.temperature ?? settings.temperature,
    topP: fx.topP ?? settings.topP,
  };

  return {
    ctx,
    settings: effective,
    previousText,
    mods: {
      activeIds: active.map((m) => m.id),
      conflicts: detectConflicts(active),
      tokens: active.reduce((n, m) => n + modTokens(m, vars), 0),
    },
  };
}

/** MOD 自带的设定条目：只有启用且在作用域内的 MOD 才参与匹配 */
function modLoreOf(active: ReturnType<typeof activeMods>, projectId: string): LoreEntry[] {
  const out: LoreEntry[] = [];
  for (const m of active) {
    m.lore.forEach((x, i) => {
      if (x.enabled === false) return;
      out.push({
        // id 带 mod 前缀：命中预览里要能看出"这条是哪个 MOD 带来的"
        id: `mod:${m.id}:${i}`,
        projectId,
        kind: isLoreKind(x.kind) ? x.kind : 'setting',
        title: x.title ?? '',
        keys: Array.isArray(x.keys) ? x.keys : [],
        trigger: isLoreTrigger(x.trigger) ? x.trigger : 'auto',
        body: x.body ?? '',
        priority: Number(x.priority) || 0,
        enabled: true,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      });
    });
  }
  return out;
}

/** 作品里最后一段正文：新开一轮时，界面用它在输入框上方显示"接着写" */
export function sceneTail(db: Db, sceneId: string, chars = 400): string {
  const blocks = repo.listBlocks(db, sceneId).filter((b) => b.kind === 'prose');
  if (!blocks.length) return '';
  return seamTail(blocks.map((b) => b.text).join(''), chars);
}
