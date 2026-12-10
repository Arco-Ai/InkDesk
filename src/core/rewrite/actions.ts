/**
 * 划词改写。
 *
 * 粒度是「选中的那几句话」，不是整段：改一个词比改三百字便宜十倍，
 * 这也是概要模式之外最常用的编辑动作。
 *
 * 所有 AI 改动都是**提案**：先给 diff，人点接受才落库，落库前还会给这一场存一份版本。
 * 绝不直接覆盖原文——写作时最怕的不是改得不好，是"我原来的句子没了"。
 */

export type RewriteAction = 'polish' | 'expand' | 'shrink' | 'retone' | 'custom';

export interface RewriteActionSpec {
  key: RewriteAction;
  label: string;
  hint: string;
  /** 给模型的那句要求 */
  instruction: string;
}

export const REWRITE_ACTIONS: readonly RewriteActionSpec[] = [
  {
    key: 'polish',
    label: '润色',
    hint: '只改文字，不动意思与长度',
    instruction: '把这段话改得更顺、更准。意思、人物语气、字数都不要变，不要增删信息。',
  },
  {
    key: 'expand',
    label: '扩写',
    hint: '把这里写开一点',
    instruction: '把这段话写开一些：补细节、动作、环境，但不要新增情节，不要替人物做决定。',
  },
  {
    key: 'shrink',
    label: '缩写',
    hint: '压掉水分',
    instruction: '把这段话压短：删掉水分与重复，保留原有的动作、情绪与信息。不要改成摘要。',
  },
  {
    key: 'retone',
    label: '换语气',
    hint: '同样的事，换一种说法',
    instruction: '同样的事换一种说法：意思不变，语气更冷一些，不要加解释。',
  },
];

export function actionSpec(action: RewriteAction): RewriteActionSpec | undefined {
  return REWRITE_ACTIONS.find((a) => a.key === action);
}

export interface RewriteInput {
  action: RewriteAction;
  /** 选中的原文 */
  text: string;
  /** 所在段落全文：给模型看上下文，但要求它只改选中的部分 */
  context: string;
  /** 自定义要求（custom 档必填，别的档可附带） */
  hint?: string;
  pov?: string;
}

export function buildRewritePrompt(input: RewriteInput): { system: string; user: string } {
  const spec = actionSpec(input.action);
  const want = spec ? spec.instruction : input.hint?.trim() || '按要求改写这段话。';
  const extra = spec && input.hint?.trim() ? `\n另外：${input.hint.trim()}` : '';

  const system = [
    '你是小说改稿助手。只输出改写后的文字本身。',
    '禁止：解释你改了什么、加引号包裹整段、写"改写："这类前缀、加标题或编号。',
    '禁止：把上下文里没被选中的内容一起改掉。',
    input.pov ? `叙述视角：${input.pov}。保持一致。` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const user = [
    `【要求】${want}${extra}`,
    '',
    '【上下文（只读，不要改写）】',
    input.context.trim(),
    '',
    '【要改的就是下面这段】',
    input.text.trim(),
  ].join('\n');

  return { system, user };
}

/**
 * 收拾模型的输出。
 *
 * 模型很爱加料：整段包引号、前缀一句"改写如下："、用代码块包起来。
 * 这些都要剥掉——不然接受之后正文里就会多出这些东西。
 */
export function cleanRewriteOutput(raw: string): string {
  let s = (raw ?? '').trim();
  s = s.replace(/^```[\w-]*\n?/, '').replace(/\n?```$/, '').trim();
  s = s.replace(/^(改写如下|改写后|改写|润色后|润色|扩写后|缩写后|结果)[：:]\s*/, '').trim();
  // 整段被一对引号包住时剥掉一层；里面还有别的引号就不剥——那多半是台词，剥了会把话拆坏
  const pairs: [string, string][] = [
    ['“', '”'],
    ['「', '」'],
    ['"', '"'],
  ];
  const anyQuote = /[“”‘’「」『』"']/;
  for (const [a, b] of pairs) {
    if (s.length > 2 && s.startsWith(a) && s.endsWith(b) && !anyQuote.test(s.slice(1, -1))) {
      s = s.slice(1, -1).trim();
      break;
    }
  }
  return s;
}

/**
 * 没有模型时的兜底。
 *
 * 只有"缩写"能真的做点什么（按句截断）；其余几档需要理解，
 * 硬做只会把正文改坏——所以原样返回并说明原因，不假装改过了。
 */
export function localRewrite(action: RewriteAction, text: string): { text: string; note: string } {
  if (action === 'shrink') {
    const sentences = text.match(/[^。！？!?]+[。！？!?]?/g) ?? [text];
    if (sentences.length > 1) {
      const keep = Math.max(1, Math.ceil(sentences.length / 2));
      return {
        text: sentences.slice(0, keep).join('').trim(),
        note: '没有接模型：按句数砍了一半，不是真正的缩写',
      };
    }
    return { text, note: '没有接模型：只剩一句，砍不动' };
  }
  return { text, note: '没有接模型：这一档需要理解原文，原样返回' };
}

/**
 * 把提案落进段落。
 *
 * 找不到原句就返回 null——选区可能已经被改过，
 * 这时**不能**把整段替换掉（那等于丢字）。
 */
export function applyReplacement(blockText: string, before: string, after: string): string | null {
  const b = before.trim();
  if (!b) return null;
  const i = blockText.indexOf(b);
  if (i < 0) return null;
  return blockText.slice(0, i) + after + blockText.slice(i + b.length);
}
