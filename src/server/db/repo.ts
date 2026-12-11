import type { Db } from '../db/index.js';
import type {
  Beat,
  Block,
  Chapter,
  Invocation,
  Project,
  ProjectCard,
  Scene,
  Turn,
  Volume,
} from '../../shared/types.js';
import type { SettingRow } from '../../shared/settings.js';
import {
  isLoreKind,
  isLoreTrigger,
  type LoreEntry,
  type LoreKind,
  type LoreTrigger,
} from '../../shared/lore.js';
import {
  isThreadStatus,
  type CharacterStateSnapshot,
  type SceneSummary,
  type StoryThread,
  type ThreadStatus,
} from '../../shared/memory.js';
import {
  defaultSnapshotLabel,
  snapshotChars,
  type SnapshotData,
} from '../../core/archive/snapshot.js';
import type { ModEntry, ModInput, ModLoreItem, ModParam, ModPresets, ModScope } from '../../shared/mods.js';
import type { ProjectPackage } from '../../shared/package.js';
import { SCHEMA_VERSION } from './schema.js';
import type { ExportProject } from '../../core/export/markdown.js';

const n = () => Date.now();
const uid = () => crypto.randomUUID();
const b = (v: boolean | undefined) => (v ? 1 : 0);

/* ------------------------------- 作品 ------------------------------- */

interface ProjectRow {
  id: string;
  title: string;
  synopsis: string;
  pov: string;
  genre: string | null;
  schemaVersion: number;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  favorite: number;
  cover: string | null;
  openedAt: number | null;
  locked: number;
  lockSalt: string | null;
  lockHash: string | null;
  accent: string | null;
}

/**
 * 逐字段列，不用展开。
 *
 * 展开 `...r` 会把 lockSalt / lockHash 一起带进每个响应——口令摘要不该
 * 出现在书架列表的 JSON 里，哪怕是 hash。多写十几行换「库里有什么，
 * 网络上就有什么」这条线，值得。
 */
const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  title: r.title,
  synopsis: r.synopsis,
  pov: r.pov,
  genre: r.genre ?? null,
  schemaVersion: r.schemaVersion,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
  deletedAt: r.deletedAt ?? null,
  favorite: Boolean(r.favorite),
  cover: r.cover ?? null,
  openedAt: r.openedAt ?? null,
  locked: Boolean(r.locked),
  accent: r.accent ?? null,
});

export function listProjects(db: Db): Project[] {
  return db
    .all<ProjectRow>('SELECT * FROM projects WHERE deletedAt IS NULL ORDER BY updatedAt DESC')
    .map(toProject);
}

/**
 * 书架用的卡片列表：作品 + 章数 + 字数 + 最近一次落字的时间。
 *
 * 三个数都在 SQL 里聚合。逐本去查 listChapters 再数 blocks 是小说库的
 * O(章节数) 次往返，书架一多就明显卡；这里一次全表扫过去，几十本也就几毫秒。
 */
/**
 * 书架卡片：章数、字数、最近写作时间都是实时算出来的，不存字段。
 * where/order 由调用方给——书架与回收站只差"删没删"和排序。
 */
function cardRows(db: Db, where: string, order: string) {
  return db.all<ProjectRow & { chapters: number; chars: number; lastAt: number | null }>(
    `SELECT p.*,
              (SELECT COUNT(*) FROM chapters c JOIN volumes v ON v.id = c.volumeId
                WHERE v.projectId = p.id) AS chapters,
              (SELECT COALESCE(SUM(LENGTH(b.text)), 0)
                 FROM blocks b
                 JOIN scenes s ON s.id = b.sceneId
                 JOIN chapters c ON c.id = s.chapterId
                 JOIN volumes v ON v.id = c.volumeId
                WHERE v.projectId = p.id AND b.kind = 'prose' AND b.retracted = 0) AS chars,
              (SELECT MAX(b.createdAt)
                 FROM blocks b
                 JOIN scenes s ON s.id = b.sceneId
                 JOIN chapters c ON c.id = s.chapterId
                 JOIN volumes v ON v.id = c.volumeId
                WHERE v.projectId = p.id AND b.kind = 'prose' AND b.retracted = 0) AS lastAt
         FROM projects p
        WHERE ${where}
        ORDER BY ${order}`,
  );
}

function toCard(r: ProjectRow & { chapters: number; chars: number; lastAt: number | null }): ProjectCard {
  return {
    ...toProject(r),
    chapters: r.chapters,
    chars: r.chars,
    lastEditedAt: r.lastAt ?? r.updatedAt,
  };
}

export function listProjectCards(db: Db): ProjectCard[] {
  return cardRows(db, 'p.deletedAt IS NULL', 'p.updatedAt DESC').map(toCard);
}

/**
 * 回收站里的卡片。
 *
 * 和书架用同一条查询：捞回来之前得看得出"删掉之前写了多少"，
 * 光给个书名没法判断值不值得捞。
 */
export function listDeletedProjectCards(db: Db): (ProjectCard & { deletedAt: number })[] {
  return cardRows(db, 'p.deletedAt IS NOT NULL', 'p.deletedAt DESC').map((r) => ({
    ...toCard(r),
    deletedAt: r.deletedAt ?? 0,
  }));
}

export function getProject(db: Db, id: string): Project | undefined {
  const r = db.get<ProjectRow>('SELECT * FROM projects WHERE id = ?', id);
  return r ? toProject(r) : undefined;
}

export function createProject(
  db: Db,
  input: { title: string; synopsis?: string; pov?: string; genre?: string },
  schemaVersion: number,
): { project: Project; chapter: Chapter; scene: Scene } {
  return db.tx(() => {
    const now = n();
    const id = uid();
    db.run(
      `INSERT INTO projects (id, title, synopsis, pov, genre, schemaVersion, createdAt, updatedAt)
       VALUES (?,?,?,?,?,?,?,?)`,
      id,
      input.title.trim() || '无题',
      input.synopsis ?? '',
      input.pov ?? '第三人称有限',
      input.genre ?? null,
      schemaVersion,
      now,
      now,
    );
    const vol = createVolume(db, { projectId: id, title: '第一卷' });
    const ch = createChapter(db, { volumeId: vol.id });
    const scene = createScene(db, { chapterId: ch.id });
    return { project: getProject(db, id)!, chapter: getChapter(db, ch.id)!, scene };
  });
}

export function renameProject(db: Db, id: string, patch: { title?: string; synopsis?: string; pov?: string }): void {
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  if (patch.title !== undefined) {
    sets.push('title = ?');
    vals.push(patch.title.trim() || '无题');
  }
  if (patch.synopsis !== undefined) {
    sets.push('synopsis = ?');
    vals.push(patch.synopsis);
  }
  if (patch.pov !== undefined) {
    sets.push('pov = ?');
    vals.push(patch.pov);
  }
  if (!sets.length) return;
  sets.push('updatedAt = ?');
  vals.push(n());
  db.run(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
}

/** 软删：进回收站，不清数据。写作里"删错了"比"删干净"重要得多 */
export function deleteProject(db: Db, id: string): void {
  db.run('UPDATE projects SET deletedAt = ? WHERE id = ?', n(), id);
}

export function touchProject(db: Db, id: string): void {
  db.run('UPDATE projects SET updatedAt = ? WHERE id = ?', n(), id);
}

/** 收藏只是标记，不碰 updatedAt——否则一收藏就把书顶到「最近」首位 */
export function setFavorite(db: Db, id: string, favorite: boolean): void {
  db.run('UPDATE projects SET favorite = ? WHERE id = ?', b(favorite), id);
}

/** 换专色同理：它是外观，不是编辑，不该改变「最近编辑」的顺序 */
export function setProjectAccent(db: Db, id: string, accent: string | null): void {
  db.run('UPDATE projects SET accent = ? WHERE id = ?', accent, id);
}

/** 封面只记文件名。旧文件由调用方删，这里不管磁盘 */
export function setCover(db: Db, id: string, cover: string | null): void {
  db.run('UPDATE projects SET cover = ? WHERE id = ?', cover, id);
}

/** 打开一本书。单独一列，因为它不改变「最近编辑」的排序 */
export function markOpened(db: Db, id: string): void {
  db.run('UPDATE projects SET openedAt = ? WHERE id = ?', n(), id);
}

/* -------------------------------- 锁 -------------------------------- */

/**
 * 上锁 / 改口令。与收藏同理，**不给它碰 updatedAt**：
 * 上一把锁不该让这本书跳到「最近编辑」的第一位。
 */
export function setLock(db: Db, id: string, lock: { salt: string; hash: string }): void {
  db.run('UPDATE projects SET locked = 1, lockSalt = ?, lockHash = ? WHERE id = ?', lock.salt, lock.hash, id);
}

export function clearLock(db: Db, id: string): void {
  db.run('UPDATE projects SET locked = 0, lockSalt = NULL, lockHash = NULL WHERE id = ?', id);
}

/** 只有 salt 与 hash 两样都齐才算真锁着；缺一半按没锁处理，避免口令永远验不过 */
export function getLock(db: Db, id: string): { salt: string; hash: string } | null {
  const r = db.get<{ locked: number; lockSalt: string | null; lockHash: string | null }>(
    'SELECT locked, lockSalt, lockHash FROM projects WHERE id = ?',
    id,
  );
  if (!r?.locked || !r.lockSalt || !r.lockHash) return null;
  return { salt: r.lockSalt, hash: r.lockHash };
}

/* ------------------------------- 卷 / 章 ------------------------------- */

export function createVolume(db: Db, input: { projectId: string; title?: string }): Volume {
  const idx = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM volumes WHERE projectId = ?', input.projectId)!.c;
  const v: Volume = { id: uid(), projectId: input.projectId, idx, title: input.title ?? null };
  db.run('INSERT INTO volumes (id, projectId, idx, title) VALUES (?,?,?,?)', v.id, v.projectId, v.idx, v.title);
  return v;
}

export function listVolumes(db: Db, projectId: string): Volume[] {
  return db.all<Volume>('SELECT * FROM volumes WHERE projectId = ? ORDER BY idx', projectId);
}

interface ChapterRow {
  id: string;
  volumeId: string;
  idx: number;
  title: string | null;
  status: string;
  targetWords: number | null;
}

const toChapter = (r: ChapterRow): Chapter => ({ ...r, status: r.status as Chapter['status'] });

export function createChapter(db: Db, input: { volumeId: string; title?: string }): Chapter {
  const idx = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM chapters WHERE volumeId = ?', input.volumeId)!.c;
  const id = uid();
  db.run(
    'INSERT INTO chapters (id, volumeId, idx, title, status) VALUES (?,?,?,?,?)',
    id,
    input.volumeId,
    idx,
    input.title ?? null,
    'draft',
  );
  return getChapter(db, id)!;
}

export function getChapter(db: Db, id: string): Chapter | undefined {
  const r = db.get<ChapterRow>('SELECT * FROM chapters WHERE id = ?', id);
  return r ? toChapter(r) : undefined;
}

export function listChapters(db: Db, projectId: string): Chapter[] {
  return db
    .all<ChapterRow>(
      `SELECT c.* FROM chapters c JOIN volumes v ON v.id = c.volumeId
       WHERE v.projectId = ? ORDER BY v.idx, c.idx`,
      projectId,
    )
    .map(toChapter);
}

export function updateChapter(
  db: Db,
  id: string,
  patch: { title?: string; status?: Chapter['status']; targetWords?: number | null },
): void {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  if (patch.title !== undefined) {
    sets.push('title = ?');
    vals.push(patch.title);
  }
  if (patch.status !== undefined) {
    sets.push('status = ?');
    vals.push(patch.status);
  }
  if (patch.targetWords !== undefined) {
    sets.push('targetWords = ?');
    vals.push(patch.targetWords);
  }
  if (!sets.length) return;
  db.run(`UPDATE chapters SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
}

/* ------------------------------- 场景 ------------------------------- */

export function createScene(db: Db, input: { chapterId: string; title?: string }): Scene {
  const idx = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM scenes WHERE chapterId = ?', input.chapterId)!.c;
  const s: Scene = {
    id: uid(),
    chapterId: input.chapterId,
    idx,
    title: input.title ?? null,
    status: 'draft',
  };
  db.run(
    'INSERT INTO scenes (id, chapterId, idx, title, status) VALUES (?,?,?,?,?)',
    s.id,
    s.chapterId,
    s.idx,
    s.title,
    s.status,
  );
  return s;
}

export function getScene(db: Db, id: string): Scene | undefined {
  return db.get<Scene>('SELECT * FROM scenes WHERE id = ?', id);
}

export function listScenes(db: Db, chapterId: string): Scene[] {
  return db.all<Scene>('SELECT * FROM scenes WHERE chapterId = ? ORDER BY idx', chapterId);
}

/** 作品下的第一个场景：新作品落地时直接把光标放进去，别让人先点三层 */
export function firstSceneOfProject(db: Db, projectId: string): Scene | undefined {
  return db.get<Scene>(
    `SELECT s.* FROM scenes s
     JOIN chapters c ON c.id = s.chapterId
     JOIN volumes v ON v.id = c.volumeId
     WHERE v.projectId = ? ORDER BY v.idx, c.idx, s.idx LIMIT 1`,
    projectId,
  );
}

/**
 * 删掉一场，以及它名下的一切。
 *
 * 为什么需要它：快照恢复只覆盖**位置上已经存在的场**（它按章/场序号对齐），
 * 编排新建出来的场在旧快照里根本不存在，恢复不会动它们。
 * 所以「回滚这次编排」= 恢复快照 + 把这次新建的场整个删掉，两件事缺一不可。
 *
 * 外键级联要 `PRAGMA foreign_keys=ON` 才生效，这里不指望那个开关，显式删一遍。
 */
export function deleteScene(db: Db, sceneId: string): void {
  db.tx(() => {
    const turns = db.all<{ id: string }>('SELECT id FROM turns WHERE sceneId = ?', sceneId);
    for (const t of turns) {
      db.run('DELETE FROM beats WHERE turnId = ?', t.id);
      db.run('DELETE FROM invocations WHERE turnId = ?', t.id);
    }
    db.run('DELETE FROM turns WHERE sceneId = ?', sceneId);
    db.run('DELETE FROM blocks WHERE sceneId = ?', sceneId);
    db.run('DELETE FROM versions WHERE sceneId = ?', sceneId);
    db.run('DELETE FROM summaries WHERE sceneId = ?', sceneId);
    db.run('DELETE FROM scenes WHERE id = ?', sceneId);
  });
}

/* ------------------------------- 气泡 / 轮次 ------------------------------- */

interface BlockRow {
  id: string;
  sceneId: string;
  idx: number;
  role: string;
  kind: string;
  text: string;
  turnId: string | null;
  retracted: number;
  createdAt: number;
}

const toBlock = (r: BlockRow): Block => ({
  id: r.id,
  sceneId: r.sceneId,
  idx: r.idx,
  role: r.role as Block['role'],
  kind: r.kind as Block['kind'],
  text: r.text,
  turnId: r.turnId ?? undefined,
  retracted: r.retracted === 1,
  createdAt: r.createdAt,
});

export function listBlocks(db: Db, sceneId: string, opts: { includeRetracted?: boolean } = {}): Block[] {
  const q = opts.includeRetracted
    ? 'SELECT * FROM blocks WHERE sceneId = ? ORDER BY idx'
    : 'SELECT * FROM blocks WHERE sceneId = ? AND retracted = 0 ORDER BY idx';
  return db.all<BlockRow>(q, sceneId).map(toBlock);
}

export function appendBlock(
  db: Db,
  input: {
    sceneId: string;
    role: Block['role'];
    kind: Block['kind'];
    text: string;
    turnId?: string;
  },
): Block {
  const idx =
    db.get<{ m: number | null }>('SELECT MAX(idx) AS m FROM blocks WHERE sceneId = ?', input.sceneId)!.m ?? -1;
  const row: Block = {
    id: uid(),
    sceneId: input.sceneId,
    idx: idx + 1,
    role: input.role,
    kind: input.kind,
    text: input.text,
    turnId: input.turnId,
    createdAt: n(),
  };
  db.run(
    'INSERT INTO blocks (id, sceneId, idx, role, kind, text, turnId, retracted, createdAt) VALUES (?,?,?,?,?,?,?,0,?)',
    row.id,
    row.sceneId,
    row.idx,
    row.role,
    row.kind,
    row.text,
    row.turnId ?? null,
    row.createdAt,
  );
  return row;
}

/**
 * 在指定位置插入一批正文块，并把插入点之后的块顺次后移。
 *
 * 用于「把导入资料注入正文」：用户挑一个落点（最前 / 最后 / 某一块之后），
 * 资料切成几段就插几块，后续块的 idx 整体后移，保证正文顺序不变。
 * 整段在一个事务里，中途出错不会留下半截插入。
 *
 * pos 的三种形式：'start'、'end'、`'after:<blockId>'`（跟在某块后面）。
 * 传入的 entries 不带 idx，由这里按落点分配——调用方不用操心全局顺序。
 */
export function insertBlocksAt(
  db: Db,
  sceneId: string,
  entries: { role: Block['role']; kind: Block['kind']; text: string; turnId?: string }[],
  pos: string,
): Block[] {
  return db.tx(() => {
    const all = listBlocks(db, sceneId, { includeRetracted: true });
    let at = all.length; // 默认插到最后
    if (pos === 'start') {
      at = 0;
    } else if (pos.startsWith('after:')) {
      const afterId = pos.slice('after:'.length);
      const i = all.findIndex((b) => b.id === afterId);
      if (i >= 0) at = i + 1;
    }
    // 先把 >= at 的块后移，腾出 entries.length 个空位；倒序避免 idx 撞车
    for (let i = all.length - 1; i >= at; i--) {
      db.run('UPDATE blocks SET idx = ? WHERE id = ?', all[i].idx + entries.length, all[i].id);
    }
    const now = n();
    const made: Block[] = [];
    for (let k = 0; k < entries.length; k++) {
      const e = entries[k];
      const row: Block = {
        id: uid(),
        sceneId,
        idx: at + k,
        role: e.role,
        kind: e.kind,
        text: e.text,
        turnId: e.turnId,
        createdAt: now,
      };
      db.run(
        'INSERT INTO blocks (id, sceneId, idx, role, kind, text, turnId, retracted, createdAt) VALUES (?,?,?,?,?,?,?,0,?)',
        row.id,
        row.sceneId,
        row.idx,
        row.role,
        row.kind,
        row.text,
        row.turnId ?? null,
        row.createdAt,
      );
      made.push(row);
    }
    return made;
  });
}

export function getBlock(db: Db, id: string): Block | undefined {
  const r = db.get<BlockRow>('SELECT * FROM blocks WHERE id = ?', id);
  return r ? toBlock(r) : undefined;
}

/** 章属于哪部作品：审稿、改写这类按章走的入口要用 */
export function projectIdOfChapter(db: Db, chapterId: string): string | null {
  const r = db.get<{ projectId: string }>(
    `SELECT v.projectId AS projectId FROM chapters c
     JOIN volumes v ON v.id = c.volumeId
     WHERE c.id = ?`,
    chapterId,
  );
  return r?.projectId ?? null;
}

export function updateBlockText(db: Db, id: string, text: string): void {
  db.run('UPDATE blocks SET text = ? WHERE id = ?', text, id);
}

/**
 * 丢弃候选：只改标记，不删。
 * 换到第三版时想找回第一版，是写作者的常规动作——删了就永远找不回。
 */
export function setBlockRetracted(db: Db, id: string, retracted: boolean): void {
  db.run('UPDATE blocks SET retracted = ? WHERE id = ?', b(retracted), id);
}

export function deleteBlock(db: Db, id: string): void {
  db.run('DELETE FROM blocks WHERE id = ?', id);
}

/**
 * 清空某一场里所有注入的资料块（role='note'），供"整份重新注入"时先删旧的。
 * 不做 idx 重排——idx 有空洞不影响 ORDER BY，也不影响 seamTail 取最后一段。
 * 只碰 note 块，AI 生成的正文一律不动。
 */
export function clearInjectedBlocks(db: Db, sceneId: string): void {
  db.run("DELETE FROM blocks WHERE sceneId = ? AND role = 'note'", sceneId);
}

interface TurnRow {
  id: string;
  sceneId: string;
  idx: number;
  mode: string;
  input: string;
  strength: string;
  segments: number;
  targetWords: number;
  briefBlockId: string | null;
  model: string | null;
  params: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  cost: number | null;
  accepted: number;
  createdAt: number;
}

const toTurn = (r: TurnRow): Turn => ({
  id: r.id,
  sceneId: r.sceneId,
  idx: r.idx,
  mode: r.mode as Turn['mode'],
  input: r.input,
  strength: r.strength as Turn['strength'],
  segments: (r.segments >= 3 ? 3 : r.segments >= 2 ? 2 : 1) as 1 | 2 | 3,
  targetWords: r.targetWords,
  briefBlockId: r.briefBlockId,
  model: r.model,
  params: r.params,
  promptTokens: r.promptTokens,
  completionTokens: r.completionTokens,
  cost: r.cost,
  accepted: r.accepted === 1,
  createdAt: r.createdAt,
});

export function createTurn(
  db: Db,
  input: Omit<Turn, 'id' | 'idx' | 'createdAt' | 'accepted' | 'promptTokens' | 'completionTokens' | 'cost'> & {
    /** 由调用方指定（生成入口先建 turn 再流式推事件，必须提前知道 id） */
    id?: string;
    idx?: number;
  },
): Turn {
  const idx =
    input.idx ??
    (db.get<{ m: number | null }>('SELECT MAX(idx) AS m FROM turns WHERE sceneId = ?', input.sceneId)!.m ?? -1) + 1;
  const id = uid();
  db.run(
    `INSERT INTO turns (id, sceneId, idx, mode, input, strength, segments, targetWords, briefBlockId, model, params, accepted, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?)`,
    id,
    input.sceneId,
    idx,
    input.mode,
    input.input,
    input.strength,
    input.segments,
    input.targetWords,
    input.briefBlockId ?? null,
    input.model ?? null,
    input.params ?? null,
    n(),
  );
  return getTurn(db, id)!;
}

export function getTurn(db: Db, id: string): Turn | undefined {
  const r = db.get<TurnRow>('SELECT * FROM turns WHERE id = ?', id);
  return r ? toTurn(r) : undefined;
}

export function listTurns(db: Db, sceneId: string): Turn[] {
  return db.all<TurnRow>('SELECT * FROM turns WHERE sceneId = ? ORDER BY idx', sceneId).map(toTurn);
}

export function finishTurn(
  db: Db,
  id: string,
  usage: { promptTokens: number; completionTokens: number; cost: number },
): void {
  db.run(
    'UPDATE turns SET promptTokens = ?, completionTokens = ?, cost = ? WHERE id = ?',
    usage.promptTokens,
    usage.completionTokens,
    usage.cost,
    id,
  );
}

export function setTurnAccepted(db: Db, id: string, accepted: boolean): void {
  db.run('UPDATE turns SET accepted = ? WHERE id = ?', b(accepted), id);
}

/* ------------------------------- 要点 ------------------------------- */

export function replaceBeats(db: Db, turnId: string, beats: Beat[]): void {
  db.tx(() => {
    db.run('DELETE FROM beats WHERE turnId = ?', turnId);
    for (const x of beats) {
      db.run(
        'INSERT INTO beats (id, turnId, idx, text, kind, must, landed, evidenceBlockId) VALUES (?,?,?,?,?,?,?,?)',
        x.id,
        turnId,
        x.idx,
        x.text,
        x.kind ?? null,
        b(x.must),
        x.landed ?? 'unknown',
        x.evidenceBlockId ?? null,
      );
    }
  });
}

export function listBeats(db: Db, turnId: string): (Beat & { turnId: string })[] {
  return db
    .all<{
      id: string;
      turnId: string;
      idx: number;
      text: string;
      kind: string | null;
      must: number;
      landed: string;
      evidenceBlockId: string | null;
    }>('SELECT * FROM beats WHERE turnId = ? ORDER BY idx', turnId)
    .map((r) => ({
      id: r.id,
      turnId: r.turnId,
      idx: r.idx,
      text: r.text,
      kind: (r.kind ?? undefined) as Beat['kind'],
      must: r.must === 1,
      landed: r.landed as Beat['landed'],
      evidenceBlockId: r.evidenceBlockId ?? undefined,
    }));
}

export function markBeatLanded(db: Db, beatId: string, landed: Beat['landed']): void {
  db.run('UPDATE beats SET landed = ? WHERE id = ?', landed ?? 'unknown', beatId);
}

/* ------------------------------- 配置 ------------------------------- */

export function listSettings(db: Db, projectId?: string): SettingRow[] {
  const rows = db.all<{ scope: string; refId: string; key: string; value: string | null; inherit: number }>(
    'SELECT * FROM settings',
  );
  return rows
    .filter((r) => r.scope === 'app' || (projectId ? r.refId === projectId : true))
    .map((r) => ({
      scope: r.scope as SettingRow['scope'],
      refId: r.refId,
      key: r.key,
      value: r.value === null ? null : safeJson(r.value),
      inherit: r.inherit === 1,
    }));
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

export function upsertSetting(
  db: Db,
  scope: SettingRow['scope'],
  refId: string,
  key: string,
  value: unknown,
  inherit: boolean,
): void {
  // 恢复继承时不动 value：用户手滑恢复错了，还能看到上一版填的是什么
  if (inherit && value === undefined) {
    db.run(
      `INSERT INTO settings (scope, refId, key, value, inherit) VALUES (?,?,?,NULL,1)
       ON CONFLICT(scope, refId, key) DO UPDATE SET inherit = 1`,
      scope,
      refId,
      key,
    );
    return;
  }
  db.run(
    `INSERT INTO settings (scope, refId, key, value, inherit) VALUES (?,?,?,?,?)
     ON CONFLICT(scope, refId, key) DO UPDATE SET value = excluded.value, inherit = excluded.inherit`,
    scope,
    refId,
    key,
    JSON.stringify(value ?? null),
    b(inherit),
  );
}

/** 一次提交一批改动：同一个事务里写，避免界面看到"改了一半"的配置 */
export function upsertSettings(
  db: Db,
  rows: { scope: SettingRow['scope']; refId: string; key: string; value: unknown; inherit: boolean }[],
): void {
  db.tx(() => {
    for (const r of rows) upsertSetting(db, r.scope, r.refId, r.key, r.value, r.inherit);
  });
}

/* ------------------------------- 版本 ------------------------------- */

export function snapshotScene(db: Db, sceneId: string, reason: string, turnId?: string): string {
  const blocks = listBlocks(db, sceneId, { includeRetracted: true });
  const id = uid();
  db.run(
    'INSERT INTO versions (id, sceneId, turnId, snapshot, reason, createdAt) VALUES (?,?,?,?,?,?)',
    id,
    sceneId,
    turnId ?? null,
    JSON.stringify(blocks),
    reason,
    n(),
  );
  return id;
}

export function listVersions(
  db: Db,
  sceneId: string,
): { id: string; reason: string | null; createdAt: number; turnId: string | null; count: number }[] {
  return db
    .all<{ id: string; reason: string | null; createdAt: number; turnId: string | null; snapshot: string }>(
      'SELECT * FROM versions WHERE sceneId = ? ORDER BY createdAt DESC LIMIT 50',
      sceneId,
    )
    .map((r) => ({
      id: r.id,
      reason: r.reason,
      createdAt: r.createdAt,
      turnId: r.turnId,
      count: (safeJson(r.snapshot) as unknown[]).length,
    }));
}

/** 回退：把快照里的块整批写回（先删后插，idx 保留原样） */
export function restoreVersion(db: Db, versionId: string): Block[] {
  return db.tx(() => {
    const row = db.get<{ sceneId: string; snapshot: string; turnId: string | null }>(
      'SELECT sceneId, snapshot, turnId FROM versions WHERE id = ?',
      versionId,
    );
    if (!row) throw new Error('版本不存在');
    const blocks = safeJson(row.snapshot) as Block[];
    db.run('DELETE FROM blocks WHERE sceneId = ?', row.sceneId);
    for (const x of blocks) {
      db.run(
        'INSERT INTO blocks (id, sceneId, idx, role, kind, text, turnId, retracted, createdAt) VALUES (?,?,?,?,?,?,?,?,?)',
        x.id,
        row.sceneId,
        x.idx,
        x.role,
        x.kind,
        x.text,
        x.turnId ?? null,
        b(x.retracted),
        x.createdAt,
      );
    }
    return blocks;
  });
}

/* ------------------------------- 用量 ------------------------------- */

export function recordInvocation(db: Db, inv: Omit<Invocation, 'id'>): void {
  db.run(
    `INSERT INTO invocations (id, turnId, segmentIdx, ts, role, model, promptTokens, completionTokens, cachedTokens, cost, latency, finishReason, ok, error)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    uid(),
    inv.turnId,
    inv.segmentIdx,
    inv.ts,
    inv.role,
    inv.model,
    inv.promptTokens,
    inv.completionTokens,
    inv.cachedTokens,
    inv.cost,
    inv.latency,
    inv.finishReason,
    b(inv.ok),
    inv.error,
  );
}

export function sumInvocationForTurn(db: Db, turnId: string): { prompt: number; completion: number; cost: number } {
  const r = db.get<{ p: number | null; c: number | null; cost: number | null }>(
    'SELECT SUM(promptTokens) AS p, SUM(completionTokens) AS c, SUM(cost) AS cost FROM invocations WHERE turnId = ?',
    turnId,
  );
  return { prompt: r?.p ?? 0, completion: r?.c ?? 0, cost: r?.cost ?? 0 };
}

export interface PriceRow {
  inputPerM: number;
  outputPerM: number;
  cachedInputPerM: number;
  currency: string;
  fxRate: number;
}

export function priceOf(db: Db, provider: string, model: string): PriceRow {
  return (
    db.get<PriceRow>(
      'SELECT inputPerM, outputPerM, cachedInputPerM, currency, fxRate FROM pricing WHERE provider = ? AND model = ?',
      provider,
      model,
    ) ?? { inputPerM: 0, outputPerM: 0, cachedInputPerM: 0, currency: 'CNY', fxRate: 1 }
  );
}

/**
 * 按模型名查单价，查不到就返回 null。
 *
 * 生成时拿不到"这一轮用的是哪个提供商"——turn 里只存了模型名，所以调用方
 * 以前写死 `priceOf(db, 'deepseek', model)`：换用别家模型时查不到行，单价全 0，
 * 界面上于是显示"¥0.0000"。那看着像免费，其实是**没算**。
 *
 * 现在先按（提供商 + 模型）精确查，没有再退到"任何提供商只要模型名对得上"。
 * 返回 null 而不是一串 0，是为了让调用方能说出一句"没配单价"，
 * 而不是默默把 0 当成真价格。
 */
export function priceOfModel(db: Db, model: string, provider?: string): PriceRow | null {
  const cols = 'inputPerM, outputPerM, cachedInputPerM, currency, fxRate';
  if (provider) {
    const exact = db.get<PriceRow>(`SELECT ${cols} FROM pricing WHERE provider = ? AND model = ?`, provider, model);
    if (exact) return exact;
  }
  return db.get<PriceRow>(`SELECT ${cols} FROM pricing WHERE model = ? LIMIT 1`, model) ?? null;
}

/* ------------------------------- 导出用的整树 ------------------------------- */

/**
 * 一次把整部作品的成稿结构拉出来。
 *
 * 为什么不复用 listBlocks：导出要的是"章 → 场景 → 正文段落"，
 * 一百个场景逐个查库会变成一百次往返。这里两条 SQL 拼装完事。
 */
export function loadExportProject(db: Db, projectId: string): ExportProject | undefined {
  const p = getProject(db, projectId);
  if (!p) return undefined;
  const chapters = db.all<{ id: string; idx: number; title: string | null }>(
    `SELECT c.id, c.idx, c.title FROM chapters c JOIN volumes v ON v.id = c.volumeId
     WHERE v.projectId = ? ORDER BY v.idx, c.idx`,
    projectId,
  );
  const scenes = db.all<{ id: string; chapterId: string; idx: number; title: string | null }>(
    `SELECT s.id, s.chapterId, s.idx, s.title FROM scenes s
     JOIN chapters c ON c.id = s.chapterId JOIN volumes v ON v.id = c.volumeId
     WHERE v.projectId = ? ORDER BY v.idx, c.idx, s.idx`,
    projectId,
  );
  const blocks = db.all<BlockRow>(
    `SELECT b.* FROM blocks b
     JOIN scenes s ON s.id = b.sceneId
     JOIN chapters c ON c.id = s.chapterId
     JOIN volumes v ON v.id = c.volumeId
     WHERE v.projectId = ? AND b.retracted = 0 ORDER BY v.idx, c.idx, s.idx, b.idx`,
    projectId,
  );
  const byScene = new Map<string, Block[]>();
  for (const r of blocks) {
    const blk = toBlock(r);
    const list = byScene.get(blk.sceneId) ?? [];
    list.push(blk);
    byScene.set(blk.sceneId, list);
  }

  return {
    title: p.title,
    synopsis: p.synopsis,
    pov: p.pov,
    updatedAt: p.updatedAt,
    chapters: chapters.map((c) => ({
      idx: c.idx,
      title: c.title ?? undefined,
      scenes: scenes
        .filter((s) => s.chapterId === c.id)
        .map((s) => ({
          title: s.title ?? undefined,
          blocks: (byScene.get(s.id) ?? []).map((x) => ({
            role: x.role,
            kind: x.kind,
            text: x.text,
            retracted: x.retracted,
          })),
        })),
    })),
  };
}

/* ------------------------------- 设定库 ------------------------------- */

interface LoreRow {
  id: string;
  projectId: string;
  kind: string;
  title: string;
  keys: string;
  trigger: string;
  body: string;
  priority: number;
  enabled: number;
  createdAt: number;
  updatedAt: number;
}

function parseKeys(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  } catch {
    return [];
  }
}

const toLore = (r: LoreRow): LoreEntry => ({
  id: r.id,
  projectId: r.projectId,
  // 库里可能留着旧版本写进去的值；认不出来就退回默认，别让整个列表炸掉
  kind: isLoreKind(r.kind) ? r.kind : 'setting',
  title: r.title,
  keys: parseKeys(r.keys),
  trigger: isLoreTrigger(r.trigger) ? r.trigger : 'auto',
  body: r.body,
  priority: r.priority,
  enabled: Boolean(r.enabled),
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

export function listLore(db: Db, projectId: string): LoreEntry[] {
  return db
    .all<LoreRow>(
      `SELECT * FROM lore_entries WHERE projectId = ?
       ORDER BY priority DESC, updatedAt DESC, createdAt ASC`,
      projectId,
    )
    .map(toLore);
}

/** 生成时就取启用的那部分，禁用的不必在内存里再筛一遍 */
export function listEnabledLore(db: Db, projectId: string): LoreEntry[] {
  return db
    .all<LoreRow>(
      `SELECT * FROM lore_entries WHERE projectId = ? AND enabled = 1
       ORDER BY priority DESC, updatedAt DESC, createdAt ASC`,
      projectId,
    )
    .map(toLore);
}

export function getLore(db: Db, id: string): LoreEntry | undefined {
  const r = db.get<LoreRow>('SELECT * FROM lore_entries WHERE id = ?', id);
  return r ? toLore(r) : undefined;
}

export interface LoreInput {
  kind?: LoreKind;
  title?: string;
  keys?: string[];
  trigger?: LoreTrigger;
  body?: string;
  priority?: number;
  enabled?: boolean;
}

export function createLore(db: Db, projectId: string, input: LoreInput): LoreEntry {
  const now = n();
  const id = uid();
  db.run(
    `INSERT INTO lore_entries (id, projectId, kind, title, keys, trigger, body, priority, enabled, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    projectId,
    input.kind ?? 'setting',
    (input.title ?? '').trim() || '未命名条目',
    JSON.stringify(input.keys ?? []),
    input.trigger ?? 'auto',
    input.body ?? '',
    Math.round(input.priority ?? 0),
    input.enabled === false ? 0 : 1,
    now,
    now,
  );
  return getLore(db, id)!;
}

/**
 * 改条目。只写传进来的字段——「保存后清空关键词」与「没传关键词」是两件事，
 * 用 undefined 判断，不能用 `||` 兜底，否则永远改不掉已有值。
 */
export function updateLore(db: Db, id: string, patch: Partial<LoreInput>): LoreEntry | undefined {
  const cur = getLore(db, id);
  if (!cur) return undefined;
  const next = {
    kind: patch.kind ?? cur.kind,
    title: patch.title !== undefined ? patch.title.trim() || '未命名条目' : cur.title,
    keys: patch.keys ?? cur.keys,
    trigger: patch.trigger ?? cur.trigger,
    body: patch.body ?? cur.body,
    priority: patch.priority !== undefined ? Math.round(patch.priority) : cur.priority,
    enabled: patch.enabled ?? cur.enabled,
  };
  db.run(
    `UPDATE lore_entries SET kind = ?, title = ?, keys = ?, trigger = ?, body = ?, priority = ?, enabled = ?, updatedAt = ?
     WHERE id = ?`,
    next.kind,
    next.title,
    JSON.stringify(next.keys),
    next.trigger,
    next.body,
    next.priority,
    next.enabled ? 1 : 0,
    n(),
    id,
  );
  return getLore(db, id);
}

export function deleteLore(db: Db, id: string): void {
  db.run('DELETE FROM lore_entries WHERE id = ?', id);
}

/** 设定随作品走：删作品时级联删；这里给测试与「清空设定」用 */
export function deleteLoreOfProject(db: Db, projectId: string): number {
  const before = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM lore_entries WHERE projectId = ?', projectId)!.c;
  db.run('DELETE FROM lore_entries WHERE projectId = ?', projectId);
  return before;
}

/* ------------------------------- 记忆 ------------------------------- */

interface StateRow {
  id: string;
  projectId: string;
  name: string;
  chapterIdx: number;
  state: string;
  alive: number;
  createdAt: number;
}

const toState = (r: StateRow): CharacterStateSnapshot => ({
  id: r.id,
  projectId: r.projectId,
  name: r.name,
  chapterIdx: r.chapterIdx,
  state: r.state,
  alive: Boolean(r.alive),
  createdAt: r.createdAt,
});

/**
 * 场景所在的章序号。
 *
 * 记忆全靠这个数：写第几章、取第几章的状态、哪条线索到期。
 * 一次 join 拿到，比让调用方自己拼（chapters.idx 是章内序号，卷与卷之间会重复）稳。
 */
/** 场景属于哪部作品。摘要在接受轮次时落库，那时手上只有 sceneId */
export function projectIdOfScene(db: Db, sceneId: string): string | null {
  const r = db.get<{ projectId: string }>(
    `SELECT v.projectId AS projectId FROM scenes s
     JOIN chapters c ON c.id = s.chapterId
     JOIN volumes v ON v.id = c.volumeId
     WHERE s.id = ?`,
    sceneId,
  );
  return r?.projectId ?? null;
}

export function chapterIdxOfScene(db: Db, sceneId: string): number {
  const at = db.get<{ projectId: string; volumeIdx: number; chapterIdx: number }>(
    `SELECT v.projectId AS projectId, v.idx AS volumeIdx, c.idx AS chapterIdx
     FROM scenes s
     JOIN chapters c ON c.id = s.chapterId
     JOIN volumes v ON v.id = c.volumeId
     WHERE s.id = ?`,
    sceneId,
  );
  if (!at) return 0;
  // 卷内 idx 每卷从 0 起，会重复；所以"全书第几章"要按 (卷序号, 章序号) 一起数
  const before = db.get<{ c: number }>(
    `SELECT COUNT(*) AS c
     FROM chapters c2 JOIN volumes v2 ON v2.id = c2.volumeId
     WHERE v2.projectId = ? AND (v2.idx < ? OR (v2.idx = ? AND c2.idx < ?))`,
    at.projectId,
    at.volumeIdx,
    at.volumeIdx,
    at.chapterIdx,
  );
  return before?.c ?? 0;
}

export function listStates(db: Db, projectId: string): CharacterStateSnapshot[] {
  return db
    .all<StateRow>('SELECT * FROM character_states WHERE projectId = ? ORDER BY chapterIdx ASC, createdAt ASC', projectId)
    .map(toState);
}

export function addState(
  db: Db,
  projectId: string,
  input: { name: string; state: string; chapterIdx: number; alive?: boolean },
): CharacterStateSnapshot {
  const id = uid();
  db.run(
    'INSERT INTO character_states (id, projectId, name, chapterIdx, state, alive, createdAt) VALUES (?,?,?,?,?,?,?)',
    id,
    projectId,
    input.name.trim(),
    Math.max(0, Math.round(input.chapterIdx)),
    input.state.trim(),
    input.alive === false ? 0 : 1,
    n(),
  );
  return toState(db.get<StateRow>('SELECT * FROM character_states WHERE id = ?', id)!);
}

export function deleteState(db: Db, id: string): void {
  db.run('DELETE FROM character_states WHERE id = ?', id);
}

interface ThreadRow {
  id: string;
  projectId: string;
  title: string;
  detail: string;
  status: string;
  openedAt: number;
  dueAt: number | null;
  resolvedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

const toThread = (r: ThreadRow): StoryThread => ({
  id: r.id,
  projectId: r.projectId,
  title: r.title,
  detail: r.detail,
  status: isThreadStatus(r.status) ? r.status : 'open',
  openedAt: r.openedAt,
  dueAt: r.dueAt ?? null,
  resolvedAt: r.resolvedAt ?? null,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

export function listThreads(db: Db, projectId: string): StoryThread[] {
  return db
    .all<ThreadRow>('SELECT * FROM threads WHERE projectId = ? ORDER BY status ASC, dueAt IS NULL, dueAt ASC, createdAt ASC', projectId)
    .map(toThread);
}

export function createThread(
  db: Db,
  projectId: string,
  input: { title: string; detail?: string; openedAt: number; dueAt?: number | null },
): StoryThread {
  const now = n();
  const id = uid();
  db.run(
    `INSERT INTO threads (id, projectId, title, detail, status, openedAt, dueAt, resolvedAt, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    id,
    projectId,
    input.title.trim() || '未命名线索',
    input.detail ?? '',
    'open',
    Math.max(0, Math.round(input.openedAt)),
    input.dueAt === undefined || input.dueAt === null ? null : Math.round(input.dueAt),
    null,
    now,
    now,
  );
  return toThread(db.get<ThreadRow>('SELECT * FROM threads WHERE id = ?', id)!);
}

export function updateThread(
  db: Db,
  id: string,
  patch: { title?: string; detail?: string; status?: ThreadStatus; dueAt?: number | null; resolvedAt?: number | null },
): StoryThread | undefined {
  const cur = db.get<ThreadRow>('SELECT * FROM threads WHERE id = ?', id);
  if (!cur) return undefined;
  const status = patch.status ?? (isThreadStatus(cur.status) ? cur.status : 'open');
  db.run(
    `UPDATE threads SET title = ?, detail = ?, status = ?, dueAt = ?, resolvedAt = ?, updatedAt = ? WHERE id = ?`,
    patch.title !== undefined ? patch.title.trim() || cur.title : cur.title,
    patch.detail ?? cur.detail,
    status,
    patch.dueAt !== undefined ? patch.dueAt : cur.dueAt,
    // 收线时自动记"第几章收的"，界面与体检都要用
    patch.resolvedAt !== undefined ? patch.resolvedAt : status === 'resolved' ? (cur.resolvedAt ?? null) : null,
    n(),
    id,
  );
  return toThread(db.get<ThreadRow>('SELECT * FROM threads WHERE id = ?', id)!);
}

export function deleteThread(db: Db, id: string): void {
  db.run('DELETE FROM threads WHERE id = ?', id);
}

interface SummaryRow {
  id: string;
  projectId: string;
  sceneId: string;
  chapterIdx: number;
  text: string;
  chars: number;
  source: string;
  createdAt: number;
}

const toSummary = (r: SummaryRow): SceneSummary => ({
  id: r.id,
  projectId: r.projectId,
  sceneId: r.sceneId,
  chapterIdx: r.chapterIdx,
  text: r.text,
  chars: r.chars,
  source: r.source === 'model' ? 'model' : 'local',
  createdAt: r.createdAt,
});

export function listSummaries(db: Db, projectId: string): SceneSummary[] {
  return db
    .all<SummaryRow>('SELECT * FROM summaries WHERE projectId = ? ORDER BY chapterIdx ASC, createdAt ASC', projectId)
    .map(toSummary);
}

/** 一个场景一条，重算就覆写——摘要是给下一轮看的，不需要历史版本 */
export function upsertSummary(
  db: Db,
  input: { projectId: string; sceneId: string; chapterIdx: number; text: string; source?: 'local' | 'model' },
): SceneSummary {
  const id = uid();
  db.run(
    `INSERT INTO summaries (id, projectId, sceneId, chapterIdx, text, chars, source, createdAt)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(sceneId) DO UPDATE SET
       text = excluded.text, chars = excluded.chars, source = excluded.source,
       chapterIdx = excluded.chapterIdx, createdAt = excluded.createdAt`,
    id,
    input.projectId,
    input.sceneId,
    Math.max(0, Math.round(input.chapterIdx)),
    input.text.trim(),
    input.text.trim().length,
    input.source ?? 'local',
    n(),
  );
  return toSummary(db.get<SummaryRow>('SELECT * FROM summaries WHERE sceneId = ?', input.sceneId)!);
}

export function deleteSummary(db: Db, sceneId: string): void {
  db.run('DELETE FROM summaries WHERE sceneId = ?', sceneId);
}

/* ------------------------------- 存档 ------------------------------- */

interface SnapshotRow {
  id: string;
  projectId: string;
  label: string;
  reason: string;
  chars: number;
  blocks: number;
  data: string;
  createdAt: number;
}

export interface SnapshotMeta {
  id: string;
  projectId: string;
  label: string;
  reason: string;
  chars: number;
  blocks: number;
  createdAt: number;
}

const toSnapshotMeta = (r: SnapshotRow): SnapshotMeta => ({
  id: r.id,
  projectId: r.projectId,
  label: r.label,
  reason: r.reason,
  chars: r.chars,
  blocks: r.blocks,
  createdAt: r.createdAt,
});

/**
 * 把整本书摊成快照。
 *
 * 排序必须用 (卷序号, 章序号, 场序号, 块序号)：章 idx 每卷从 0 起会重复，
 * 只按 chapters.idx 排会把第二卷的第一章排到第一卷第一章前面。
 */
export function projectSnapshotData(db: Db, projectId: string): SnapshotData {
  const chapters = db.all<{ id: string; title: string | null }>(
    `SELECT c.id AS id, c.title AS title
     FROM chapters c JOIN volumes v ON v.id = c.volumeId
     WHERE v.projectId = ?
     ORDER BY v.idx ASC, c.idx ASC`,
    projectId,
  );
  return {
    chapters: chapters.map((c) => ({
      title: c.title,
      scenes: db
        .all<{ id: string; title: string | null }>('SELECT id, title FROM scenes WHERE chapterId = ? ORDER BY idx ASC', c.id)
        .map((s) => ({
          title: s.title,
          blocks: listBlocks(db, s.id, { includeRetracted: true }).map((x) => ({
            role: x.role,
            kind: x.kind,
            text: x.text,
            retracted: x.retracted,
          })),
        })),
    })),
  };
}

export function createProjectSnapshot(
  db: Db,
  projectId: string,
  opts: { label?: string; reason?: string } = {},
): SnapshotMeta {
  const data = projectSnapshotData(db, projectId);
  const { chars, blocks } = snapshotChars(data);
  const id = uid();
  const label = (opts.label ?? '').trim() || defaultSnapshotLabel(data, chars);
  db.run(
    'INSERT INTO snapshots (id, projectId, label, reason, chars, blocks, data, createdAt) VALUES (?,?,?,?,?,?,?,?)',
    id,
    projectId,
    label,
    opts.reason ?? 'manual',
    chars,
    blocks,
    JSON.stringify(data),
    n(),
  );
  return toSnapshotMeta(db.get<SnapshotRow>('SELECT * FROM snapshots WHERE id = ?', id)!);
}

export function listProjectSnapshots(db: Db, projectId: string): SnapshotMeta[] {
  return db
    .all<SnapshotRow>('SELECT * FROM snapshots WHERE projectId = ? ORDER BY createdAt DESC LIMIT 60', projectId)
    .map(toSnapshotMeta);
}

export function getProjectSnapshot(db: Db, id: string): { meta: SnapshotMeta; data: SnapshotData } | null {
  const r = db.get<SnapshotRow>('SELECT * FROM snapshots WHERE id = ?', id);
  if (!r) return null;
  return { meta: toSnapshotMeta(r), data: safeJson(r.data) as SnapshotData };
}

export function deleteProjectSnapshot(db: Db, id: string): void {
  db.run('DELETE FROM snapshots WHERE id = ?', id);
}

/**
 * 按位置恢复。
 *
 * 只写正文块，不重建场：重建会换掉全部 id，轮次、要点、调用记录全成孤儿。
 * 多出来的正文块删掉（快照里没有就是当时不存在），少的部分补新块（turnId 留空）。
 */
export function restoreProjectSnapshot(
  db: Db,
  projectId: string,
  snapshotId: string,
): { restored: number; removed: number; created: number } {
  const snap = getProjectSnapshot(db, snapshotId);
  if (!snap) throw new Error('快照不存在');
  return db.tx(() => {
    let restored = 0;
    let removed = 0;
    let created = 0;

    const liveChapters = db.all<{ id: string }>(
      `SELECT c.id AS id FROM chapters c JOIN volumes v ON v.id = c.volumeId
       WHERE v.projectId = ? ORDER BY v.idx ASC, c.idx ASC`,
      projectId,
    );

    snap.data.chapters.forEach((ch, ci) => {
      const liveChapter = liveChapters[ci];
      if (!liveChapter) return;
      const liveScenes = db.all<{ id: string }>('SELECT id FROM scenes WHERE chapterId = ? ORDER BY idx ASC', liveChapter.id);

      ch.scenes.forEach((sc, si) => {
        const liveScene = liveScenes[si];
        if (!liveScene) return;
        const want = sc.blocks.filter((b) => b.kind === 'prose' && !b.retracted).map((b) => b.text);
        const cur = listBlocks(db, liveScene.id, { includeRetracted: true }).filter((b) => b.kind === 'prose');

        want.forEach((text, i) => {
          const block = cur[i];
          if (block) {
            if (block.text !== text || block.retracted) {
              db.run('UPDATE blocks SET text = ?, retracted = 0 WHERE id = ?', text, block.id);
              restored += 1;
            }
          } else {
            db.run(
              'INSERT INTO blocks (id, sceneId, idx, role, kind, text, turnId, retracted, createdAt) VALUES (?,?,?,?,?,?,?,0,?)',
              uid(),
              liveScene.id,
              (db.get<{ m: number | null }>('SELECT MAX(idx) AS m FROM blocks WHERE sceneId = ?', liveScene.id)!.m ?? -1) + 1,
              'ai',
              'prose',
              text,
              null,
              n(),
            );
            created += 1;
          }
        });

        for (const extra of cur.slice(want.length)) {
          db.run('DELETE FROM blocks WHERE id = ?', extra.id);
          removed += 1;
        }
      });
    });

    return { restored, removed, created };
  });
}

/* ------------------------------- 回收站 ------------------------------- */

export function listDeletedProjects(db: Db): (Project & { deletedAt: number })[] {
  return db
    .all<ProjectRow>('SELECT * FROM projects WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC')
    .map((r) => ({ ...toProject(r), deletedAt: r.deletedAt ?? 0 }));
}

export function restoreProject(db: Db, id: string): void {
  db.run('UPDATE projects SET deletedAt = NULL WHERE id = ?', id);
}

/**
 * 彻底删除。
 *
 * 外键带 CASCADE，但 SQLite 的级联要 `PRAGMA foreign_keys=ON` 才生效；
 * 所以这里显式把子表删一遍——不指望一个可能没开的开关。
 */
export function purgeProject(db: Db, id: string): void {
  db.tx(() => {
    const scenes = db.all<{ id: string }>(
      'SELECT s.id AS id FROM scenes s JOIN chapters c ON c.id = s.chapterId JOIN volumes v ON v.id = c.volumeId WHERE v.projectId = ?',
      id,
    );
    for (const s of scenes) db.run('DELETE FROM blocks WHERE sceneId = ?', s.id);
    for (const s of scenes) db.run('DELETE FROM turns WHERE sceneId = ?', s.id);
    for (const s of scenes) db.run('DELETE FROM scenes WHERE id = ?', s.id);
    db.run('DELETE FROM chapters WHERE volumeId IN (SELECT id FROM volumes WHERE projectId = ?)', id);
    db.run('DELETE FROM volumes WHERE projectId = ?', id);
    db.run('DELETE FROM summaries WHERE projectId = ?', id);
    db.run('DELETE FROM threads WHERE projectId = ?', id);
    db.run('DELETE FROM character_states WHERE projectId = ?', id);
    db.run('DELETE FROM lore_entries WHERE projectId = ?', id);
    db.run('DELETE FROM reference_docs WHERE projectId = ?', id);
    db.run('DELETE FROM mods WHERE projectId = ?', id);
    db.run('DELETE FROM snapshots WHERE projectId = ?', id);
    db.run('DELETE FROM settings WHERE scope = ? AND refId = ?', 'project', id);
    db.run('DELETE FROM projects WHERE id = ?', id);
  });
}

/* ------------------------------- 导入资料 ------------------------------- */

/** 一份导入文档在界面上的样子。text 全文给出来，资料面板要能点开看 */
export interface ReferenceDoc {
  id: string;
  projectId: string;
  name: string;
  kind: 'outline' | 'previous' | 'reference';
  chars: number;
  text: string;
  createdAt: number;
}

interface ReferenceRow {
  id: string;
  projectId: string;
  name: string;
  kind: string;
  chars: number;
  text: string;
  createdAt: number;
}

const REF_KINDS = new Set(['outline', 'previous', 'reference']);

const toReference = (r: ReferenceRow): ReferenceDoc => ({
  id: r.id,
  projectId: r.projectId,
  name: r.name,
  kind: REF_KINDS.has(r.kind) ? (r.kind as ReferenceDoc['kind']) : 'reference',
  chars: r.chars,
  text: r.text,
  createdAt: r.createdAt,
});

/** 只给 pipeline 用：按资料类型排好，正文按创建顺序，方便模型顺着读 */
export function listReferences(db: Db, projectId: string): ReferenceDoc[] {
  return db
    .all<ReferenceRow>('SELECT * FROM reference_docs WHERE projectId = ? ORDER BY createdAt ASC', projectId)
    .map(toReference);
}

export function getReference(db: Db, id: string): ReferenceDoc | undefined {
  const r = db.get<ReferenceRow>('SELECT * FROM reference_docs WHERE id = ?', id);
  return r ? toReference(r) : undefined;
}

export function createReference(
  db: Db,
  projectId: string,
  input: { name: string; kind: string; text: string },
): ReferenceDoc {
  const id = uid();
  const text = input.text;
  db.run(
    'INSERT INTO reference_docs (id, projectId, name, kind, chars, text, createdAt) VALUES (?,?,?,?,?,?,?)',
    id,
    projectId,
    input.name.trim() || '未命名资料',
    REF_KINDS.has(input.kind) ? input.kind : 'reference',
    [...text].length,
    text,
    n(),
  );
  return getReference(db, id)!;
}

export function deleteReference(db: Db, id: string): boolean {
  const r = getReference(db, id);
  if (!r) return false;
  db.run('DELETE FROM reference_docs WHERE id = ?', id);
  return true;
}

/** 彻底删除作品时，text 那列也要跟着走——purgeProject 上方显式删过 */
export function projectIdOfReference(db: Db, id: string): string | null {
  return db.get<{ projectId: string }>('SELECT projectId FROM reference_docs WHERE id = ?', id)?.projectId ?? null;
}

/* ------------------------------- MOD 栈 ------------------------------- */

interface ModRow {
  id: string;
  projectId: string;
  name: string;
  desc: string;
  prompt: string;
  claims: string;
  params: string;
  presets: string;
  lore: string;
  scope: string;
  idx: number;
  enabled: number;
  source: string;
  createdAt: number;
  updatedAt: number;
}

/** JSON 列坏了不能连带整条记录读不出来：坏的那一列退回空值，其余照常 */
function jsonCol<T>(raw: string, fallback: T): T {
  try {
    const v = JSON.parse(raw);
    return v === null || v === undefined ? fallback : (v as T);
  } catch {
    return fallback;
  }
}

const toMod = (r: ModRow): ModEntry => ({
  id: r.id,
  projectId: r.projectId,
  name: r.name,
  desc: r.desc,
  prompt: r.prompt,
  claims: jsonCol<string[]>(r.claims, []),
  params: jsonCol<ModParam[]>(r.params, []),
  presets: jsonCol<ModPresets>(r.presets, {}),
  lore: jsonCol<ModLoreItem[]>(r.lore, []),
  scope: jsonCol<ModScope>(r.scope, {}),
  idx: r.idx,
  enabled: Boolean(r.enabled),
  source: (r.source as ModEntry['source']) ?? 'local',
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

export function listMods(db: Db, projectId: string): ModEntry[] {
  return db
    .all<ModRow>('SELECT * FROM mods WHERE projectId = ? ORDER BY idx ASC, createdAt ASC', projectId)
    .map(toMod);
}

export function getMod(db: Db, id: string): ModEntry | undefined {
  const r = db.get<ModRow>('SELECT * FROM mods WHERE id = ?', id);
  return r ? toMod(r) : undefined;
}

export function createMod(db: Db, projectId: string, input: ModInput): ModEntry {
  const id = uid();
  const now = n();
  const max = db.get<{ m: number | null }>('SELECT MAX(idx) AS m FROM mods WHERE projectId = ?', projectId);
  const idx = input.idx ?? (max?.m ?? -1) + 1;
  db.run(
    `INSERT INTO mods (id, projectId, name, desc, prompt, claims, params, presets, lore, scope, idx, enabled, source, createdAt, updatedAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    projectId,
    (input.name ?? '').trim() || '未命名模块',
    input.desc ?? '',
    input.prompt ?? '',
    JSON.stringify(input.claims ?? []),
    JSON.stringify(input.params ?? []),
    JSON.stringify(input.presets ?? {}),
    JSON.stringify(input.lore ?? []),
    JSON.stringify(input.scope ?? {}),
    idx,
    b(input.enabled ?? true),
    input.source ?? 'local',
    now,
    now,
  );
  return getMod(db, id)!;
}

/** undefined = 没动；空串/空数组 = 显式清空。两者必须能区分 */
export function updateMod(db: Db, id: string, patch: ModInput): ModEntry | undefined {
  const cur = getMod(db, id);
  if (!cur) return undefined;
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  const put = (col: string, v: string | number) => {
    sets.push(`${col} = ?`);
    vals.push(v);
  };

  if (patch.name !== undefined) put('name', patch.name.trim() || '未命名模块');
  if (patch.desc !== undefined) put('desc', patch.desc);
  if (patch.prompt !== undefined) put('prompt', patch.prompt);
  if (patch.claims !== undefined) put('claims', JSON.stringify(patch.claims));
  if (patch.params !== undefined) put('params', JSON.stringify(patch.params));
  if (patch.presets !== undefined) put('presets', JSON.stringify(patch.presets));
  if (patch.lore !== undefined) put('lore', JSON.stringify(patch.lore));
  if (patch.scope !== undefined) put('scope', JSON.stringify(patch.scope));
  if (patch.idx !== undefined) put('idx', patch.idx);
  if (patch.enabled !== undefined) put('enabled', b(patch.enabled));
  if (patch.source !== undefined) put('source', patch.source);

  if (sets.length === 0) return cur;
  put('updatedAt', n());
  db.run(`UPDATE mods SET ${sets.join(', ')} WHERE id = ?`, ...vals, id);
  return getMod(db, id);
}

export function deleteMod(db: Db, id: string): void {
  db.run('DELETE FROM mods WHERE id = ?', id);
}

export function deleteModsOfProject(db: Db, projectId: string): number {
  const before = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM mods WHERE projectId = ?', projectId);
  db.run('DELETE FROM mods WHERE projectId = ?', projectId);
  return before?.c ?? 0;
}

/**
 * 上下移：和邻居换 idx。
 *
 * 不做"重排全栈"——两行互换不会动到别的记录，也就不会出现"移到一半失败、顺序乱了"。
 */
export function moveMod(db: Db, id: string, dir: 'up' | 'down'): ModEntry | undefined {
  const cur = getMod(db, id);
  if (!cur) return undefined;
  const all = listMods(db, cur.projectId);
  const i = all.findIndex((m) => m.id === id);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= all.length) return cur;
  return db.tx(() => {
    db.run('UPDATE mods SET idx = ? WHERE id = ?', all[j].idx, all[i].id);
    db.run('UPDATE mods SET idx = ? WHERE id = ?', all[i].idx, all[j].id);
    return getMod(db, id);
  });
}

/** 这一场在树里的位置：MOD 作用域要按它判断 */
export function scenePosition(
  db: Db,
  sceneId: string,
): { projectId: string; volumeId: string; chapterId: string; sceneId: string } | null {
  const r = db.get<{ projectId: string; volumeId: string; chapterId: string }>(
    `SELECT v.projectId AS projectId, v.id AS volumeId, c.id AS chapterId
     FROM scenes s
     JOIN chapters c ON c.id = s.chapterId
     JOIN volumes v ON v.id = c.volumeId
     WHERE s.id = ?`,
    sceneId,
  );
  return r ? { ...r, sceneId } : null;
}

/* ----------------------------- .inkdesk 分享包 ----------------------------- */

/**
 * 整本书打包。
 *
 * 顺序一律按 (卷, 章, 场, 块, 轮次) 的 idx 排——导入端靠位置重建，
 * 顺序乱了，摘要与 MOD 作用域就全对不上。
 */
export function exportProjectPackage(db: Db, projectId: string): ProjectPackage {
  const project = getProject(db, projectId);
  if (!project) throw new Error('作品不存在');
  const cover = db.get<{ cover: string | null }>('SELECT cover FROM projects WHERE id = ?', projectId)?.cover ?? null;

  const volumes = listVolumes(db, projectId).map((v) => ({
    id: v.id,
    idx: v.idx,
    title: v.title ?? null,
    chapters: db
      .all<{ id: string; idx: number; title: string | null; status: string; targetWords: number | null }>(
        'SELECT id, idx, title, status, targetWords FROM chapters WHERE volumeId = ? ORDER BY idx',
        v.id,
      )
      .map((c) => ({
        id: c.id,
        idx: c.idx,
        title: c.title,
        status: c.status,
        targetWords: c.targetWords ?? null,
        scenes: db
          .all<{ id: string; idx: number; title: string | null; status: string }>(
            'SELECT id, idx, title, status FROM scenes WHERE chapterId = ? ORDER BY idx',
            c.id,
          )
          .map((s) => ({
            id: s.id,
            idx: s.idx,
            title: s.title,
            status: s.status,
            blocks: db
              .all<{
                id: string;
                idx: number;
                role: string;
                kind: string;
                text: string;
                turnId: string | null;
                retracted: number;
                createdAt: number;
              }>('SELECT * FROM blocks WHERE sceneId = ? ORDER BY idx', s.id)
              .map((b) => ({
                id: b.id,
                idx: b.idx,
                role: b.role,
                kind: b.kind,
                text: b.text,
                turnId: b.turnId,
                retracted: b.retracted === 1,
                createdAt: b.createdAt,
              })),
            turns: listTurns(db, s.id).map((t) => ({
              id: t.id,
              idx: t.idx,
              mode: t.mode,
              input: t.input,
              strength: t.strength,
              segments: t.segments,
              targetWords: t.targetWords,
              briefBlockId: t.briefBlockId ?? null,
              model: t.model ?? null,
              params: t.params ?? null,
              accepted: t.accepted,
              createdAt: t.createdAt,
              beats: listBeats(db, t.id).map((x) => ({
                idx: x.idx,
                text: x.text,
                kind: x.kind ?? null,
                must: x.must === true,
                landed: x.landed ?? 'unknown',
                evidenceBlockId: x.evidenceBlockId ?? null,
              })),
            })),
          })),
      })),
  }));

  const settings: Record<string, unknown> = {};
  for (const row of listSettings(db, projectId)) {
    if (row.scope !== 'project' || row.refId !== projectId) continue;
    // inherit 的那几项不带：它们本来就是"沿用全局"，带到别人机器上没有意义
    if (row.inherit) continue;
    settings[row.key] = row.value;
  }

  return {
    format: 'inkdesk',
    version: 1,
    exportedAt: n(),
    schemaVersion: SCHEMA_VERSION,
    project: {
      title: project.title,
      synopsis: project.synopsis,
      pov: project.pov,
      genre: project.genre,
      favorite: project.favorite,
      cover,
    },
    settings,
    volumes,
    lore: listLore(db, projectId).map((e) => ({
      kind: e.kind,
      title: e.title,
      keys: e.keys,
      trigger: e.trigger,
      body: e.body,
      priority: e.priority,
      enabled: e.enabled,
    })),
    states: listStates(db, projectId).map((s) => ({
      name: s.name,
      chapterIdx: s.chapterIdx,
      state: s.state,
      alive: s.alive,
    })),
    threads: listThreads(db, projectId).map((t) => ({
      title: t.title,
      detail: t.detail,
      status: t.status,
      openedAt: t.openedAt,
      dueAt: t.dueAt ?? null,
      resolvedAt: t.resolvedAt ?? null,
    })),
    summaries: listSummaries(db, projectId).map((s) => ({
      sceneId: s.sceneId,
      chapterIdx: s.chapterIdx,
      text: s.text,
      chars: s.chars,
      source: s.source,
    })),
    mods: listMods(db, projectId).map((m) => ({
      name: m.name,
      desc: m.desc,
      prompt: m.prompt,
      claims: m.claims,
      params: m.params,
      presets: m.presets,
      lore: m.lore,
      scope: m.scope,
      idx: m.idx,
      enabled: m.enabled,
      source: m.source,
    })),
    snapshots: db
      .all<SnapshotRow>('SELECT * FROM snapshots WHERE projectId = ? ORDER BY createdAt ASC', projectId)
      .map((r) => ({
        label: r.label,
        reason: r.reason,
        chars: r.chars,
        blocks: r.blocks,
        createdAt: r.createdAt,
        data: safeJson(r.data) as SnapshotData,
      })),
  };
}

/**
 * 从分享包建一本新书。
 *
 * 所有 id 重新生成，引用（turnId / briefBlockId / sceneId / 作用域）按包内 id 映射。
 * 映射不到的引用一律丢弃而不是报错：一本书不该因为一条对不上的摘要而导不进来。
 */
export function importProjectPackage(db: Db, pkg: ProjectPackage): Project {
  return db.tx(() => {
    const now = n();
    const projectId = uid();
    db.run(
      `INSERT INTO projects (id, title, synopsis, pov, genre, schemaVersion, createdAt, updatedAt, favorite, cover)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      projectId,
      (pkg.project.title || '未命名').trim(),
      pkg.project.synopsis ?? '',
      pkg.project.pov ?? '第三人称有限',
      pkg.project.genre ?? null,
      SCHEMA_VERSION,
      now,
      now,
      b(pkg.project.favorite),
      pkg.project.cover ?? null,
    );

    const sceneMap = new Map<string, string>();
    const chapterMap = new Map<string, string>();
    const volumeMap = new Map<string, string>();
    const turnMap = new Map<string, string>();
    const blockMap = new Map<string, string>();

    for (const v of pkg.volumes) {
      const volumeId = uid();
      const vIdx = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM volumes WHERE projectId = ?', projectId)!.c;
      db.run('INSERT INTO volumes (id, projectId, idx, title) VALUES (?,?,?,?)', volumeId, projectId, vIdx, v.title ?? null);
      volumeMap.set(v.id, volumeId);

      for (const c of v.chapters) {
        const chapterId = uid();
        const cIdx = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM chapters WHERE volumeId = ?', volumeId)!.c;
        db.run(
          'INSERT INTO chapters (id, volumeId, idx, title, status, targetWords) VALUES (?,?,?,?,?,?)',
          chapterId,
          volumeId,
          cIdx,
          c.title ?? null,
          c.status ?? 'draft',
          c.targetWords ?? null,
        );
        chapterMap.set(c.id, chapterId);

        for (const s of c.scenes) {
          const sceneId = uid();
          const sIdx = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM scenes WHERE chapterId = ?', chapterId)!.c;
          db.run(
            'INSERT INTO scenes (id, chapterId, idx, title, status) VALUES (?,?,?,?,?)',
            sceneId,
            chapterId,
            sIdx,
            s.title ?? null,
            s.status ?? 'draft',
          );
          sceneMap.set(s.id, sceneId);

          // 轮次先建，块才能挂上 turnId
          for (const t of s.turns) {
            const turnId = uid();
            turnMap.set(t.id, turnId);
            db.run(
              `INSERT INTO turns (id, sceneId, idx, mode, input, strength, segments, targetWords, briefBlockId, model, params, accepted, createdAt)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
              turnId,
              sceneId,
              t.idx,
              t.mode,
              t.input,
              t.strength,
              t.segments,
              t.targetWords,
              null,
              t.model ?? null,
              t.params ?? null,
              b(t.accepted),
              t.createdAt ?? now,
            );
          }

          for (const blk of s.blocks) {
            const blockId = uid();
            blockMap.set(blk.id, blockId);
            db.run(
              'INSERT INTO blocks (id, sceneId, idx, role, kind, text, turnId, retracted, createdAt) VALUES (?,?,?,?,?,?,?,?,?)',
              blockId,
              sceneId,
              blk.idx,
              blk.role,
              blk.kind,
              blk.text,
              blk.turnId ? (turnMap.get(blk.turnId) ?? null) : null,
              b(blk.retracted),
              blk.createdAt ?? now,
            );
          }

          // 概要块建好之后再回填 briefBlockId
          for (const t of s.turns) {
            const newTurn = turnMap.get(t.id)!;
            const brief = t.briefBlockId ? blockMap.get(t.briefBlockId) : undefined;
            if (brief) db.run('UPDATE turns SET briefBlockId = ? WHERE id = ?', brief, newTurn);
            for (const beat of t.beats) {
              db.run(
                'INSERT INTO beats (id, turnId, idx, text, kind, must, landed, evidenceBlockId) VALUES (?,?,?,?,?,?,?,?)',
                uid(),
                newTurn,
                beat.idx,
                beat.text,
                beat.kind ?? null,
                b(beat.must),
                beat.landed ?? 'unknown',
                beat.evidenceBlockId ? (blockMap.get(beat.evidenceBlockId) ?? null) : null,
              );
            }
          }
        }
      }
    }

    for (const e of pkg.lore ?? []) {
      db.run(
        `INSERT INTO lore_entries (id, projectId, kind, title, keys, trigger, body, priority, enabled, createdAt, updatedAt)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        uid(),
        projectId,
        e.kind,
        e.title,
        JSON.stringify(e.keys ?? []),
        e.trigger,
        e.body ?? '',
        Number(e.priority) || 0,
        b(e.enabled !== false),
        now,
        now,
      );
    }

    for (const s of pkg.states ?? []) {
      db.run(
        'INSERT INTO character_states (id, projectId, name, chapterIdx, state, alive, createdAt) VALUES (?,?,?,?,?,?,?)',
        uid(),
        projectId,
        s.name,
        Math.max(0, Math.round(s.chapterIdx)),
        s.state ?? '',
        b(s.alive !== false),
        now,
      );
    }

    for (const t of pkg.threads ?? []) {
      db.run(
        `INSERT INTO threads (id, projectId, title, detail, status, openedAt, dueAt, resolvedAt, createdAt, updatedAt)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        uid(),
        projectId,
        t.title,
        t.detail ?? '',
        t.status ?? 'open',
        Math.max(0, Math.round(t.openedAt)),
        t.dueAt ?? null,
        t.resolvedAt ?? null,
        now,
        now,
      );
    }

    for (const s of pkg.summaries ?? []) {
      const sceneId = sceneMap.get(s.sceneId);
      // 场没了就不导这条摘要：挂不上 sceneId 的摘要永远不会被读到
      if (!sceneId) continue;
      db.run(
        'INSERT INTO summaries (id, projectId, sceneId, chapterIdx, text, chars, source, createdAt) VALUES (?,?,?,?,?,?,?,?)',
        uid(),
        projectId,
        sceneId,
        Math.max(0, Math.round(s.chapterIdx)),
        s.text ?? '',
        Number(s.chars) || (s.text ?? '').length,
        s.source ?? 'local',
        now,
      );
    }

    for (const m of pkg.mods ?? []) {
      // 作用域逐级映射：哪一级对不上就丢掉哪一级（宁可放宽，不要挂到一个不相干的章上）
      const scope: ModScope = {};
      if (m.scope?.sceneId && sceneMap.get(m.scope.sceneId)) scope.sceneId = sceneMap.get(m.scope.sceneId);
      if (m.scope?.chapterId && chapterMap.get(m.scope.chapterId)) scope.chapterId = chapterMap.get(m.scope.chapterId);
      if (m.scope?.volumeId && volumeMap.get(m.scope.volumeId)) scope.volumeId = volumeMap.get(m.scope.volumeId);
      db.run(
        `INSERT INTO mods (id, projectId, name, desc, prompt, claims, params, presets, lore, scope, idx, enabled, source, createdAt, updatedAt)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        uid(),
        projectId,
        m.name || '未命名模块',
        m.desc ?? '',
        m.prompt ?? '',
        JSON.stringify(m.claims ?? []),
        JSON.stringify(m.params ?? []),
        JSON.stringify(m.presets ?? {}),
        JSON.stringify(m.lore ?? []),
        JSON.stringify(scope),
        Number(m.idx) || 0,
        b(m.enabled !== false),
        m.source ?? 'import',
        now,
        now,
      );
    }

    for (const s of pkg.snapshots ?? []) {
      db.run(
        'INSERT INTO snapshots (id, projectId, label, reason, chars, blocks, data, createdAt) VALUES (?,?,?,?,?,?,?,?)',
        uid(),
        projectId,
        s.label ?? '',
        s.reason ?? 'manual',
        Number(s.chars) || 0,
        Number(s.blocks) || 0,
        JSON.stringify(s.data ?? { chapters: [] }),
        s.createdAt ?? now,
      );
    }

    for (const [key, value] of Object.entries(pkg.settings ?? {})) {
      upsertSetting(db, 'project', projectId, key, value, false);
    }

    return getProject(db, projectId)!;
  });
}
