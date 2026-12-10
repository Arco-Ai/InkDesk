import type { Db } from '../db/index.js';
import type {
  Beat,
  Block,
  Chapter,
  Invocation,
  Project,
  Scene,
  Turn,
  Volume,
} from '../../shared/types.js';
import type { SettingRow } from '../../shared/settings.js';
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
}

const toProject = (r: ProjectRow): Project => ({ ...r });

export function listProjects(db: Db): Project[] {
  return db
    .all<ProjectRow>('SELECT * FROM projects WHERE deletedAt IS NULL ORDER BY updatedAt DESC')
    .map(toProject);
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

export function priceOf(db: Db, provider: string, model: string) {
  return (
    db.get<{ inputPerM: number; outputPerM: number; cachedInputPerM: number; currency: string; fxRate: number }>(
      'SELECT inputPerM, outputPerM, cachedInputPerM, currency, fxRate FROM pricing WHERE provider = ? AND model = ?',
      provider,
      model,
    ) ?? { inputPerM: 0, outputPerM: 0, cachedInputPerM: 0, currency: 'CNY', fxRate: 1 }
  );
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
