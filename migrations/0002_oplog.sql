-- 文件操作日志（D1 后端）
CREATE TABLE IF NOT EXISTS nl_oplogs (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  doc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nl_oplogs_ts ON nl_oplogs(ts);
