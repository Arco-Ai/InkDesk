/**
 * M0 全部建表语句。
 *
 * 只建 M0 要用的表：设定库、角色、线索、摘要这些 M1/M2 的表先不建——
 * 表在功能之前建，一定会建错，改表比重建表贵得多。
 */
export const INIT_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  synopsis      TEXT NOT NULL DEFAULT '',
  pov           TEXT NOT NULL DEFAULT '第三人称有限',
  genre         TEXT,
  schemaVersion INTEGER NOT NULL,
  createdAt     INTEGER NOT NULL,
  updatedAt     INTEGER NOT NULL,
  deletedAt     INTEGER
);

CREATE TABLE IF NOT EXISTS volumes (
  id        TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx       INTEGER NOT NULL,
  title     TEXT
);
CREATE INDEX IF NOT EXISTS idx_volumes_project ON volumes(projectId, idx);

CREATE TABLE IF NOT EXISTS chapters (
  id          TEXT PRIMARY KEY,
  volumeId    TEXT NOT NULL REFERENCES volumes(id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,
  title       TEXT,
  status      TEXT NOT NULL DEFAULT 'draft',
  targetWords INTEGER
);
CREATE INDEX IF NOT EXISTS idx_chapters_volume ON chapters(volumeId, idx);

CREATE TABLE IF NOT EXISTS scenes (
  id        TEXT PRIMARY KEY,
  chapterId TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  idx       INTEGER NOT NULL,
  title     TEXT,
  status    TEXT NOT NULL DEFAULT 'draft'
);
CREATE INDEX IF NOT EXISTS idx_scenes_chapter ON scenes(chapterId, idx);

-- 气泡 = 一块。气泡视图与正文视图的唯一真相
CREATE TABLE IF NOT EXISTS blocks (
  id        TEXT PRIMARY KEY,
  sceneId   TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  idx       INTEGER NOT NULL,
  role      TEXT NOT NULL,              -- user | ai | note
  kind      TEXT NOT NULL,              -- prose | brief | directive
  text      TEXT NOT NULL,
  turnId    TEXT,
  retracted INTEGER NOT NULL DEFAULT 0, -- 被丢弃的候选，不删只标记
  createdAt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blocks_scene ON blocks(sceneId, idx);

CREATE TABLE IF NOT EXISTS turns (
  id               TEXT PRIMARY KEY,
  sceneId          TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  idx              INTEGER NOT NULL,
  mode             TEXT NOT NULL,        -- brief | prose
  input            TEXT NOT NULL,
  strength         TEXT NOT NULL,
  segments         INTEGER NOT NULL DEFAULT 1,
  targetWords      INTEGER NOT NULL,
  briefBlockId     TEXT,
  model            TEXT,
  params           TEXT,
  promptTokens     INTEGER,
  completionTokens INTEGER,
  cost             REAL,
  accepted         INTEGER NOT NULL DEFAULT 0,
  createdAt        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_scene ON turns(sceneId, idx);

CREATE TABLE IF NOT EXISTS beats (
  id              TEXT PRIMARY KEY,
  turnId          TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  idx             INTEGER NOT NULL,
  text            TEXT NOT NULL,
  kind            TEXT,
  must            INTEGER NOT NULL DEFAULT 0,
  landed          TEXT NOT NULL DEFAULT 'unknown',
  evidenceBlockId TEXT
);
CREATE INDEX IF NOT EXISTS idx_beats_turn ON beats(turnId, idx);

CREATE TABLE IF NOT EXISTS versions (
  id        TEXT PRIMARY KEY,
  sceneId   TEXT NOT NULL,
  turnId    TEXT,
  snapshot  TEXT NOT NULL,
  reason    TEXT,
  createdAt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_scene ON versions(sceneId, createdAt DESC);

CREATE TABLE IF NOT EXISTS settings (
  scope   TEXT NOT NULL,
  refId   TEXT NOT NULL DEFAULT '',
  key     TEXT NOT NULL,
  value   TEXT,
  inherit INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, refId, key)
);

CREATE TABLE IF NOT EXISTS invocations (
  id               TEXT PRIMARY KEY,
  turnId           TEXT,
  segmentIdx       INTEGER NOT NULL DEFAULT 0,
  ts               INTEGER NOT NULL,
  role             TEXT NOT NULL DEFAULT 'draft',
  model            TEXT NOT NULL DEFAULT '',
  promptTokens     INTEGER NOT NULL DEFAULT 0,
  completionTokens INTEGER NOT NULL DEFAULT 0,
  cachedTokens     INTEGER NOT NULL DEFAULT 0,
  cost             REAL NOT NULL DEFAULT 0,
  latency          INTEGER NOT NULL DEFAULT 0,
  finishReason     TEXT,
  ok               INTEGER NOT NULL DEFAULT 1,
  error            TEXT
);
CREATE INDEX IF NOT EXISTS idx_invocations_turn ON invocations(turnId);

CREATE TABLE IF NOT EXISTS pricing (
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  inputPerM      REAL NOT NULL DEFAULT 0,
  outputPerM     REAL NOT NULL DEFAULT 0,
  cachedInputPerM REAL NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL DEFAULT 'CNY',
  fxRate         REAL NOT NULL DEFAULT 1,
  updatedAt      INTEGER,
  PRIMARY KEY (provider, model)
);

INSERT OR IGNORE INTO pricing (provider, model, inputPerM, outputPerM, cachedInputPerM, currency, fxRate, updatedAt)
VALUES ('deepseek', 'deepseek-chat', 2, 8, 0.2, 'CNY', 1, 0);
INSERT OR IGNORE INTO pricing (provider, model, inputPerM, outputPerM, cachedInputPerM, currency, fxRate, updatedAt)
VALUES ('deepseek', 'deepseek-reasoner', 4, 16, 1, 'CNY', 1, 0);
`;

/**
 * v2：书架要用的三样东西——收藏、封面、最近打开。
 *
 * 全是加列，不动老数据：`cover` 存的是 covers/ 下的文件名而不是路径，
 * 存储位置变了只要改一处解析，不用洗数据。
 */
export const SHELF_SQL = `
ALTER TABLE projects ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN cover TEXT;
ALTER TABLE projects ADD COLUMN openedAt INTEGER;
`;

/**
 * v3：提供商变复数。
 *
 * M0 只有一套端点（settings 里的 model.baseUrl + secrets 里的单个 apiKey）。
 * 现在要像 DSH 那样一列多个提供商，每个各带 Key 与模型目录。
 * `models` 存 JSON 数组：这是只用来填选项的目录，拆表反而要 join，
 * 而它永远不会被 WHERE 检索。
 */
export const PROVIDERS_SQL = `
CREATE TABLE IF NOT EXISTS providers (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  baseUrl   TEXT NOT NULL DEFAULT '',
  protocol  TEXT NOT NULL DEFAULT 'openai',
  models    TEXT NOT NULL DEFAULT '[]',
  builtin   INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
`;

/**
 * v4：作品可以上锁。
 *
 * 三列而不是一列，是因为口令不能明文落库：`lockSalt` / `lockHash` 是
 * scrypt(password, salt) 的盐与摘要，`locked` 只是给书架用的标志位。
 * 摘要单独一列也带来一个好处——**上锁状态与口令是两件事**，
 * 「只标记不上口令」这种半成品状态在库层面就不存在（locked=1 必有 hash）。
 */
export const LOCK_SQL = `
ALTER TABLE projects ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN lockSalt TEXT;
ALTER TABLE projects ADD COLUMN lockHash TEXT;
`;

/**
 * v5：设定库。
 *
 * keys 存 JSON 数组而不是拆成一张 key 表：它只在"当前这一部作品的条目"里
 * 做一次内存匹配，永远不被 WHERE 检索（检索的是 projectId）。拆表只会多一次 join，
 * 却要维护「改条目要同步 key 表」这条容易忘的一致性规则。
 */
export const LORE_SQL = `
CREATE TABLE lore_entries (
  id        TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind      TEXT NOT NULL DEFAULT 'setting',
  title     TEXT NOT NULL,
  keys      TEXT NOT NULL DEFAULT '[]',
  trigger   TEXT NOT NULL DEFAULT 'auto',
  body      TEXT NOT NULL DEFAULT '',
  priority  INTEGER NOT NULL DEFAULT 0,
  enabled   INTEGER NOT NULL DEFAULT 1,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
CREATE INDEX idx_lore_project ON lore_entries(projectId, kind);
`;

/**
 * v6：记忆三件套。
 *
 * character_states 是**时间线**不是当前值：第 N 章他是什么状态，靠"chapterIdx <= N 的最近一条"回答。
 * 这样写第 50 章时还能取到第 12 章那次断腿之后的样子，而不用维护一张"当前值"表再逐章回滚。
 *
 * summaries 每个场景一条（sceneId 唯一）：摘要是给下一轮看的，同一场写两遍没有意义，
 * 重算就覆写。
 */
export const MEMORY_SQL = `
CREATE TABLE character_states (
  id         TEXT PRIMARY KEY,
  projectId  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  chapterIdx INTEGER NOT NULL DEFAULT 0,
  state      TEXT NOT NULL DEFAULT '',
  alive      INTEGER NOT NULL DEFAULT 1,
  createdAt  INTEGER NOT NULL
);
CREATE INDEX idx_states_project ON character_states(projectId, name, chapterIdx);

CREATE TABLE threads (
  id         TEXT PRIMARY KEY,
  projectId  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'open',
  openedAt   INTEGER NOT NULL DEFAULT 0,
  dueAt      INTEGER,
  resolvedAt INTEGER,
  createdAt  INTEGER NOT NULL,
  updatedAt  INTEGER NOT NULL
);
CREATE INDEX idx_threads_project ON threads(projectId, status);

CREATE TABLE summaries (
  id         TEXT PRIMARY KEY,
  projectId  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sceneId    TEXT NOT NULL,
  chapterIdx INTEGER NOT NULL DEFAULT 0,
  text       TEXT NOT NULL DEFAULT '',
  chars      INTEGER NOT NULL DEFAULT 0,
  source     TEXT NOT NULL DEFAULT 'local',
  createdAt  INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_summary_scene ON summaries(sceneId);
`;

/**
 * v7：存档。
 *
 * 快照存整份正文的 JSON（按 章序号/场序号/块序号 定位），而不是增量。
 * 理由：书就几万字到几十万字，一份快照 600KB 量级，而"能看懂、能回滚、能对比"
 * 比省那点磁盘重要得多。增量链一旦断一环，整个版本树就废了。
 */
export const SNAPSHOTS_SQL = `
CREATE TABLE snapshots (
  id        TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label     TEXT NOT NULL DEFAULT '',
  reason    TEXT NOT NULL DEFAULT 'manual',
  chars     INTEGER NOT NULL DEFAULT 0,
  blocks    INTEGER NOT NULL DEFAULT 0,
  data      TEXT NOT NULL DEFAULT '{}',
  createdAt INTEGER NOT NULL
);
CREATE INDEX idx_snapshots_project ON snapshots(projectId, createdAt);
`;

/**
 * v8：MOD 栈。
 *
 * 一行一个 MOD。提示词、参数、声明、携带的设定都存 JSON——
 * 它们是纯文本内容，不参与查询条件，拆成列只会让迁移变难。
 * 真正需要查的只有 projectId 与顺序。
 */
export const MODS_SQL = `
CREATE TABLE mods (
  id        TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name      TEXT NOT NULL DEFAULT '',
  desc      TEXT NOT NULL DEFAULT '',
  prompt    TEXT NOT NULL DEFAULT '',
  claims    TEXT NOT NULL DEFAULT '[]',
  params    TEXT NOT NULL DEFAULT '[]',
  presets   TEXT NOT NULL DEFAULT '{}',
  lore      TEXT NOT NULL DEFAULT '[]',
  scope     TEXT NOT NULL DEFAULT '{}',
  idx       INTEGER NOT NULL DEFAULT 0,
  enabled   INTEGER NOT NULL DEFAULT 1,
  source    TEXT NOT NULL DEFAULT 'local',
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
CREATE INDEX idx_mods_project ON mods(projectId, idx);
`;

/**
 * v9：一本书一种专色。
 *
 * 只存"用哪个色"的 id，色值在样式表里——存色值等于把主题焊进数据库，
 * 以后想调色就得洗数据。允许为空：没挑过的书按书名算一个稳定的色。
 */
export const ACCENT_SQL = `
ALTER TABLE projects ADD COLUMN accent TEXT;
`;

/**
 * v10：导入资料。
 *
 * 用户从 docx / txt 导入的大纲与前文，给模型当"参考资料"读。
 * 和 lore 分开：lore 是挨着正文的常驻/检索设定，资料是整份文档，
 * 只在 pipeline 的「参考资料」段出现，降级时整段可丢。
 * 正文存 TEXT；一份文档一行，按 projectId + 创建时间取。
 */
export const REFERENCES_SQL = `
CREATE TABLE reference_docs (
  id        TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name      TEXT NOT NULL,
  kind      TEXT NOT NULL DEFAULT 'outline',
  chars     INTEGER NOT NULL DEFAULT 0,
  text      TEXT NOT NULL,
  createdAt INTEGER NOT NULL
);
CREATE INDEX idx_reference_docs_project ON reference_docs(projectId, createdAt);
`;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  { version: 1, name: 'init', sql: INIT_SQL },
  { version: 2, name: 'shelf', sql: SHELF_SQL },
  { version: 3, name: 'providers', sql: PROVIDERS_SQL },
  { version: 4, name: 'lock', sql: LOCK_SQL },
  { version: 5, name: 'lore', sql: LORE_SQL },
  { version: 6, name: 'memory', sql: MEMORY_SQL },
  { version: 7, name: 'snapshots', sql: SNAPSHOTS_SQL },
  { version: 8, name: 'mods', sql: MODS_SQL },
  { version: 9, name: 'accent', sql: ACCENT_SQL },
  { version: 10, name: 'references', sql: REFERENCES_SQL },
];

/** 当前 schema 版本：作品行里也会存一份，用来判断"这部作品是哪一版建的" */
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
