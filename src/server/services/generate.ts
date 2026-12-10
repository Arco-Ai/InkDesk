import type { Db } from '../db/index.js';
import * as repo from '../db/repo.js';
import { compose } from '../../core/pipeline/compose.js';
import { countChars } from '../../core/pipeline/tokens.js';
import { planCalls } from '../../core/generate/plan.js';
import { looksComplete, seamTail, stitch } from '../../core/generate/stitch.js';
import { verifyBeats } from '../../core/beats/verify.js';
import { TAIL_CHARS } from '../../shared/constants.js';
import type { TurnEvent } from '../../shared/events.js';
import { buildContext } from './context.js';
import { chatOnce, ProviderError, streamChat, type Usage } from './providers.js';
import { costOf } from './cost.js';

export interface RunOpts {
  db: Db;
  projectId: string;
  sceneId: string;
  turnId: string;
  apiKey: string | null;
  /**
   * 当前提供商给出的端点。
   *
   * settings 里也有一份 baseUrl/model（M0 的遗留），但那只是兜底：
   * 提供商列表才是"用谁"的唯一真相，这里不覆盖就会出现
   * "设置里换了提供商，生成却还在打老地址"。
   */
  endpoint?: { baseUrl: string; model: string };
  /** 这次用的是哪个提供商（只用来查单价；没有就按模型名查） */
  providerId?: string;
  signal: AbortSignal;
  /** 没有 key 时用演示文本，让人能先把界面走一遍 */
  demo?: boolean;
  /** 演示模式每块之间的停顿，测试里传 0 */
  demoDelayMs?: number;
  /** 这一次额外加的后置词（多角色同台用） */
  extraSuffix?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * "大概写到第几条"的廉价判断：拿每条要点的前 4 个字去正文里找。
 *
 * 只用来给模型一句提示（"前 N 条已写过，接着往后写"），
 * 不用于任何判定——真正的核对在循环结束后由 verifyBeats 做。
 * 这里错一点没关系，那边错一点就是误报。
 */
function countRoughlyLanded(beats: { text: string }[], text: string): number {
  if (!text) return 0;
  let n = 0;
  for (const b of beats) {
    const key = Array.from(b.text.replace(/\s/g, '')).slice(0, 4).join('');
    if (key && text.includes(key)) n++;
    else break;
  }
  return n;
}

/**
 * 演示模式的假正文。
 *
 * 存在的理由很实际：没有 API Key 的时候，界面上的分段进度、接缝去重、
 * 要点核对、用量条全都走不到——而这些恰恰是最容易做错的地方。
 * 它必须和真生成走同一条链路，只换掉"文本从哪来"。
 */
function demoPass(
  beats: { text: string }[],
  targetChars: number,
  round: number,
): string {
  const env = [
    '雨从檐角淌下来，落在青石板上，声音很轻。',
    '屋里有股旧木头和香灰混在一起的气味。',
    '灯芯爆了一下，影子在墙上晃了晃。',
    '风从门缝里挤进来，把他衣袖吹得贴在腕上。',
  ];
  const paras: string[] = [];
  let n = 0;
  const push = (s: string) => {
    paras.push(s);
    n += countChars(s);
  };

  for (let i = 0; i < beats.length && n < targetChars; i++) {
    const b = beats[i].text.replace(/[。；]$/, '');
    push(`${b}。${env[(i + round) % env.length]}${env[(i + round + 1) % env.length]}他没有立刻动，像是在等一个不会来的回答。`);
  }
  let k = 0;
  while (n < targetChars && k < 60) {
    push(`${env[(k + round) % env.length]}${env[(k + round + 2) % env.length]}`);
    k++;
  }
  return paras.join('\n');
}

function usageOf(u: Usage, model: string, price: ReturnType<typeof repo.priceOf>) {
  return {
    promptTokens: u.promptTokens,
    completionTokens: u.completionTokens,
    cost: costOf(price, u),
    model,
  };
}

/**
 * 分段生成一个气泡。
 *
 * 一个气泡可以是六千字，但一次调用的产出上限和质量拐点都在一两千字，
 * 所以"气泡是展示单位，不是调用单位"——这里就是那句话的实现。
 *
 * 四条纪律（每一条都对应一个具体的坏结果）：
 * ① 每次调用都带上一段尾段，否则第二段会重新描写一遍场景
 * ② finish_reason=length 不算结束，它意味着"被截断了"
 * ③ 已落地要点数只用于提示，不用来硬切——硬切会让段落错位
 * ④ 要点核对在循环结束后算，中途算会大面积误报
 */
export async function* generateBubble(o: RunOpts): AsyncGenerator<TurnEvent> {
  const turn = repo.getTurn(o.db, o.turnId);
  if (!turn) {
    yield { t: 'error', stage: 'load', message: '这一轮不存在', retryable: false };
    return;
  }

  const priceRow = repo.priceOfModel(o.db, turn.model ?? '', o.providerId);
  const price = priceRow ?? { inputPerM: 0, outputPerM: 0, cachedInputPerM: 0, currency: 'CNY', fxRate: 1 };
  const plan = planCalls(turn.targetWords);
  const warnings: string[] = [];
  const demo = o.demo === true || !o.apiKey;
  // 没单价就别假装是 0 元：说一句，人才知道要补价格表
  if (!priceRow && !demo) {
    warnings.push(`没有「${turn.model || '这个模型'}」的单价，这一轮的费用按 0 算（不是免费，是没配价格）`);
  }

  yield { t: 'plan', calls: plan.calls, perCall: plan.perCall, targetWords: turn.targetWords };
  if (plan.unreachable) warnings.push(`目标 ${turn.targetWords} 字超过单次上限×分段数，实际最多约 ${plan.projected} 字`);
  if (plan.targetClamped) warnings.push('目标字数超出允许区间，已夹取');

  // 生成前先快照：这是"改坏了能回"的落点
  repo.snapshotScene(o.db, turn.sceneId, '生成前', turn.id);

  let acc = '';
  let written = 0;
  let totalPrompt = 0;
  let totalCompletion = 0;
  let totalCost = 0;
  let lastFinish = 'stop';
  let aborted = false;

  for (let i = 0; i < plan.calls; i++) {
    if (o.signal.aborted) {
      aborted = true;
      break;
    }
    yield { t: 'seg-start', i, total: plan.calls };

    const { ctx, settings } = buildContext(o.db, {
      projectId: o.projectId,
      sceneId: turn.sceneId,
      turn,
      extraSuffix: o.extraSuffix,
    });
    // ② 接缝：把"已经写出的最后 200 字"当上一段喂回去，而不是整篇
    const composed = compose(
      {
        ...ctx,
        previousText: written > 0 ? seamTail(acc, TAIL_CHARS) : ctx.previousText,
        alreadyWritten: written,
        doneBeats: countRoughlyLanded(ctx.beats, acc),
      },
      { contextWindow: settings.contextWindow, perCallWords: plan.perCall },
    );
    for (const w of composed.warnings) if (!warnings.includes(w)) warnings.push(w);

    const baseUrl = o.endpoint?.baseUrl || settings.baseUrl;
    const model = o.endpoint?.model || settings.model;

    let seg = '';
    const started = Date.now();
    let usage: Usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, finishReason: 'stop' };
    let callError: Error | null = null;

    if (demo) {
      const text = demoPass(repo.listBeats(o.db, turn.id), plan.perCall, i);
      const chars = Array.from(text);
      for (let base = 0; base < chars.length; base += 45) {
        if (o.signal.aborted) {
          aborted = true;
          break;
        }
        const p = chars.slice(base, base + 45).join('');
        seg += p;
        yield { t: 'delta', i, text: p };
        if (o.demoDelayMs) await sleep(o.demoDelayMs);
      }
      usage = {
        promptTokens: composed.inputTokens,
        completionTokens: Math.round(countChars(seg) / 1.6),
        cachedTokens: 0,
        finishReason: 'stop',
      };
    } else {
      try {
        for await (const chunk of streamChat({
          baseUrl,
          apiKey: o.apiKey!,
          model,
          messages: composed.messages,
          temperature: settings.temperature,
          topP: settings.topP,
          maxTokens: settings.maxOutputTokens,
          signal: o.signal,
        })) {
          if (chunk.delta) {
            seg += chunk.delta;
            yield { t: 'delta', i, text: chunk.delta };
          }
          if (chunk.usage) usage = chunk.usage;
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError') {
          aborted = true;
        } else {
          callError = e as Error;
        }
      }
    }

    const latency = Date.now() - started;
    const u = usageOf(usage, model, price);
    totalPrompt += u.promptTokens;
    totalCompletion += u.completionTokens;
    totalCost += u.cost;
    lastFinish = usage.finishReason;

    repo.recordInvocation(o.db, {
      turnId: turn.id,
      segmentIdx: i,
      ts: Date.now(),
      role: 'draft',
      model,
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      cachedTokens: usage.cachedTokens,
      cost: u.cost,
      latency,
      finishReason: usage.finishReason,
      ok: !callError,
      error: callError?.message ?? null,
    });

    const stitched = stitch(acc, seg);
    acc = stitched.text;
    written = countChars(acc);
    const segChars = countChars(seg);

    yield {
      t: 'seg-end',
      i,
      finish: usage.finishReason,
      chars: written,
      trimmed: stitched.trimmedOverlap,
      dropped: stitched.droppedSentence,
    };

    if (callError) {
      const retryable = callError instanceof ProviderError ? callError.retryable : false;
      if (written === 0) {
        yield { t: 'error', stage: `segment-${i + 1}`, message: callError.message, retryable };
        return;
      }
      warnings.push(`第 ${i + 1} 段失败：${callError.message}。已保留写出的 ${written} 字`);
      break;
    }
    if (aborted) break;

    // ③ 收束判定：写够了才算完。
    // 只判断 finishReason=stop + 句子完整是不够的——模型常在 1800 字处
    // 自然收住一段，这时目标五千字只写了一半。必须对着目标字数收口。
    if (written >= turn.targetWords * 0.92) break;
    if (segChars < 80 && acc) {
      warnings.push(`第 ${i + 1} 段只写出了 ${segChars} 字，提前收尾`);
      break;
    }
    if (usage.finishReason === 'length') continue; // 被截断，下一段接着写
    if (i === plan.calls - 1) break;
  }

  if (!acc.trim()) {
    yield { t: 'error', stage: 'empty', message: '模型没有返回正文', retryable: true };
    return;
  }

  // 重跑：把这一轮之前的候选标为丢弃，不删——用户可能想捞回上一版
  for (const old of repo.listBlocks(o.db, turn.sceneId, { includeRetracted: true })) {
    if (old.turnId === turn.id && old.kind === 'prose' && !old.retracted) {
      repo.setBlockRetracted(o.db, old.id, true);
    }
  }

  const block = repo.appendBlock(o.db, {
    sceneId: turn.sceneId,
    role: 'ai',
    kind: 'prose',
    text: acc,
    turnId: turn.id,
  });

  // ④ 核对放在最后：中途核对的文本不完整，会大面积误报
  const beats = repo.listBeats(o.db, turn.id);
  const result = verifyBeats(beats, acc, []);
  for (const item of result.items) repo.markBeatLanded(o.db, item.beatId, item.landed);

  repo.finishTurn(o.db, turn.id, {
    promptTokens: totalPrompt,
    completionTokens: totalCompletion,
    cost: totalCost,
  });
  repo.touchProject(o.db, o.projectId);

  yield { t: 'verify', result };
  yield { t: 'usage', promptTokens: totalPrompt, completionTokens: totalCompletion, cost: totalCost };
  if (aborted) warnings.push('已中断，保留写到一半的部分');

  yield {
    t: 'done',
    turnId: turn.id,
    blockId: block.id,
    chars: written,
    cost: totalCost,
    demo,
    warnings,
  };
  void lastFinish;
}

/** 只解析要点，不生成正文。解析失败时退回按行切，别让整个入口挂掉 */
export async function deriveBeats(o: {
  brief: string;
  mode: 'brief' | 'prose';
  apiKey: string | null;
  settings: { baseUrl: string; model: string };
  signal: AbortSignal;
}): Promise<{ raw: string; by: 'model' | 'fallback'; error?: string }> {
  if (!o.apiKey) {
    return { raw: '', by: 'fallback', error: '没有配置 API Key，要点按行粗略切分' };
  }
  try {
    const { buildBeatParsePrompt } = await import('../../core/beats/parse.js');
    const p = buildBeatParsePrompt(o.brief, { mode: o.mode });
    const r = await chatOnce({
      baseUrl: o.settings.baseUrl,
      apiKey: o.apiKey,
      model: o.settings.model,
      messages: [
        { role: 'system', content: p.system },
        { role: 'user', content: p.user },
      ],
      temperature: 0.3,
      maxTokens: 800,
      signal: o.signal,
    });
    return { raw: r.text, by: 'model' };
  } catch (e) {
    return { raw: '', by: 'fallback', error: (e as Error).message };
  }
}
