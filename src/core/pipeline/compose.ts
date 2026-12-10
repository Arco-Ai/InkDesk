import {
  DEFAULT_CONTEXT_WINDOW,
  OUTPUT_RESERVE_RATIO,
  CHARS_PER_TOKEN,
} from '../../shared/constants.js';
import type {
  Beat,
  ComposedPrompt,
  PipelineContext,
  Segment,
  SegmentKey,
  Strength,
} from '../../shared/types.js';
import { degradeParams, shrinkText, tailChars, takeRatio } from './budget.js';
import { DEGRADE_STEPS, MAX_DEGRADE_LEVEL, SEGMENT_ORDER } from './segments.js';
import { countChars, estimateTokens } from './tokens.js';

const STRENGTH_RULE: Record<Strength, string> = {
  strict:
    '只写要点里的事。可以补措辞、过渡、标点节奏，不许增加事件、人物、地点、对话内容。',
  balanced:
    '要点必须全部落地。可以补充动作细节、环境、神态、内心与段落过渡，但不许加要点之外的情节。',
  free: '要点必须全部落地。落地之后可以自然推进一步（不超过一个动作或一句对白），但不许开启新线索。',
};

const SEGMENTS_RULE: Record<1 | 2 | 3, string> = {
  1: '只写这一段，止于最后一条要点，不要额外铺垫，不要留悬念钩子。',
  2: '写完要点后继续推一个自然发展，止于一个钩子（提出疑问，不给答案）。',
  3: '连推两拍：先落地全部要点，再推进一步，止于钩子。保持张力，不要收束。',
};

function base(ctx: PipelineContext): string {
  return [
    '你在写一部长篇小说的正文。只输出正文。',
    `视角：${ctx.pov}。`,
    '禁止：解释你在做什么、复述要求、加标题或小标题、写「好的」「以下是」、写作者按语。',
    '禁止：把作者的概要原样抄进正文。概要是任务说明，不是正文。',
    '禁止：复述前文已经写过的句子。前文是给你接的，不是给你重写的。',
  ].join('\n');
}

function mods(ctx: PipelineContext): string {
  const list = ctx.mods
    .filter((m) => m.enabled && m.text.trim())
    .sort((a, b) => a.order - b.order);
  if (list.length === 0) return '';
  return list.map((m) => `【写作模块 · ${m.name}】\n${m.text.trim()}`).join('\n\n');
}

function blueprint(ctx: PipelineContext): string {
  const b = ctx.blueprint;
  if (!b) return '';
  const lines: string[] = ['【本章蓝图】'];
  if (b.goal) lines.push(`目标：${b.goal}`);
  if (b.beats?.length) {
    lines.push('节拍：');
    b.beats.forEach((x, i) => lines.push(`${i + 1}. ${x}`));
  }
  if (b.hook) lines.push(`结尾钩子：${b.hook}`);
  return lines.length > 1 ? lines.join('\n') : '';
}

function characters(ctx: PipelineContext): string {
  if (!ctx.characters.length) return '';
  return ['【出场角色（当前章状态）】', ...ctx.characters.map((c) => `- ${c.name}：${c.state}`)].join(
    '\n',
  );
}

function lore(ctx: PipelineContext, autoRatio: number): string {
  const blocks: string[] = [];
  if (ctx.lore.always.length) blocks.push(['【设定 · 常驻】', ...ctx.lore.always].join('\n'));
  if (ctx.lore.keyed.length) blocks.push(['【设定 · 相关】', ...ctx.lore.keyed].join('\n'));
  const auto = takeRatio(ctx.lore.auto, autoRatio);
  if (auto.length) blocks.push(['【设定 · 检索】', ...auto].join('\n'));
  return blocks.join('\n\n');
}

function memory(ctx: PipelineContext, digestRatio: number): string {
  const blocks: string[] = [];
  const digest = shrinkText(ctx.memory.digest, digestRatio);
  if (digest) blocks.push(['【前情摘要】', digest].join('\n'));
  if (ctx.memory.items.length) {
    blocks.push(['【记忆 · 按章快照】', ...ctx.memory.items.map((x) => `- ${x}`)].join('\n'));
  }
  return blocks.join('\n\n');
}

function threads(ctx: PipelineContext): string {
  if (!ctx.threads.length) return '';
  return ['【本章必须处理的线索】', ...ctx.threads.map((t) => `- ${t}`)].join('\n');
}

function reference(ctx: PipelineContext): string {
  if (!ctx.reference.length) return '';
  return ['【参考资料（只借风格与事实，不借情节）】', ...ctx.reference].join('\n\n');
}

function brief(ctx: PipelineContext): string {
  const lines: string[] = ['【作者的概要】', '"""', ctx.brief.trim(), '"""', ''];
  if (ctx.beats.length) {
    lines.push('【要点清单：按顺序落地，不多不少】');
    ctx.beats.forEach((b, i) => lines.push(`${i + 1}. ${b.text}`));
    if (ctx.doneBeats && ctx.doneBeats > 0) {
      lines.push(`（前 ${ctx.doneBeats} 条已在前文写过，接着往后写，不要重复）`);
    }
  }
  return lines.join('\n');
}

function directive(ctx: PipelineContext, perCallWords: number): string {
  const lines: string[] = ['【这一轮的写法规矩】', STRENGTH_RULE[ctx.strength], SEGMENTS_RULE[ctx.segments]];
  if (ctx.alreadyWritten && ctx.alreadyWritten > 0) {
    lines.push(`已写出 ${ctx.alreadyWritten} 字，这一轮写约 ${perCallWords} 字，不要收尾。`);
    lines.push('开头必须紧接前文的最后一句，不许另起一头，不许重新描写场景。');
  } else {
    lines.push(`目标约 ${perCallWords} 字。`);
  }
  lines.push('只输出正文，不要解释。');
  return lines.join('\n');
}

interface BuildOptions {
  level: number;
  perCallWords: number;
}

function buildSegments(ctx: PipelineContext, opt: BuildOptions): Segment[] {
  const p = degradeParams(opt.level);
  const text = new Map<SegmentKey, string>();
  text.set('base', base(ctx));
  text.set('mods', mods(ctx));
  text.set('blueprint', blueprint(ctx));
  text.set('characters', characters(ctx));
  text.set('lore', lore(ctx, p.loreAutoRatio));
  text.set('memory', memory(ctx, p.digestRatio));
  text.set('threads', threads(ctx));
  text.set(
    'previous',
    p.previousChars === null ? ctx.previousText : tailChars(ctx.previousText, p.previousChars),
  );
  text.set('reference', p.keepReference ? reference(ctx) : '');
  text.set('prefix', ctx.prefix.trim());
  text.set('brief', brief(ctx));
  text.set('directive', directive(ctx, opt.perCallWords));
  text.set('suffix', ctx.suffix.trim());

  return SEGMENT_ORDER.map((spec) => {
    const t = text.get(spec.key) ?? '';
    return {
      key: spec.key,
      label: spec.label,
      text: t,
      tokens: estimateTokens(t),
      where: spec.where,
      locked: spec.locked,
      enabled: t.length > 0,
    };
  });
}

function assemble(segments: Segment[]) {
  const system = segments
    .filter((s) => s.where === 'system' && s.enabled)
    .map((s) => s.text)
    .join('\n\n');
  const user = segments
    .filter((s) => s.where === 'user' && s.enabled)
    .map((s) => s.text)
    .join('\n\n');
  const messages: ComposedPrompt['messages'] = [];
  if (system) messages.push({ role: 'system', content: system });
  if (user) messages.push({ role: 'user', content: user });
  return { system, messages };
}

export interface ComposeOptions {
  contextWindow?: number;
  /** 这一轮实际打算让模型写多少字；分段生成时是单次上限，不是总目标 */
  perCallWords?: number;
}

/**
 * 组装 prompt。
 *
 * 纯函数：输入上下文，输出 13 段 + system/messages + token 账。
 * 不读数据库、不发请求、不知道模型是谁。
 *
 * 降级在这里完成：从 0 级往上试，直到 input + output 装得下窗口。
 * 每一步降级都记进 dropped，界面靠它告诉你"这次砍了什么"。
 */
export function compose(ctx: PipelineContext, opts: ComposeOptions = {}): ComposedPrompt {
  const contextWindow = opts.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const perCallWords = opts.perCallWords ?? ctx.targetWords;
  // round 而不是直接 ceil：5000 字算出来是 3500.0000000000005，ceil 会变成 3501
  const outputReserve = Math.round((perCallWords / CHARS_PER_TOKEN) * OUTPUT_RESERVE_RATIO);

  const dropped: string[] = [];
  const warnings: string[] = [];
  let segments = buildSegments(ctx, { level: 0, perCallWords });
  let level = 0;

  for (level = 0; level <= MAX_DEGRADE_LEVEL; level++) {
    segments = buildSegments(ctx, { level, perCallWords });
    const inputTokens = segments.reduce((n, s) => n + (s.enabled ? s.tokens : 0), 0);
    if (inputTokens + outputReserve <= contextWindow) break;
    if (level < MAX_DEGRADE_LEVEL) {
      dropped.push(DEGRADE_STEPS[level].label);
    }
  }

  const inputTokens = segments.reduce((n, s) => n + (s.enabled ? s.tokens : 0), 0);
  const fits = inputTokens + outputReserve <= contextWindow;

  if (level >= 5 && !fits) {
    warnings.push('MOD 不会自动关闭。上下文仍然不够，请手动关掉不用的 MOD 或降低目标字数。');
  }
  if (!fits) {
    warnings.push(
      `超出上下文窗口约 ${inputTokens + outputReserve - contextWindow} token，这一轮会失败。`,
    );
  }

  const { system, messages } = assemble(segments);
  return {
    segments,
    system,
    messages,
    inputTokens,
    outputReserve,
    contextWindow,
    degradeLevel: level > MAX_DEGRADE_LEVEL ? MAX_DEGRADE_LEVEL : level,
    dropped,
    warnings,
    fits,
  };
}

/** 界面上那行「输出预留 / 剩余可用」的小字 */
export function budgetLine(p: ComposedPrompt): string {
  const used = p.inputTokens + p.outputReserve;
  return `输入 ${p.inputTokens} · 输出预留 ${p.outputReserve} · 共 ${used} / ${p.contextWindow}`;
}

/** 供界面判断"这一轮到底会不会被砍"，返回 token 而不是字符串方便排序 */
export function segmentShare(p: ComposedPrompt): { label: string; tokens: number; pct: number }[] {
  const total = p.inputTokens || 1;
  return p.segments
    .filter((s) => s.enabled)
    .map((s) => ({ label: s.label, tokens: s.tokens, pct: Math.round((s.tokens / total) * 100) }))
    .sort((a, b) => b.tokens - a.tokens);
}

export { countChars };
