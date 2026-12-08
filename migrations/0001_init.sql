-- NextList 主配置存储（D1 后端）
-- 每行一个实体（doc 为完整 JSON），ord 保留原数组顺序。
-- 与 KV 行级布局（nl:meta / nl:idx:* / nl:r:*）语义一一对应，可双向导入。
CREATE TABLE IF NOT EXISTS nl_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL DEFAULT 0,
  extras TEXT,
  updated_at TEXT
);
INSERT OR IGNORE INTO nl_meta (id, rev, extras, updated_at) VALUES (1, 0, '{}', '');

CREATE TABLE IF NOT EXISTS nl_settings (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS nl_users (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS nl_storages (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS nl_metas (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS nl_shares (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS nl_plugins (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);
