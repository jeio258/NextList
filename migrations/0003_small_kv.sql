-- 小键存储（纯 D1 部署下的 JWT 密钥 / 登录失败计数 / 注销黑名单）
CREATE TABLE IF NOT EXISTS nl_kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  exp INTEGER
);
CREATE INDEX IF NOT EXISTS nl_kv_exp ON nl_kv(exp);
