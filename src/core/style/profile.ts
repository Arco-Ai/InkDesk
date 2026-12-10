/**
 * 风格学习：把作者已经写出来的正文，统计成一张「文风卡」。
 *
 * 它解决的是一个很具体的问题：作者自己说不清自己怎么写的。
 * 你让他写一段"保持我的风格"，他只能写"克制一点、有画面感"——
 * 这种提示词对模型几乎没有约束力。而他过去三十万字里，
 * 句长、段长、对白密度、标点习惯是**量得出来**的。
 *
 * 边界要说清楚：这里统计的是**可量化的表层特征**，不是"好不好"。
 * 它能告诉模型"你的句子平均 11 字、四成段落有对白、爱用省略号"，
 * 它不能告诉模型"你的克制"。后者仍然要作者自己写进提示词。
 */

export interface StyleProfile {
  samples: number;
  chars: number;
  /** 平均句长（字，不含标点与空白） */
  avgSentence: number;
  /** 短句（≤ 8 字）占比：短句多就是冷硬，长句多就是缠绵 */
  shortSentenceRatio: number;
  avgParagraph: number;
  /** 含对白标记的段落占比 */
  dialogueRatio: number;
  /** 每千字出现次数 */
  punct: {
    comma: number;
    period: number;
    question: number;
    exclam: number;
    ellipsis: number;
    dash: number;
    /** 引号里的对白字数占比 */
    dialogueChars: number;
  };
  /** 句长分布：给界面画直方图用 */
  sentenceBuckets: { label: string; count: number }[];
  /** 高频实词（去掉虚词后的二字组） */
  topWords: { word: string; count: number }[];
  /** 给人看的结论 */
  notes: string[];
}

/** 虚词与标点：这些字组成的二字组没有信息量，全是噪声 */
const STOP = new Set(
  '的了是在我你他她它这那就都也还又把被让给向从到于着过地得和与或但而却如果因所很更最太不没无非只可要会能想说看走来去'.split(''),
);

const CJK = /[\u4e00-\u9fa5\u3400-\u4dbf]/;

function charCount(s: string): number {
  let n = 0;
  for (const c of s) if (!/\s/.test(c)) n++;
  return n;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？…；])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitParagraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function perThousand(n: number, chars: number): number {
  return chars ? Math.round((n / chars) * 1000 * 10) / 10 : 0;
}

export function profileStyle(texts: string[]): StyleProfile {
  const paragraphs = texts.flatMap(splitParagraphs);
  const chars = paragraphs.reduce((n, p) => n + charCount(p), 0);
  const empty: StyleProfile = {
    samples: paragraphs.length,
    chars,
    avgSentence: 0,
    shortSentenceRatio: 0,
    avgParagraph: 0,
    dialogueRatio: 0,
    punct: { comma: 0, period: 0, question: 0, exclam: 0, ellipsis: 0, dash: 0, dialogueChars: 0 },
    sentenceBuckets: [],
    topWords: [],
    notes: [],
  };
  if (!paragraphs.length || !chars) return empty;

  const sentences = paragraphs.flatMap(splitSentences);
  const lens = sentences.map((s) => {
    let n = 0;
    for (const c of s) if (!/[\s，。！？…；：、""''「」『』（）—]/.test(c)) n++;
    return n;
  });
  const totalSentenceChars = lens.reduce((a, b) => a + b, 0);
  const short = lens.filter((n) => n <= 8).length;

  const dialogueParas = paragraphs.filter((p) => /[「『“"]/.test(p)).length;
  const all = paragraphs.join('\n');
  const count = (re: RegExp) => (all.match(re) ?? []).length;
  let dialogueChars = 0;
  for (const m of all.matchAll(/[「『]([^」』]*)[」』]/g)) dialogueChars += charCount(m[1]);

  const buckets = [
    { label: '≤8', count: lens.filter((n) => n <= 8).length },
    { label: '9–15', count: lens.filter((n) => n > 8 && n <= 15).length },
    { label: '16–25', count: lens.filter((n) => n > 15 && n <= 25).length },
    { label: '26–40', count: lens.filter((n) => n > 25 && n <= 40).length },
    { label: '>40', count: lens.filter((n) => n > 40).length },
  ];

  const words = new Map<string, number>();
  for (const p of paragraphs) {
    let run = '';
    const flush = () => {
      for (let i = 0; i < run.length - 1; i++) {
        const a = run[i];
        const b = run[i + 1];
        if (STOP.has(a) || STOP.has(b)) continue;
        const w = a + b;
        words.set(w, (words.get(w) ?? 0) + 1);
      }
      run = '';
    };
    for (const ch of p) {
      if (CJK.test(ch)) run += ch;
      else flush();
    }
    flush();
  }
  const topWords = [...words.entries()]
    .filter(([, n]) => n >= 3)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([word, n]) => ({ word, count: n }));

  const avgSentence = sentences.length ? Math.round(totalSentenceChars / sentences.length) : 0;
  const avgParagraph = Math.round(chars / paragraphs.length);
  const shortSentenceRatio = sentences.length ? Math.round((short / sentences.length) * 100) / 100 : 0;
  const dialogueRatio = Math.round((dialogueParas / paragraphs.length) * 100) / 100;
  const punct = {
    comma: perThousand(count(/[，,]/g), chars),
    period: perThousand(count(/[。]/g), chars),
    question: perThousand(count(/[？?]/g), chars),
    exclam: perThousand(count(/[！!]/g), chars),
    ellipsis: perThousand(count(/…{2,}|\.{3,}/g), chars),
    dash: perThousand(count(/—{2,}/g), chars),
    dialogueChars: chars ? Math.round((dialogueChars / chars) * 100) / 100 : 0,
  };

  const notes: string[] = [];
  if (samplesTooFew(paragraphs.length, chars)) {
    notes.push('样本太少（不到 5 段 / 800 字），下面的结论只能当参考。');
  }
  if (avgSentence <= 12) notes.push(`句子偏短（平均 ${avgSentence} 字），短句占 ${Math.round(shortSentenceRatio * 100)}%——读起来干脆。`);
  else if (avgSentence >= 20) notes.push(`句子偏长（平均 ${avgSentence} 字）——气口长，适合铺陈。`);
  else notes.push(`句长居中（平均 ${avgSentence} 字）。`);

  if (dialogueRatio >= 0.5) notes.push(`对白密集：${Math.round(dialogueRatio * 100)}% 的段落有人说话。`);
  else if (dialogueRatio <= 0.15) notes.push(`对白稀少：只有 ${Math.round(dialogueRatio * 100)}% 的段落有人说话，靠叙述推进。`);

  if (avgParagraph >= 220) notes.push(`段落偏长（平均 ${avgParagraph} 字），一段里塞得多。`);
  else if (avgParagraph <= 80) notes.push(`段落偏短（平均 ${avgParagraph} 字），留白多。`);

  if (punct.ellipsis >= 3) notes.push(`爱用省略号（每千字 ${punct.ellipsis} 处）。`);
  if (punct.dash >= 2) notes.push(`爱用破折号（每千字 ${punct.dash} 处）。`);
  if (punct.question >= 8) notes.push(`问句多（每千字 ${punct.question} 处）。`);
  if (punct.exclam <= 1) notes.push('几乎不用感叹号——情绪不靠喊。');

  return {
    samples: paragraphs.length,
    chars,
    avgSentence,
    shortSentenceRatio,
    avgParagraph,
    dialogueRatio,
    punct,
    sentenceBuckets: buckets,
    topWords,
    notes,
  };
}

function samplesTooFew(paragraphs: number, chars: number): boolean {
  return paragraphs < 5 || chars < 800;
}

/**
 * 把统计结论写成一段可编辑的提示词。
 *
 * 写成"照这个写"而不是"不要写成那样"：模型对正面指令的遵循度更高，
 * 而且作者改起来也顺手——他可以删掉不认同的一条。
 */
export function styleToPrompt(p: StyleProfile): string {
  const lines: string[] = ['按作者已有的文风来写，具体是：'];
  if (p.avgSentence) {
    lines.push(
      p.avgSentence <= 12
        ? `- 句子短：平均 ${p.avgSentence} 字，一句话只说一件事。`
        : p.avgSentence >= 20
          ? `- 句子长：平均 ${p.avgSentence} 字，可以从句套从句。`
          : `- 句长居中：平均 ${p.avgSentence} 字。`,
    );
  }
  if (p.shortSentenceRatio >= 0.3) lines.push(`- 短句（8 字以内）占 ${Math.round(p.shortSentenceRatio * 100)}%，该断就断。`);
  if (p.avgParagraph) lines.push(`- 每段约 ${p.avgParagraph} 字。`);
  if (p.dialogueRatio >= 0.4) lines.push(`- ${Math.round(p.dialogueRatio * 100)}% 的段落要有人说话，别全靠叙述。`);
  else if (p.dialogueRatio > 0 && p.dialogueRatio <= 0.15) lines.push('- 少写对白，靠叙述与动作推进。');
  if (p.punct.ellipsis >= 3) lines.push('- 停顿用省略号。');
  if (p.punct.dash >= 2) lines.push('- 转折用破折号。');
  if (p.punct.exclam <= 1) lines.push('- 不用感叹号，情绪写在动作里。');
  if (p.topWords.length) lines.push(`- 常用词：${p.topWords.slice(0, 8).map((w) => w.word).join('、')}。`);
  return lines.join('\n');
}

/** 一句话描述：给 MOD 的 desc 用 */
export function styleSummary(p: StyleProfile): string {
  const bits: string[] = [];
  if (p.avgSentence) bits.push(`平均 ${p.avgSentence} 字一句`);
  if (p.dialogueRatio) bits.push(`${Math.round(p.dialogueRatio * 100)}% 段落有对白`);
  if (p.chars) bits.push(`取自 ${p.chars.toLocaleString()} 字样本`);
  return bits.join(' · ') || '样本不足';
}
