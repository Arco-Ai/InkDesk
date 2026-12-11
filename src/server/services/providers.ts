/**
 * OpenAI 兼容端点的调用层。
 *
 * 为什么不用 AI SDK：这里需要精确拿到 `finish_reason` 和 `usage`，
 * 而 `finish_reason=length` 是分段续写的唯一判据——被截断了不是写完了。
 * 自己写这一层大概 150 行，换来的是采样参数、判据、错误分类全部在自己手里。
 * 换 SDK 的成本是一个文件，不是一层架构。
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompletionOpts {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** 一次性调用的绝对上限，默认 120s。测试里调小，好把"卡住"验出来 */
  timeoutMs?: number;
  /** 流式调用的空闲上限：多久没有新块算卡住，默认 60s */
  idleTimeoutMs?: number;
}

/**
 * 一次性调用的上限：划词改写、批量改写、审稿、拆场都走这条。
 *
 * 没有它的时候，上游只要不回话，这个请求就永远挂着：界面上的"处理中"永远转，
 * 关掉页面也不停——因为 Node 这边的 promise 没有任何人会去中止它。
 */
const ONCE_TIMEOUT_MS = 120_000;

/**
 * 流式的空闲上限，不是总时长。
 *
 * 正常写完三千字要几分钟，按总时长卡会把正常的长活砍掉；要挡的是"上游不说话"，
 * 那种情况下一块都不会来，计时器就会到点。每收到一块就重置。
 */
const STREAM_IDLE_MS = 60_000;

/**
 * 把外部 signal 与内部超时合流成一个开关。
 *
 * 为什么不能只用外部的：调用的发起方（路由）不知道上游会不会卡住。
 * 为什么不能只用超时：人关掉页面时要立刻停，不必等到超时到点。
 */
function bridgeAbort(signal: AbortSignal | undefined): {
  ctrl: AbortController;
  /** 超时到了没有——用来区分"我掐的"和"人关掉的" */
  timedOut: () => boolean;
  /** 超时到点时由计时器调用 */
  trip: () => void;
  dispose: () => void;
} {
  const ctrl = new AbortController();
  let fired = false;
  const onOuter = (): void => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener('abort', onOuter, { once: true });
  return {
    ctrl,
    timedOut: () => fired,
    trip: () => {
      fired = true;
      ctrl.abort();
    },
    dispose: () => signal?.removeEventListener('abort', onOuter),
  };
}

/** 定时器不该把进程拴住 */
function arm(timer: NodeJS.Timeout | null, ms: number, fn: () => void): NodeJS.Timeout {
  if (timer) clearTimeout(timer);
  const t = setTimeout(fn, ms);
  t.unref?.();
  return t;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  /** stop | length | content_filter | tool_calls */
  finishReason: string;
}

export interface StreamChunk {
  delta?: string;
  usage?: Usage;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

function classify(status: number, body: string): ProviderError {
  if (status === 401 || status === 403) {
    return new ProviderError(`API Key 无效或没有权限（${status}）：${body.slice(0, 200)}`, status, false);
  }
  if (status === 404) {
    return new ProviderError(`模型或接口地址不对（404）：${body.slice(0, 200)}`, status, false);
  }
  if (status === 402 || /insufficient|balance|quota/i.test(body)) {
    return new ProviderError(`额度不足（${status}）：${body.slice(0, 200)}`, status, false);
  }
  return new ProviderError(`上游返回 ${status}：${body.slice(0, 300)}`, status, RETRYABLE_STATUS.has(status));
}

function readUsage(u: unknown, fallbackFinish: string): Usage {
  const o = (u ?? {}) as Record<string, unknown>;
  const cached =
    (o.prompt_cache_hit_tokens as number | undefined) ??
    ((o.prompt_tokens_details as { cached_tokens?: number } | undefined)?.cached_tokens ?? 0);
  return {
    promptTokens: Number(o.prompt_tokens ?? 0),
    completionTokens: Number(o.completion_tokens ?? 0),
    cachedTokens: Number(cached ?? 0),
    finishReason: String(o.finish_reason ?? fallbackFinish),
  };
}

/** 流式调用：逐块吐文本，最后吐一次 usage */
export async function* streamChat(opts: CompletionOpts): AsyncGenerator<StreamChunk> {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const idleMs = opts.idleTimeoutMs ?? STREAM_IDLE_MS;
  const link = bridgeAbort(opts.signal);
  let timer: NodeJS.Timeout | null = null;
  const reset = (): void => {
    timer = arm(timer, idleMs, link.trip);
  };
  const idleError = (): ProviderError =>
    new ProviderError(`上游 ${Math.round(idleMs / 1000)} 秒没有任何响应，已中止`, 0, true);
  reset();

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        temperature: opts.temperature,
        top_p: opts.topP,
        max_tokens: opts.maxTokens,
        stream: true,
        // 让上游在流的最后带上 usage；没有它就只能靠估算，预算条会一直不准
        stream_options: { include_usage: true },
      }),
      signal: link.ctrl.signal,
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    link.dispose();
    if (link.timedOut()) throw idleError();
    if ((e as Error).name === 'AbortError') throw e;
    throw new ProviderError(
      `连不上 ${opts.baseUrl}：${(e as Error).message}。检查网络或接口地址`,
      0,
      true,
    );
  }

  if (!res.ok || !res.body) {
    if (timer) clearTimeout(timer);
    link.dispose();
    if (link.timedOut()) throw idleError();
    const body = await res.text().catch(() => '');
    throw classify(res.status, body);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finish = 'stop';
  let lastUsage: Usage | null = null;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // 收到东西就重置：计时器量的是"沉默多久"，不是"一共用了多久"
      reset();
      buf += decoder.decode(value, { stream: true });

      // 上游可能用 \r\n 分隔事件。先规整再切，否则这类上游一块都出不来——
      // 表现是"连上了、也有响应，但正文一直是空的"，最难查的一种。
      buf = buf.replace(/\r\n?/g, '\n');

      // SSE 以空行分隔事件；不按块边界切会解析出半个 JSON
      let idx = buf.indexOf('\n\n');
      while (idx >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        idx = buf.indexOf('\n\n');

        for (const line of raw.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') continue;
          let json: unknown;
          try {
            json = JSON.parse(data);
          } catch {
            continue;
          }
          const o = json as {
            choices?: { delta?: { content?: string; reasoning_content?: string }; finish_reason?: string | null }[];
            usage?: unknown;
          };
          const choice = o.choices?.[0];
          if (choice?.finish_reason) finish = choice.finish_reason;
          const text = choice?.delta?.content;
          if (text) yield { delta: text };
          if (o.usage) lastUsage = readUsage(o.usage, finish);
        }
      }
    }
  } catch (e) {
    if (link.timedOut()) throw idleError();
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    link.dispose();
    reader.releaseLock();
  }

  // 上游没给 usage 时给一个 0，让上层知道"这次没有实测数字"，别假装测得准
  yield { usage: lastUsage ?? { promptTokens: 0, completionTokens: 0, cachedTokens: 0, finishReason: finish } };
}

/** 一次性调用（要点解析用：要的是结构化结果，不要流） */
export async function chatOnce(opts: CompletionOpts): Promise<{ text: string; usage: Usage }> {
  const url = `${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const ms = opts.timeoutMs ?? ONCE_TIMEOUT_MS;
  const link = bridgeAbort(opts.signal);
  // 计时器盖到整段结束（含读 JSON），不是只盖到响应头：卡在正文上的上游一样会一直挂
  const timer = arm(null, ms, link.trip);
  const timeout = (): ProviderError => new ProviderError(`上游 ${Math.round(ms / 1000)} 秒没有响应，已中止`, 0, true);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({
          model: opts.model,
          messages: opts.messages,
          temperature: opts.temperature ?? 0.3,
          top_p: opts.topP,
          max_tokens: opts.maxTokens ?? 800,
          stream: false,
        }),
        signal: link.ctrl.signal,
      });
    } catch (e) {
      if (link.timedOut()) throw timeout();
      if ((e as Error).name === 'AbortError') throw e;
      throw new ProviderError(`连不上 ${opts.baseUrl}：${(e as Error).message}`, 0, true);
    }
    if (!res.ok) {
      if (link.timedOut()) throw timeout();
      throw classify(res.status, await res.text().catch(() => ''));
    }
    const json = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: unknown;
    };
    return {
      text: json.choices?.[0]?.message?.content ?? '',
      usage: readUsage(json.usage, json.choices?.[0]?.finish_reason ?? 'stop'),
    };
  } catch (e) {
    if (link.timedOut() && (e as Error).name === 'AbortError') throw timeout();
    throw e;
  } finally {
    clearTimeout(timer);
    link.dispose();
  }
}
