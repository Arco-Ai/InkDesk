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

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [{ version: 1, name: 'init', sql: INIT_SQL }];

/** 当前 schema 版本：作品行里也会存一份，用来判断"这部作品是哪一版建的" */
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
