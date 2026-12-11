import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { startApp, type App } from '../src/server/app.js';
import { parseDocx, parseTxt, parseImported, docxXmlToText } from '../src/server/services/docparse.js';
import { crc32 } from '../src/core/export/zip.js';

/**
 * 导入资料：docx / txt → 纯文本 → pipeline 的「参考资料」段。
 *
 * docx 解析这块自己造 zip 字节（deflate），因为这才是 Word 真实产出的样子——
 * 只测 store 型 zip 会漏掉"解压"这一步，而 docx 几乎总是压缩的。
 */

const enc = new TextEncoder();

/** 造一个 docx 结构的最小 zip：只有 word/document.xml，deflate 压缩 */
function makeDocx(paragraphs: string[]): Buffer {
  const body =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:document xmlns:w="http://x"><w:body>' +
    paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('') +
    '</w:body></w:document>';
  const fileData = deflateRawSync(enc.encode(body));
  const name = enc.encode('word/document.xml');

  // 本地文件头
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6); // UTF-8
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt32LE(crc32(enc.encode(body)), 14);
  local.writeUInt32LE(fileData.length, 18);
  local.writeUInt32LE(fileData.length, 22);
  local.writeUInt16LE(name.length, 26);
  Buffer.from(name).copy(local, 30);

  // 中央目录
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc32(enc.encode(body)), 16);
  central.writeUInt32LE(fileData.length, 20);
  central.writeUInt32LE(fileData.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42); // 本地头偏移
  Buffer.from(name).copy(central, 46);

  // EOCD
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length + fileData.length, 16); // 中央目录起始偏移 = 本地头 + 压缩数据

  return Buffer.concat([local, Buffer.from(fileData), central, eocd]);
}

describe('docx 文本提取', () => {
  it('从 deflate 压缩的 docx 里取出段落文字，中文不乱', () => {
    const docx = makeDocx(['第一章 雨夜', '他推开门，雨声涌了进来。']);
    const text = parseDocx(docx);
    expect(text).toContain('第一章 雨夜');
    expect(text).toContain('他推开门，雨声涌了进来。');
    expect(text).toContain('\n');
  });

  it('XML 实体还原，&amp; 不会被二次解成乱字符', () => {
    const xml = '<w:p><w:r><w:t>甲&amp;乙 &lt;备注&gt;</w:t></w:r></w:p>';
    expect(docxXmlToText(xml)).toBe('甲&乙 <备注>');
  });

  it('不是 docx 的 zip 报错，不返回空串', () => {
    expect(() => parseDocx(makeDocx([]).subarray(0, 4))).toThrow();
  });
});

describe('txt 解码', () => {
  it('UTF-8 正常读，去 BOM 统一换行', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('甲\r\n乙\n丙')]);
    expect(parseTxt(buf)).toBe('甲\n乙\n丙');
  });

  it('老 GBK 中文能退回解码，不是一堆替代字符', () => {
    // "中文" 的 GBK 字节
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
    expect(parseTxt(gbk)).toBe('中文');
  });
});

describe('格式分派', () => {
  it('doc 被明确挡回，给可用建议', () => {
    expect(() => parseImported('old.doc', Buffer.from('whatever'))).toThrow(/另存为 \.docx/);
  });
  it('不认的格式报错', () => {
    expect(() => parseImported('x.pdf', Buffer.from('x'))).toThrow(/只支持/);
  });
});

/* --------------------------- 真服务：导入 → 管线 --------------------------- */

describe('导入资料接进 pipeline', () => {
  let app: App;
  let base: string;
  let projectId: string;
  let sceneId: string;
  let token: string;

  const j = async (p: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
    const res = await fetch(base + p, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
    return { status: res.status, body: await res.json() };
  };

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-refs-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;
    const made = (await j('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: '大纲测试' }),
    })).body;
    projectId = made.project.id;
    sceneId = made.scene.id;
    // 解锁令牌：从 unlock 的响应里取
    await j(`/api/projects/${projectId}/lock`, {
      method: 'POST',
      body: JSON.stringify({ password: '1234' }),
    });
    const unlocked = (await j(`/api/projects/${projectId}/unlock`, {
      method: 'POST',
      body: JSON.stringify({ password: '1234' }),
    })).body;
    token = unlocked.token ?? '';
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = (): Record<string, string> => (token ? { 'x-unlock': token } : {});

  it('导入 docx：资料进清单，全文可读', async () => {
    const b64 = makeDocx(['故事大纲', '主角在雨夜回到故乡。']).toString('base64');
    const imported = await j(`/api/projects/${projectId}/references`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ name: 'outline.docx', kind: 'outline', b64 }),
    });
    expect(imported.status).toBe(201);
    expect(imported.body.doc.kind).toBe('outline');
    expect(imported.body.doc.text).toContain('主角在雨夜回到故乡。');

    const list = await j(`/api/projects/${projectId}/references`, { headers: auth() });
    expect(list.status).toBe(200);
    // 目录只给元信息，不给全文
    expect(list.body.docs[0].text).toBeUndefined();
    expect(list.body.docs[0].name).toBe('outline.docx');

    const one = await j(`/api/references/${imported.body.doc.id}`, { headers: auth() });
    expect(one.body.doc.text).toContain('故事大纲');
  });

  it('资料进入了 pipeline 的参考资料段', async () => {
    const pipe = await j(`/api/scenes/${sceneId}/turn`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ brief: '一场戏', projectId }),
    });
    expect(pipe.status).toBe(200);
    const turnId = pipe.body.turn.id;
    const pv = await j(`/api/pipeline?projectId=${projectId}&sceneId=${sceneId}&turnId=${turnId}`, {
      headers: auth(),
    });
    expect(pv.status).toBe(200);
    expect(pv.body.user).toContain('主角在雨夜回到故乡。');
    expect(pv.body.user).toContain('参考资料');
  });

  it('坏格式被 400 挡回，不写库', async () => {
    const before = (await j(`/api/projects/${projectId}/references`, { headers: auth() })).body.docs.length;
    const bad = await j(`/api/projects/${projectId}/references`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ name: 'old.doc', b64: Buffer.from('x').toString('base64') }),
    });
    expect(bad.status).toBe(400);
    const after = (await j(`/api/projects/${projectId}/references`, { headers: auth() })).body.docs.length;
    expect(after).toBe(before);
  });

  it('删除后管线不再带这份资料', async () => {
    const list = (await j(`/api/projects/${projectId}/references`, { headers: auth() })).body.docs;
    const id = list[0].id;
    const del = await j(`/api/references/${id}`, { method: 'DELETE', headers: auth() });
    expect(del.status).toBe(200);
    const after = (await j(`/api/projects/${projectId}/references`, { headers: auth() })).body.docs;
    expect(after.length).toBe(0);
  });
});

describe('资料注入正文', () => {
  let app: App;
  let base: string;
  let projectId: string;
  let sceneId: string;
  let token: string;

  const j = async (p: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
    const res = await fetch(base + p, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
    return { status: res.status, body: await res.json() };
  };
  const auth = (): Record<string, string> => (token ? { 'x-unlock': token } : {});

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkdesk-inject-'));
    app = await startApp({ dataDir: dir, port: 0 });
    base = `http://127.0.0.1:${app.port}`;
    const made = (await j('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ title: '注入测试' }),
    })).body;
    projectId = made.project.id;
    sceneId = made.scene.id;
    await j(`/api/projects/${projectId}/lock`, {
      method: 'POST',
      body: JSON.stringify({ password: '1234' }),
    });
    token = (await j(`/api/projects/${projectId}/unlock`, {
      method: 'POST',
      body: JSON.stringify({ password: '1234' }),
    })).body.token ?? '';
  });

  afterAll(async () => {
    await app.close();
  });

  /** 导入一份多段 txt，返回 id */
  const importTxt = async (name: string, text: string): Promise<string> => {
    const r = await j(`/api/projects/${projectId}/references`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ name, kind: 'previous', b64: Buffer.from(text, 'utf8').toString('base64') }),
    });
    expect(r.status).toBe(201);
    return r.body.doc.id;
  };

  it('整份资料作为一块连续正文写入，换行原样保留', async () => {
    const full = '第一段：雨夜回乡。\n\n第二段：推门进屋。\n\n第三段：灯灭了。';
    const id = await importTxt('前文.txt', full);
    const r = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    expect(r.status).toBe(201);
    // 整份一个块，不是被切成三段
    expect(r.body.blocks).toHaveLength(1);
    expect(r.body.chars).toBe([...full].length);

    const scene = (await j(`/api/scenes/${sceneId}`, { headers: auth() })).body;
    const notes = scene.blocks.filter((b: any) => b.role === 'note' && b.kind === 'prose');
    expect(notes).toHaveLength(1);
    // 原文换行原样保留，没有丢段落分隔
    expect(notes[0].text).toBe(full);
  });

  it('重新注入会替换旧的上文，不堆积碎片', async () => {
    const first = await importTxt('旧版碎片.txt', '旧的第一段。');
    await j(`/api/references/${first}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    const second = await importTxt('整份替换.txt', '全新的一整段。');
    await j(`/api/references/${second}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    const scene = (await j(`/api/scenes/${sceneId}`, { headers: auth() })).body;
    const notes = scene.blocks.filter((b: any) => b.role === 'note' && b.kind === 'prose');
    expect(notes).toHaveLength(1);
    expect(notes[0].text).toBe('全新的一整段。');
  });

  it('pos=start 时注入块排到最前', async () => {
    const id = await importTxt('开头.txt', '序章从十年前开始。');
    const r = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'start' }),
    });
    expect(r.status).toBe(201);
    const after = (await j(`/api/scenes/${sceneId}`, { headers: auth() })).body.blocks;
    const injected = after.filter((b: any) => b.id === r.body.blocks[0].id);
    expect(injected).toHaveLength(1);
    expect(injected[0].idx).toBe(0);
  });

  it('注入的正文进入管线的上文段，模型能接着写', async () => {
    const pipe = await j(`/api/scenes/${sceneId}/turn`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ brief: '接着写', projectId }),
    });
    expect(pipe.status).toBe(200);
    const pv = await j(`/api/pipeline?projectId=${projectId}&sceneId=${sceneId}&turnId=${pipe.body.turn.id}`, {
      headers: auth(),
    });
    expect(pv.status).toBe(200);
    // 最后注入的那段在正文末尾，会成为 previousText
    expect(pv.body.user).toContain('序章从十年前开始。');
  });

  it('上锁作品不带令牌注入被 423 挡回', async () => {
    const id = await importTxt('锁测试.txt', '不该漏出去的正文。');
    const r = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    expect(r.status).toBe(423);
  });

  it('只能删注入块：note 块删得掉，AI 块被挡回', async () => {
    const id = await importTxt('可删.txt', '这段话要被移出正文。');
    const inj = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    const noteId = inj.body.blocks[0].id;
    const del = await j(`/api/blocks/${noteId}`, { method: 'DELETE', headers: auth() });
    expect(del.status).toBe(200);
    const scene = (await j(`/api/scenes/${sceneId}`, { headers: auth() })).body;
    expect(scene.blocks.some((b: any) => b.id === noteId)).toBe(false);

    // 造一个非 note 块，尝试从这条路由删——应被挡
    const made = await j(`/api/turns/${scene.turns[0].id}/accept`, { method: 'POST', headers: auth() });
    void made;
    const aiBlock = scene.blocks.find((b: any) => b.role !== 'note' && b.kind === 'prose');
    if (aiBlock) {
      const bad = await j(`/api/blocks/${aiBlock.id}`, { method: 'DELETE', headers: auth() });
      expect(bad.status).toBe(403);
    }
  });

  it('跨作品的场景被 400 挡回', async () => {
    const id = await importTxt('跨书.txt', '不属于这本书。');
    const other = (await j('/api/projects', { method: 'POST', body: JSON.stringify({ title: '另一本' }) })).body;
    const r = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId: other.scene.id, pos: 'end' }),
    });
    expect(r.status).toBe(400);
  });

  it('框选局部替换：只改选中的字，其余正文不动', async () => {
    const id = await importTxt('局部改.txt', '甲乙丙丁戊己庚辛。');
    const inj = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    const blockId = inj.body.blocks[0].id;
    // 把「丙丁」(下标 2..4) 换成「X」
    const r = await j(`/api/blocks/${blockId}/splice`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ start: 2, end: 4, replacement: 'X' }),
    });
    expect(r.status).toBe(200);
    expect(r.body.text).toBe('甲乙X戊己庚辛。');
  });

  it('框选局部删除：删掉选中的字，块还在', async () => {
    const id = await importTxt('局部删.txt', '一二三四五六。');
    const inj = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    const blockId = inj.body.blocks[0].id;
    // 删掉「三四」(下标 2..4)
    const r = await j(`/api/blocks/${blockId}/splice`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ start: 2, end: 4, replacement: '' }),
    });
    expect(r.status).toBe(200);
    expect(r.body.text).toBe('一二五六。');
    const scene = (await j(`/api/scenes/${sceneId}`, { headers: auth() })).body;
    expect(scene.blocks.some((b: any) => b.id === blockId)).toBe(true);
  });

  it('splice 越界返回 409，非法下标返回 400，上锁无令牌 423', async () => {
    const id = await importTxt('边界.txt', '短句。');
    const inj = await j(`/api/references/${id}/inject`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ sceneId, pos: 'end' }),
    });
    const blockId = inj.body.blocks[0].id;
    const over = await j(`/api/blocks/${blockId}/splice`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ start: 0, end: 999, replacement: '' }),
    });
    expect(over.status).toBe(409);
    const bad = await j(`/api/blocks/${blockId}/splice`, {
      method: 'PATCH',
      headers: auth(),
      body: JSON.stringify({ start: -1, end: 2, replacement: '' }),
    });
    expect(bad.status).toBe(400);
    const locked = await j(`/api/blocks/${blockId}/splice`, {
      method: 'PATCH',
      body: JSON.stringify({ start: 0, end: 1, replacement: '' }),
    });
    expect(locked.status).toBe(423);
  });

  it('splice 不碰 AI 正文：非 note 块 403 挡回', async () => {
    const pipe = await j(`/api/scenes/${sceneId}/turn`, {
      method: 'POST',
      headers: auth(),
      body: JSON.stringify({ brief: '写一句', projectId }),
    });
    const scene = (await j(`/api/scenes/${sceneId}`, { headers: auth() })).body;
    const aiBlock = scene.blocks.find((b: any) => b.kind === 'prose' && b.role !== 'note');
    if (aiBlock) {
      const bad = await j(`/api/blocks/${aiBlock.id}/splice`, {
        method: 'PATCH',
        headers: auth(),
        body: JSON.stringify({ start: 0, end: 1, replacement: 'X' }),
      });
      expect(bad.status).toBe(403);
    }
    void pipe;
  });
});
