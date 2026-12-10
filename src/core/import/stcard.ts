/**
 * SillyTavern 角色卡导入。
 *
 * 为什么做这个：角色卡是中文创作圈用得最广的"人物设定"格式，
 * 一个写手手里往往有几十张。让它们进设定库，比让人重新抄一遍强。
 *
 * 卡片有两种载体：
 *   PNG  角色卡藏在图片的 tEXt / iTXt 块里（关键字 `chara` 或 `ccv3`，值是 base64 的 JSON）
 *   JSON 直接就是那个 JSON
 *
 * 解析全在 core 里做，不碰 fs、不碰网络：界面读文件字节 → 这里解 → 变成设定条目。
 * 这样"导入"和"导出"一样，都是可以在单测里跑的东西。
 */

export interface StCard {
  name: string;
  description: string;
  personality: string;
  scenario: string;
  firstMes: string;
  mesExample: string;
  creatorNotes: string;
  tags: string[];
  /** 认出来的是哪一版规范 */
  spec: 'v1' | 'v2' | 'v3';
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function pick(data: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

/** 认 JSON 是哪一版，并把字段摊平成 StCard。认不出来返回 null */
export function parseStCardJson(raw: unknown): StCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const root = raw as Record<string, unknown>;
  const specRaw = str(root.spec);
  const hasData = root.data && typeof root.data === 'object';
  const data = (hasData ? root.data : root) as Record<string, unknown>;

  const name = pick(data, 'name');
  if (!name) return null;

  const spec: StCard['spec'] = specRaw === 'chara_card_v3' ? 'v3' : specRaw === 'chara_card_v2' || hasData ? 'v2' : 'v1';
  const tags = Array.isArray(data.tags) ? data.tags.map((t) => str(t)).filter(Boolean) : [];

  return {
    name,
    description: pick(data, 'description'),
    personality: pick(data, 'personality'),
    scenario: pick(data, 'scenario'),
    firstMes: pick(data, 'first_mes', 'firstMes'),
    mesExample: pick(data, 'mes_example', 'mesExample'),
    creatorNotes: pick(data, 'creator_notes', 'creatorNotes'),
    tags,
    spec,
  };
}

/** PNG 签名：少一个字节都不是 png */
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export interface PngTextChunk {
  keyword: string;
  text: string;
}

/**
 * 读 PNG 里的文本块。
 *
 * 只认 tEXt 与 iTXt：角色卡只用这两种。遇到别的块按长度跳过，
 * 所以图片本体（IDAT）再大也不会被读进内存。
 */
export function readPngTextChunks(bytes: Uint8Array): PngTextChunk[] {
  if (bytes.length < 8 || PNG_SIG.some((b, i) => bytes[i] !== b)) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder('utf-8');
  /**
   * latin-1 自己解，不交给 TextDecoder。
   *
   * `new TextDecoder('latin1')` 实际按 windows-1252 解，0x80–0x9F 会被换成
   * 别的码位——UTF-8 的中文正好大量落在这一段，回头再还原就补不回来了。
   */
  const latin = (b: Uint8Array): string => {
    let out = '';
    for (const x of b) out += String.fromCharCode(x);
    return out;
  };
  const out: PngTextChunk[] = [];

  let p = 8;
  while (p + 8 <= bytes.length) {
    const len = view.getUint32(p, false);
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const start = p + 8;
    const end = start + len;
    // 长度越界就是坏文件：直接停，不读越界内存
    if (end > bytes.length) break;
    const data = bytes.subarray(start, end);

    if (type === 'tEXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        out.push({ keyword: latin(data.subarray(0, nul)), text: latin(data.subarray(nul + 1)) });
      }
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = latin(data.subarray(0, nul));
        // 压缩标志 + 压缩方法
        const compressed = data[nul + 1] === 1;
        let q = nul + 3;
        // 语言标签与翻译后的关键字，各以 0 结尾
        while (q < data.length && data[q] !== 0) q++;
        q += 1;
        while (q < data.length && data[q] !== 0) q++;
        q += 1;
        // 压缩的 iTXt 直接跳过：角色卡不压缩，压缩了也不认
        if (!compressed && q <= data.length) out.push({ keyword, text: dec.decode(data.subarray(q)) });
      }
    }
    if (type === 'IEND') break;
    p = end + 4; // 跳过 CRC
  }
  return out;
}

function b64ToBytes(b64: string): Uint8Array | null {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return null;
  try {
    const bin = globalThis.atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * 从角色卡 PNG 里解出卡片。
 *
 * v3 的关键字是 `ccv3`，v1/v2 是 `chara`：两个都找，优先 ccv3。
 * 值是 base64 的 JSON；也容忍直接塞了 JSON 的（有些工具这么干）。
 */
export function parseStCardPng(bytes: Uint8Array): StCard | null {
  const chunks = readPngTextChunks(bytes);
  const order = ['ccv3', 'chara'];
  for (const key of order) {
    const hit = chunks.find((c) => c.keyword.toLowerCase() === key);
    if (!hit) continue;
    const raw = hit.text.trim();
    // UTF-8 先试：latin-1 解出来的乱码往往还能解析成"合法 JSON"，
    // 只是里面的中文全坏了——先试原样会把这种坏结果当成对的
    for (const candidate of [latin1ToUtf8(raw), raw]) {
      const card = parseStCardJson(tryJson(candidate));
      if (card) return card;
    }
    const bytes2 = b64ToBytes(raw);
    if (bytes2) {
      const card = parseStCardJson(tryJson(new TextDecoder('utf-8').decode(bytes2)));
      if (card) return card;
    }
  }
  return null;
}

/**
 * tEXt 按规范是 latin-1，但有些工具会把 UTF-8 的 JSON 直接塞进去。
 * latin-1 解出来的乱码还能还原：每个字符码就是一个字节。
 */
function latin1ToUtf8(text: string): string {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return new TextDecoder('utf-8').decode(bytes);
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 文件名或内容都可能是 json 或 png：两条路都试 */
export function parseStCardFile(bytes: Uint8Array, fileName = ''): StCard | null {
  const looksPng = bytes.length > 8 && PNG_SIG.every((b, i) => bytes[i] === b);
  if (looksPng) return parseStCardPng(bytes);
  const text = new TextDecoder('utf-8').decode(bytes);
  const card = parseStCardJson(tryJson(text));
  if (card) return card;
  // 有些"角色卡"是 base64 的 json 文本
  const b = b64ToBytes(text);
  return b ? parseStCardJson(tryJson(new TextDecoder('utf-8').decode(b))) : null;
}

export interface StLoreDraft {
  title: string;
  kind: 'character';
  keys: string[];
  body: string;
}

/**
 * 卡片 → 设定条目。
 *
 * 字段不丢：description / personality / scenario 各占一段，
 * 说话示例截断到 600 字（它是给模型看的例子，不是正文）。
 * 关键词除了名字，还带上标签——标签往往就是别名。
 */
export function stCardToLore(card: StCard): StLoreDraft {
  const parts: string[] = [];
  if (card.description.trim()) parts.push(`【设定】${card.description.trim()}`);
  if (card.personality.trim()) parts.push(`【性格】${card.personality.trim()}`);
  if (card.scenario.trim()) parts.push(`【处境】${card.scenario.trim()}`);
  if (card.firstMes.trim()) parts.push(`【开场白】${card.firstMes.trim().slice(0, 300)}`);
  if (card.mesExample.trim()) parts.push(`【说话示例】${card.mesExample.trim().slice(0, 600)}`);
  if (card.creatorNotes.trim()) parts.push(`【作者备注】${card.creatorNotes.trim().slice(0, 300)}`);

  const keys = [card.name, ...card.tags.filter((t) => t !== card.name)].map((k) => k.trim()).filter(Boolean);
  return {
    title: card.name,
    kind: 'character',
    keys: [...new Set(keys)].slice(0, 12),
    body: parts.join('\n'),
  };
}

/** 卡片 → MOD：把"怎么说话"变成写作模块，作用域留空（全书可用，由作者自己收窄） */
export function stCardToModPrompt(card: StCard): string {
  const lines = [`写「${card.name}」出场时，按这张角色卡来：`];
  if (card.personality.trim()) lines.push(`- 性格：${card.personality.trim().slice(0, 200)}`);
  if (card.scenario.trim()) lines.push(`- 处境：${card.scenario.trim().slice(0, 200)}`);
  if (card.mesExample.trim()) {
    lines.push(`- 说话方式参考（只学语气，不要照抄内容）：\n${card.mesExample.trim().slice(0, 400)}`);
  }
  if (card.description.trim()) lines.push(`- 设定：${card.description.trim().slice(0, 300)}`);
  return lines.join('\n');
}
