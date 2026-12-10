/**
 * memory_write：从刚写完的一章里抽结构化记忆。
 *
 * 为什么不让模型自由发挥：记忆是要在几十章之后被检索回来的，
 * 格式一乱，第 50 章就再也接不上第 3 章。所以只收三种行：
 *
 *   状态｜名字｜这一刻他是什么状态｜存活/死亡
 *   新线索｜标题｜一句话说明
 *   收线索｜标题
 *
 * 没接模型时**不编**：只更新本章摘要，状态与线索留空并说明原因。
 * 假装写了记忆，比没写更糟——它会让体检以为这条线有人管。
 */

export interface MemoryFacts {
  states: { name: string; state: string; alive: boolean }[];
  threads: { action: 'open' | 'resolve'; title: string; detail: string }[];
  /** 解析不出来的行数：界面要报出来，不能悄悄吞掉 */
  unparsed: number;
}

export interface MemoryPromptInput {
  chapterTitle: string;
  scenes: { title: string; text: string }[];
  /** 设定库里已有的人物名：只认这些人，别每章造一个新名字 */
  characters: string[];
  /** 还没收的线索：模型只能在这几条里选「收线索」 */
  openThreads: string[];
}

export function buildMemoryPrompt(input: MemoryPromptInput): { system: string; user: string } {
  return {
    system: [
      '你是长篇小说的记忆管理员。读刚写完的这一章，只抽出"以后还会用到"的事实。',
      '只输出下面三种行，不要解释、不要小标题、不要代码块：',
      '状态｜名字｜这一刻他是什么状态（一句具体的话，不要"情绪复杂"这种）｜存活 或 死亡',
      '新线索｜标题｜一句话说明',
      '收线索｜标题',
      '规矩：人物只能用下面给出的人名，不要发明新名字；收线索只能收下面列出的未收线索。',
      '这一章没发生的事不要写。宁可少写，也不要写错——错的状态会在几十章后变成矛盾。',
    ].join('\n'),
    user: [
      `章名：${input.chapterTitle}`,
      input.characters.length ? `已有人物：${input.characters.join('、')}` : '已有人物：（设定库里还没有人物）',
      input.openThreads.length ? `未收线索：${input.openThreads.join('、')}` : '未收线索：（没有）',
      '正文：',
      input.scenes
        .map((s, i) => `【场 ${i + 1}${s.title ? ` · ${s.title}` : ''}】\n${s.text.trim()}`)
        .join('\n\n'),
    ].join('\n\n'),
  };
}

const SEP = /\s*[|｜]\s*/;
const BULLET = /^\s*(?:[-*·]|\d+[.、)])\s*/;

export function parseMemoryFacts(raw: string): MemoryFacts {
  const out: MemoryFacts = { states: [], threads: [], unparsed: 0 };
  for (const rawLine of raw.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.replace(BULLET, '').replace(/^```.*$/, '').trim();
    if (!line) continue;
    const parts = line.split(SEP).map((s) => s.trim());
    const head = parts[0] ?? '';

    if (/^状态/.test(head)) {
      const name = parts[1] ?? '';
      const state = parts[2] ?? '';
      if (!name || !state) {
        out.unparsed += 1;
        continue;
      }
      const alive = !/死亡|已死|身亡|去世/.test(parts[3] ?? '');
      if (!out.states.some((s) => s.name === name && s.state === state)) out.states.push({ name, state, alive });
      continue;
    }

    if (/^新线索/.test(head)) {
      const title = parts[1] ?? '';
      if (!title) {
        out.unparsed += 1;
        continue;
      }
      if (!out.threads.some((t) => t.action === 'open' && t.title === title)) {
        out.threads.push({ action: 'open', title, detail: parts[2] ?? '' });
      }
      continue;
    }

    if (/^收线索/.test(head)) {
      const title = parts[1] ?? '';
      if (!title) {
        out.unparsed += 1;
        continue;
      }
      out.threads.push({ action: 'resolve', title, detail: '' });
      continue;
    }

    out.unparsed += 1;
  }
  return out;
}

/** 没接模型时的结果：空。摘要由服务端另外算（那是纯本地的） */
export function emptyMemoryFacts(): MemoryFacts {
  return { states: [], threads: [], unparsed: 0 };
}
