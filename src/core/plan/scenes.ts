/**
 * 按蓝图拆场。
 *
 * 一章 5000 字一次写完，模型会在第三场开始"跑题 + 复述"；
 * 拆成 4-6 场逐场写，每场都有明确的"这一场要发生什么"。
 * 这是 M2.5 的全部理由：**一章从 6 次手动变 1 次点击 + 6 次确认**。
 *
 * 拆场可以调模型，也可以本地按行切——两条路返回同一个形状，
 * 上层不用关心是哪种。没配 Key 时必须还能用，否则这个功能就成了付费墙。
 */
export interface ScenePlanItem {
  title: string;
  /** 这一场要写什么。会直接变成这一轮的 brief */
  brief: string;
}

export interface ScenePlan {
  items: ScenePlanItem[];
  by: 'model' | 'fallback';
  /** 兜底或截断时的说明，界面要显示 */
  note?: string;
}

export function buildScenePlanPrompt(
  brief: string,
  opts: { count?: number; wordsPerScene?: number } = {},
): { system: string; user: string } {
  const count = opts.count ?? 0;
  const words = opts.wordsPerScene ? `每场约 ${opts.wordsPerScene} 字` : '';
  return {
    system: [
      '你是长篇小说写作助手。任务：把作者给的"这一章要写什么"拆成若干场。',
      '一场 = 一个连续的时空单位（同一地点、同一段时间）。换地点、跳时间就该新开一场。',
      '每场必须能独立成文：有起点、有推进、有一个小落点。不许一场里塞两个转折。',
      '输出格式：每行一场，`序号. 场名 | 这一场要发生什么（一到两句，按时间顺序，用具体动作，不要写"情感描写"这类空话）`',
      '不要输出解释、不要小标题、不要代码块。',
    ].join('\n'),
    user: [
      `这一章要写什么：\n"""\n${brief.trim()}\n"""`,
      count > 0 ? `拆成 ${count} 场。${words}` : `场数自定（3-6 场）。${words}`,
    ].join('\n\n'),
  };
}

const SEP = /\s*[|｜]\s*/;
/**
 * 冒号也算标题分隔，但只在"左边像个短标题"时才认：
 * 正文里「他说：我不去」这种冒号很常见，把整句切开就成了错误的场名。
 */
const TITLE_COLON = /^([^：:。，,；！？\s]{1,16})[：:]\s*(.+)$/;

/**
 * 解析模型输出。
 *
 * 容忍四种写法，因为模型每次的排版都不一样：`1. 名 | 事`、`1、名：事`、
 * `- 名 | 事`、`## 名` 后跟一段。解析不出来就整行当 brief——宁可少一个场名，
 * 也不要把一行有效内容吞掉。
 */
export function parseScenePlan(raw: string): ScenePlanItem[] {
  const items: ScenePlanItem[] = [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let pendingTitle: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim().replace(/^```.*$/, '').trim();
    if (!line) continue;

    // `## 场名` 这种标题，正文在下一行
    const heading = /^#{1,4}\s*(.+)$/.exec(line);
    if (heading) {
      pendingTitle = cleanTitle(heading[1]);
      continue;
    }
    // `1. 场名 | 事` / `1、场名：事` / `- 场名 | 事`
    const numbered = /^(?:\d+[.、)]|[-*·])\s*(.+)$/.exec(line);
    const body = numbered ? numbered[1] : line;

    if (pendingTitle && !SEP.test(body)) {
      items.push({ title: pendingTitle, brief: body });
      pendingTitle = null;
      continue;
    }
    pendingTitle = null;

    const split = splitTitle(body);
    if (split) {
      items.push(split);
      continue;
    }
    // 只有标题没有说明：拿它当 brief，好歹能生成
    items.push({ title: cleanTitle(body), brief: body });
  }

  return items.filter((x) => x.brief.trim()).slice(0, 12);
}

function splitTitle(body: string): { title: string; brief: string } | null {
  if (SEP.test(body)) {
    const [t, ...rest] = body.split(SEP);
    const brief = rest.join(' | ').trim();
    return { title: cleanTitle(t), brief: brief || cleanTitle(t) };
  }
  const m = TITLE_COLON.exec(body);
  if (m) return { title: cleanTitle(m[1]), brief: m[2].trim() };
  return null;
}

function cleanTitle(t: string): string {
  return t
    .replace(/^\*+|\*+$/g, '')
    .replace(/^【|】$/g, '')
    .replace(/^第\s*[一二三四五六七八九十\d]+\s*场[:：]?\s*/, '')
    .trim()
    .slice(0, 24);
}

/**
 * 本地兜底：按空行 / 句末切。
 *
 * 不聪明，但要保证"没配 Key 也能拆"。切出来的 brief 就是作者自己写的句子，
 * 至少方向不会错——比编一堆场名更诚实。
 */
export function fallbackScenePlan(brief: string, count = 0): ScenePlanItem[] {
  const text = brief.trim();
  if (!text) return [];

  const byPara = text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const chunks = byPara.length > 1 ? byPara : splitSentences(text);
  const want = count > 0 ? count : Math.min(6, Math.max(2, Math.round(chunks.length / 2) || 2));

  if (chunks.length <= want) {
    return chunks.map((c, i) => ({ title: `第 ${i + 1} 场`, brief: c }));
  }
  // 均匀分组：把句子按顺序灌进 want 个桶，不要前面很长后面很空
  const per = Math.ceil(chunks.length / want);
  const items: ScenePlanItem[] = [];
  for (let i = 0; i < chunks.length; i += per) {
    const slice = chunks.slice(i, i + per);
    items.push({ title: `第 ${items.length + 1} 场`, brief: slice.join('') });
  }
  return items.slice(0, want);
}

function splitSentences(text: string): string[] {
  const parts = text.split(/(?<=[。！？…\n])/).map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts : [text];
}

/** 把模型输出、本地兜底、以及"模型输出太短要补"的选择收在一处 */
export function planFromRaw(
  raw: string,
  brief: string,
  opts: { count?: number; modelFailed?: string } = {},
): ScenePlan {
  const parsed = parseScenePlan(raw);
  if (parsed.length >= 2) return { items: parsed, by: 'model' };
  if (parsed.length === 1 && !opts.count) return { items: parsed, by: 'model' };

  const fallback = fallbackScenePlan(brief, opts.count);
  return {
    items: fallback,
    by: 'fallback',
    note: opts.modelFailed
      ? `模型没拆成（${opts.modelFailed}），按行切了 ${fallback.length} 场。可以手动改。`
      : parsed.length === 1
        ? '模型只给出了一场，按行重切成多场。'
        : `按行切了 ${fallback.length} 场。`,
  };
}
