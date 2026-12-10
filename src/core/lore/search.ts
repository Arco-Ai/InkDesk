/**
 * 混检：关键词 + 全文（BM25）+ 向量，三路各排一次再融合。
 *
 * 为什么需要它：`matchLore` 是"这一场要不要带这条"的注入判定，
 * 它靠的是作者手写的关键词。关键词漏了一个字，条目就永远进不了上下文——
 * 长篇写到五十章，这种漏法会变成"设定写了但没生效"，而且看不出来。
 *
 * 三路的分工：
 *   关键词  作者明确写的触发词，最准，但漏了就没了
 *   全文    BM25：字面重合，认词不认意思
 *   向量    本地字符 n-gram 哈希向量：认"长得像"，不认同义
 *
 * 关于"向量"要说实话：这里**不是语义向量**。没有 embedding 模型，
 * 也不该为一个本地优先的客户端去调一次远程接口。字符 n-gram 哈希只能抓到
 * 形近与共现（比如"青崖观"和"观里"），抓不到"师父"和"老师"这种同义。
 * 它是全文检索的补位，不是替代。将来接了 embedding，实现换掉即可，
 * 融合逻辑不用动。
 */

export interface SearchDoc {
  id: string;
  title: string;
  body: string;
  keys: string[];
}

export type HitReason = 'key' | 'fts' | 'vector';

export interface SearchHit {
  id: string;
  score: number;
  reasons: HitReason[];
}

const CJK = /[\u4e00-\u9fa5\u3400-\u4dbf]/;

/**
 * 切词：中文按字二元组，英文数字按词。
 *
 * 中文没有空格，按字切会把"青崖观"切成 青/崖/观 三个无意义的单字，
 * 二元组（青崖、崖观）才既不漏词也不至于太散。
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  const words = lower.match(/[a-z0-9_]+/g);
  if (words) out.push(...words);

  let run = '';
  const flush = () => {
    if (!run) return;
    if (run.length === 1) out.push(run);
    else for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
    run = '';
  };
  for (const ch of lower) {
    if (CJK.test(ch)) run += ch;
    else flush();
  }
  flush();
  return out;
}

export interface Bm25Options {
  k1?: number;
  b?: number;
}

/** BM25：按词频与稀有度打分，返回 id → 分数（没命中的是 0） */
export function bm25Scores(docs: SearchDoc[], query: string, opts: Bm25Options = {}): Map<string, number> {
  const k1 = opts.k1 ?? 1.5;
  const b = opts.b ?? 0.75;
  const qTerms = [...new Set(tokenize(query))];
  const out = new Map<string, number>();
  if (!qTerms.length || !docs.length) return out;

  const docTokens = docs.map((d) => tokenize(`${d.title} ${d.keys.join(' ')} ${d.body}`));
  const lens = docTokens.map((t) => t.length);
  const avg = lens.reduce((n, x) => n + x, 0) / docs.length || 1;

  const df = new Map<string, number>();
  const tf = docTokens.map((tokens) => {
    const m = new Map<string, number>();
    for (const t of tokens) m.set(t, (m.get(t) ?? 0) + 1);
    for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return m;
  });

  docs.forEach((d, i) => {
    let score = 0;
    for (const t of qTerms) {
      const f = tf[i].get(t) ?? 0;
      if (!f) continue;
      const n = df.get(t) ?? 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (lens[i] / avg))));
    }
    if (score > 0) out.set(d.id, score);
  });
  return out;
}

/** FNV-1a：够散、够快、纯 JS，不要 crypto */
function hash(token: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * 字符 n-gram 的哈希向量（带符号，抵消碰撞偏差），L2 归一化。
 *
 * 维度固定 256：再高对中文二元组没帮助，只会白算。
 */
export function hashEmbed(text: string, dim = 256): number[] {
  const v = new Array<number>(dim).fill(0);
  for (const t of tokenize(text)) {
    const h = hash(t);
    const idx = h % dim;
    v[idx] += (h >>> 31) & 1 ? -1 : 1;
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  return norm ? v.map((x) => x / norm) : v;
}

export function cosine(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export interface HybridOptions {
  limit?: number;
  /** 向量这一路的权重。字面重合更可靠，所以默认低一点 */
  vectorWeight?: number;
  /** 低于它的向量分不算命中：免得把毫不相干的条目也捞出来 */
  minVector?: number;
}

const RRF_K = 60;

function rankOf(scores: Map<string, number>): Map<string, number> {
  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const out = new Map<string, number>();
  sorted.forEach(([id], i) => out.set(id, i + 1));
  return out;
}

/**
 * 三路融合（RRF）。
 *
 * 用排名而不是分数相加：三路的分数量纲完全不同（BM25 是 0~十几，
 * 余弦是 -1~1），直接相加等于让某一路说了算。排名融合不需要归一化，
 * 也天然偏向"多路都认可"的条目。
 */
export function hybridSearch(docs: SearchDoc[], query: string, opts: HybridOptions = {}): SearchHit[] {
  const q = query.trim();
  if (!q || !docs.length) return [];
  const limit = Math.max(1, opts.limit ?? 10);
  const vw = opts.vectorWeight ?? 0.7;
  const minVector = opts.minVector ?? 0.12;

  const keyScores = new Map<string, number>();
  const lower = q.toLowerCase();
  for (const d of docs) {
    let s = 0;
    for (const k of d.keys) {
      const key = k.trim().toLowerCase();
      if (!key) continue;
      if (lower.includes(key)) s += 2;
      else if (key.includes(lower)) s += 1;
    }
    if (d.title.toLowerCase() === lower) s += 3;
    if (s) keyScores.set(d.id, s);
  }

  const fts = bm25Scores(docs, q);
  const qv = hashEmbed(q);
  const vec = new Map<string, number>();
  for (const d of docs) {
    const c = cosine(qv, hashEmbed(`${d.title} ${d.keys.join(' ')} ${d.body}`));
    if (c >= minVector) vec.set(d.id, c);
  }

  const rKey = rankOf(keyScores);
  const rFts = rankOf(fts);
  const rVec = rankOf(vec);

  const hits: SearchHit[] = [];
  for (const d of docs) {
    const reasons: HitReason[] = [];
    let score = 0;
    const k = rKey.get(d.id);
    const f = rFts.get(d.id);
    const v = rVec.get(d.id);
    if (k) {
      score += 1 / (RRF_K + k);
      reasons.push('key');
    }
    if (f) {
      score += 1 / (RRF_K + f);
      reasons.push('fts');
    }
    if (v) {
      score += vw / (RRF_K + v);
      reasons.push('vector');
    }
    if (score > 0) hits.push({ id: d.id, score, reasons });
  }

  return hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit);
}

export const REASON_LABEL: Record<HitReason, string> = {
  key: '关键词',
  fts: '全文',
  vector: '相似',
};
