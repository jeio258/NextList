#!/usr/bin/env bash
# NextList 本地后端全链路验证（不需要任何线上账号 / 域名 / 远程绑定）。
#
# 做什么：
#   1. 对本地 D1 执行 migrations（幂等，已应用的会跳过）
#   2. 用 wrangler dev --local --persist-to .wrangler/state 起后端
#   3. 用 curl 依次验证 health / healthz / bootstrap / login /
#      driver list+info / storage create+list / fs mkdir / oplog list+stats
#   4. 退出时无条件杀掉 dev 进程（含 workerd 子进程）
#
# 存储驱动说明：
#   默认用 R2Binding，因为 wrangler.toml 已声明 [[r2_buckets]] binding = "FILE_STORE"，
#   wrangler dev 会在本地 miniflare 里模拟该 R2 桶，无需线上凭据。
#   Local 驱动在 workerd 本地并不具备宿主机真实文件系统：实测 mkdir 返回 200，
#   但随后 fs/list 为空、fs/get 报 "no such file or directory, stat '/tmp/x'"，
#   宿主机上也看不到该目录。因此写操作验证改用本地可真实持久化的 R2Binding。
#
# 幂等性：
#   - migrations：已应用的迁移不会重复执行
#   - storage：先删掉 /t 上的旧验证挂载（如果存在），再重新 create
#   - oplog：默认清空本地验证日志，保证连续两次运行的关键输出一致
#     （RESET_OPLOG=0 可关闭；关闭后 oplog 计数只做 >= 断言）
#
# 用法：
#   ./scripts/local-verify.sh
#   NL_PORT=8788 ./scripts/local-verify.sh
#   NL_ADMIN_PASSWORD='已安装实例的密码' ./scripts/local-verify.sh
#   RESET_OPLOG=0 ./scripts/local-verify.sh
#
# 退出码：0 = 全部通过；非 0 = 某一步失败（会打印期望值 vs 实际值 + dev 日志尾部）。

set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

HOST="${NL_HOST:-127.0.0.1}"
# 注意不要直接继承环境里的 PORT（开发容器常把它设成前端端口）。
PORT="${NL_PORT:-8787}"
BASE="http://${HOST}:${PORT}"
PERSIST_DIR="${PERSIST_TO:-.wrangler/state}"
DB_NAME="${DB_NAME:-nextlist}"
ADMIN_USER="${NL_ADMIN_USERNAME:-admin}"
ADMIN_PASS="${NL_ADMIN_PASSWORD:-admin}"
# public.ts 的 SETTINGS_WHITELIST 当前是 31 项；白名单变更时可用环境变量覆盖。
EXPECTED_SETTINGS_KEYS="${EXPECTED_SETTINGS_KEYS:-31}"
RESET_OPLOG="${RESET_OPLOG:-1}"

MOUNT_PATH="/t"
PROBE_PATH="/t/probe"
STORAGE_DRIVER="R2Binding"
R2_BINDING="${R2_BINDING:-FILE_STORE}"

if [[ -x "$ROOT/node_modules/.bin/wrangler" ]]; then
  WRANGLER="$ROOT/node_modules/.bin/wrangler"
elif command -v wrangler >/dev/null 2>&1; then
  WRANGLER="$(command -v wrangler)"
else
  printf '[FAIL] 找不到 wrangler（node_modules/.bin/wrangler 或 PATH）\n' >&2
  exit 1
fi

for bin in curl node; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    printf '[FAIL] 缺少命令：%s\n' "$bin" >&2
    exit 1
  fi
done

WORK_DIR="$(mktemp -d -t nextlist-local-verify.XXXXXX)"
BODY_FILE="$WORK_DIR/body"
CURL_ERR="$WORK_DIR/curl.err"
DEV_LOG="$WORK_DIR/wrangler-dev.log"
DEV_PID_FILE="$WORK_DIR/dev.pid"
DEV_PID=""
LAUNCH_PID=""
USE_SETSID=0
HTTP_STATUS=""
HTTP_BODY=""

# 递归杀子进程（没有 setsid 时的兜底）。
kill_tree() {
  local sig="$1" pid="$2" child
  if command -v pgrep >/dev/null 2>&1; then
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      kill_tree "$sig" "$child"
    done
  fi
  kill -"$sig" "$pid" 2>/dev/null || true
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$DEV_PID" ]] && kill -0 "$DEV_PID" 2>/dev/null; then
    if [[ "$USE_SETSID" == "1" ]]; then
      # DEV_PID 来自 wrapper 的 $$，exec 之后就是 wrangler 的 PID，也是会话/进程组首进程。
      kill -TERM -- "-$DEV_PID" 2>/dev/null || kill -TERM "$DEV_PID" 2>/dev/null || true
    else
      # 没有 setsid 时不能按负 PID 杀组（后台子进程可能与脚本同组）。
      kill_tree TERM "$DEV_PID"
    fi
    for _ in $(seq 1 20); do
      kill -0 "$DEV_PID" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$DEV_PID" 2>/dev/null; then
      if [[ "$USE_SETSID" == "1" ]]; then
        kill -KILL -- "-$DEV_PID" 2>/dev/null || kill -KILL "$DEV_PID" 2>/dev/null || true
      else
        kill_tree KILL "$DEV_PID"
      fi
    fi
  elif [[ -n "$LAUNCH_PID" ]] && kill -0 "$LAUNCH_PID" 2>/dev/null; then
    kill_tree TERM "$LAUNCH_PID"
  fi
  rm -rf "$WORK_DIR"
  exit "$status"
}
trap cleanup EXIT INT TERM

fail() {
  printf '\n[FAIL] %s\n' "$1" >&2
  if [[ -s "$DEV_LOG" ]]; then
    printf '\n--- wrangler dev log (tail -n 40) ---\n' >&2
    tail -n 40 "$DEV_LOG" >&2 || true
  fi
  exit 1
}

STEP=0
step() {
  STEP=$((STEP + 1))
  printf '\n[%d] %s\n' "$STEP" "$1"
}

check_eq() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$actual" == "$expected" ]]; then
    printf '  OK   %-44s expected=%s actual=%s\n' "$label" "$expected" "$actual"
  else
    printf '  FAIL %-44s expected=%s actual=%s\n' "$label" "$expected" "$actual" >&2
    fail "$label 不匹配"
  fi
}

check_ge() {
  local label="$1" min="$2" actual="$3"
  if [[ "$actual" =~ ^[0-9]+$ ]] && ((actual >= min)); then
    printf '  OK   %-44s expected=>=%s actual=%s\n' "$label" "$min" "$actual"
  else
    printf '  FAIL %-44s expected=>=%s actual=%s\n' "$label" "$min" "$actual" >&2
    fail "$label 不满足 >=$min"
  fi
}

check_match() {
  local label="$1" regex="$2" actual="$3"
  if [[ "$actual" =~ $regex ]]; then
    printf '  OK   %-44s expected=/%s/ actual=%s\n' "$label" "$regex" "$actual"
  else
    printf '  FAIL %-44s expected=/%s/ actual=%s\n' "$label" "$regex" "$actual" >&2
    fail "$label 不匹配正则"
  fi
}

show_http() {
  printf '  HTTP %s\n' "$HTTP_STATUS"
  local display="${HTTP_BODY:0:1200}"
  display="$(printf '%s' "$display" | sed -E 's/eyJ[A-Za-z0-9_.-]{20,}/<redacted-jwt>/g; s/"csrf_token":"[^"]*"/"csrf_token":"<redacted>"/g')"
  if [[ "${#HTTP_BODY}" -gt 1200 ]]; then
    printf '  body: %s...(共 %s 字节)\n' "$display" "${#HTTP_BODY}"
  else
    printf '  body: %s\n' "$display"
  fi
}

http() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-sS --max-time 30 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "${BASE}${path}")
  if [[ -n "$token" ]]; then
    args+=(-H "Authorization: Bearer ${token}")
  fi
  if [[ -n "$data" ]]; then
    args+=(-H 'Content-Type: application/json' --data-binary "$data")
  fi
  HTTP_STATUS="$(curl "${args[@]}" 2>"$CURL_ERR" || true)"
  HTTP_BODY="$(cat "$BODY_FILE" 2>/dev/null || true)"
  if [[ -z "$HTTP_STATUS" || "$HTTP_STATUS" == "000" ]]; then
    fail "curl ${method} ${path} 失败：$(cat "$CURL_ERR" 2>/dev/null || true)"
  fi
}

json_node() {
  node --input-type=module -e '
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    let value;
    try {
      value = JSON.parse(raw);
    } catch (err) {
      console.error("invalid JSON: " + err.message);
      process.exit(2);
    }
    for (const key of process.argv[1].split(".")) {
      if (value === null || typeof value !== "object") process.exit(3);
      value = value[key];
    }
    if (value === undefined) process.exit(3);
    if (value !== null && typeof value === "object") {
      process.stdout.write(JSON.stringify(value));
    } else {
      process.stdout.write(String(value));
    }
  ' "$1"
}

# 在响应上执行一段 JS 表达式，j 为解析后的 JSON；用于数组 / 过滤类断言。
json_eval() {
  node --input-type=module -e '
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    const j = JSON.parse(raw);
    const out = eval(process.argv[1]);
    if (out !== null && typeof out === "object") {
      process.stdout.write(JSON.stringify(out));
    } else {
      process.stdout.write(String(out));
    }
  ' "$1"
}

jget() {
  local path="$1" value
  if ! value="$(printf '%s' "$HTTP_BODY" | json_node "$path")"; then
    fail "JSON 路径 '$path' 不存在（body: ${HTTP_BODY:0:300}）"
  fi
  printf '%s' "$value"
}

jeval() {
  local expr="$1" value
  if ! value="$(printf '%s' "$HTTP_BODY" | json_eval "$expr")"; then
    fail "JSON 表达式执行失败：$expr（body: ${HTTP_BODY:0:300}）"
  fi
  printf '%s' "$value"
}

port_in_use() {
  (exec 3<>"/dev/tcp/${HOST}/${PORT}") >/dev/null 2>&1
}

# ---------------------------------------------------------------------------
# 0. 前置检查
# ---------------------------------------------------------------------------
printf '== NextList local verify ==\n'
printf 'repo=%s\n' "$ROOT"
printf 'base=%s\n' "$BASE"
printf 'persist_to=%s\n' "$PERSIST_DIR"
printf 'storage_driver=%s (binding=%s)\n' "$STORAGE_DRIVER" "$R2_BINDING"

step "前置检查：端口 ${PORT} 未被占用"
if port_in_use; then
  printf '  actual=in use\n' >&2
  fail "端口 ${PORT} 已被占用；请先停掉旧 dev 进程或设置 NL_PORT=..."
fi
printf '  OK   %-44s expected=free actual=free\n' "port.${PORT}"

step "本地 D1 migrations（${DB_NAME}）"
MIGRATION_LOG="$WORK_DIR/migrations.log"
if ! CI=1 WRANGLER_SEND_METRICS=false "$WRANGLER" d1 migrations apply "$DB_NAME" \
  --local --persist-to "$PERSIST_DIR" >"$MIGRATION_LOG" 2>&1; then
  printf '  FAIL migrations 执行失败，输出如下：\n' >&2
  cat "$MIGRATION_LOG" >&2 || true
  fail "wrangler d1 migrations apply ${DB_NAME} --local"
fi
printf '  OK   %-44s expected=exit 0 actual=exit 0\n' "migrations.exit"
MIGRATION_TAIL="$(grep -E '✅|No migrations|migrations? to apply|commands executed' "$MIGRATION_LOG" | tail -n 3 || true)"
printf '  migrations: %s\n' "${MIGRATION_TAIL//$'\n'/ | }"

# ---------------------------------------------------------------------------
# 1. 启动 wrangler dev（本地 miniflare）
# ---------------------------------------------------------------------------
step "启动 wrangler dev --local --persist-to ${PERSIST_DIR} --port ${PORT}"
LAUNCH_CMD=(env CI=1 WRANGLER_SEND_METRICS=false "$WRANGLER" dev \
  --local --ip "$HOST" --port "$PORT" --persist-to "$PERSIST_DIR" \
  --show-interactive-dev-session=false)
if command -v setsid >/dev/null 2>&1; then
  USE_SETSID=1
  setsid bash -c 'echo $$ > "$1"; shift; exec "$@"' bash "$DEV_PID_FILE" "${LAUNCH_CMD[@]}" >"$DEV_LOG" 2>&1 &
else
  USE_SETSID=0
  bash -c 'echo $$ > "$1"; shift; exec "$@"' bash "$DEV_PID_FILE" "${LAUNCH_CMD[@]}" >"$DEV_LOG" 2>&1 &
fi
LAUNCH_PID=$!
for _ in $(seq 1 50); do
  [[ -s "$DEV_PID_FILE" ]] && break
  kill -0 "$LAUNCH_PID" 2>/dev/null || break
  sleep 0.1
done
if [[ ! -s "$DEV_PID_FILE" ]]; then
  fail "wrangler dev 未能写入 pid 文件"
fi
DEV_PID="$(cat "$DEV_PID_FILE")"
printf '  dev pid=%s (launcher=%s)\n' "$DEV_PID" "$LAUNCH_PID"

READY=0
for _ in $(seq 1 120); do
  if ! kill -0 "$DEV_PID" 2>/dev/null; then
    printf '  FAIL wrangler dev 提前退出\n' >&2
    fail "wrangler dev 启动失败"
  fi
  STATUS="$(curl -sS --max-time 2 -o "$BODY_FILE" -w '%{http_code}' "${BASE}/api/health" 2>/dev/null || true)"
  if [[ "$STATUS" == "200" ]]; then
    READY=1
    break
  fi
  sleep 0.5
done
if [[ "$READY" != "1" ]]; then
  fail "等待 ${BASE}/api/health 超时（60s）"
fi
printf '  OK   %-44s expected=ready actual=ready\n' "wrangler_dev.ready"

# ---------------------------------------------------------------------------
# 2. GET /api/health
# ---------------------------------------------------------------------------
step "GET /api/health"
http GET /api/health
show_http
check_eq "health.status" "200" "$HTTP_STATUS"
check_eq "health.ok" "true" "$(jget ok)"
check_eq "health.name" "NextList" "$(jget name)"
check_eq "health.environment" "production" "$(jget environment)"

# ---------------------------------------------------------------------------
# 3. GET /api/healthz
# ---------------------------------------------------------------------------
step "GET /api/healthz"
http GET /api/healthz
show_http
check_eq "healthz.status" "200" "$HTTP_STATUS"
check_eq "healthz.ok" "true" "$(jget ok)"
check_eq "healthz.backend" "d1" "$(jget backend)"
check_eq "healthz.layout" "table" "$(jget layout)"
check_match "healthz.revision" '^d1:[0-9]+$' "$(jget revision)"
check_ge "healthz.settings" "1" "$(jget settings)"
check_ge "healthz.users" "2" "$(jget users)"
check_ge "healthz.counts.settings" "1" "$(jget counts.settings)"
check_eq "healthz.read_error" "null" "$(jget read_error)"

# ---------------------------------------------------------------------------
# 4. GET /api/public/bootstrap
# ---------------------------------------------------------------------------
step "GET /api/public/bootstrap"
http GET /api/public/bootstrap
show_http
check_eq "bootstrap.status" "200" "$HTTP_STATUS"
check_eq "bootstrap.code" "200" "$(jget code)"
SETTINGS_KEYS="$(jeval 'Object.keys(j.data.settings || {}).length')"
check_eq "bootstrap.settings_keys" "$EXPECTED_SETTINGS_KEYS" "$SETTINGS_KEYS"
GUEST="$(jeval 'typeof j.data.guest === "boolean" ? String(j.data.guest) : "not-bool"')"
check_match "bootstrap.guest" '^(true|false)$' "$GUEST"
INSTALL_REQUIRED="$(jeval 'typeof j.data.install_required === "boolean" ? String(j.data.install_required) : "not-bool"')"
check_match "bootstrap.install_required" '^(true|false)$' "$INSTALL_REQUIRED"
printf '  key fields: settings_keys=%s guest=%s install_required=%s\n' \
  "$SETTINGS_KEYS" "$GUEST" "$INSTALL_REQUIRED"

# ---------------------------------------------------------------------------
# 5. POST /api/auth/login
# ---------------------------------------------------------------------------
step "POST /api/auth/login（${ADMIN_USER}）"
LOGIN_BODY="$(node -e 'process.stdout.write(JSON.stringify({ username: process.argv[1], password: process.argv[2] }))' "$ADMIN_USER" "$ADMIN_PASS")"
http POST /api/auth/login "$LOGIN_BODY"
show_http
check_eq "login.status" "200" "$HTTP_STATUS"
check_eq "login.code" "200" "$(jget code)"
TOKEN="$(jget data.token)"
check_match "login.token" '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' "$TOKEN"
check_eq "login.role" "2" "$(jget data.role)"
printf '  token: %.24s... (len=%s)\n' "$TOKEN" "${#TOKEN}"

# ---------------------------------------------------------------------------
# 6. 带 token：driver list + driver info
# ---------------------------------------------------------------------------
step "GET /api/admin/driver/list（Bearer token）"
http GET /api/admin/driver/list "" "$TOKEN"
show_http
check_eq "driver/list.status" "200" "$HTTP_STATUS"
check_eq "driver/list.code" "200" "$(jget code)"
DRIVER_COUNT="$(jget data.length)"
check_ge "driver/list.count" "1" "$DRIVER_COUNT"
check_eq "driver/list.shape" "true" \
  "$(jeval 'Array.isArray(j.data) && j.data.every((x) => typeof x.name === "string" && typeof x.label === "string")')"
R2_LABEL="$(jeval '(j.data.find((x) => x.name === "R2Binding") || {}).label || ""')"
check_eq "driver/list.R2Binding.label" "R2 存储桶（绑定）" "$R2_LABEL"
printf '  key fields: count=%s R2Binding.label=%s\n' "$DRIVER_COUNT" "$R2_LABEL"

step "GET /api/admin/driver/info?driver=R2Binding"
http GET "/api/admin/driver/info?driver=R2Binding" "" "$TOKEN"
show_http
check_eq "driver/info.status" "200" "$HTTP_STATUS"
check_eq "driver/info.code" "200" "$(jget code)"
check_eq "driver/info.name" "R2Binding" "$(jget data.name)"
check_ge "driver/info.common.count" "1" "$(jget data.common.length)"
check_ge "driver/info.additional.count" "1" "$(jget data.additional.length)"
check_eq "driver/info.common.has_mount_path" "true" \
  "$(jeval 'j.data.common.some((x) => x.name === "mount_path")')"
check_eq "driver/info.additional.has_binding" "true" \
  "$(jeval 'j.data.additional.some((x) => x.name === "binding")')"
printf '  key fields: common=%s additional=%s\n' \
  "$(jget data.common.length)" "$(jget data.additional.length)"

# ---------------------------------------------------------------------------
# 7. storage create + list
# ---------------------------------------------------------------------------
# 7.0 幂等重置：删掉旧的 /t 验证挂载（如果存在），让 create 每次都被真实执行。
step "POST /api/admin/storage/delete（幂等清理旧 ${MOUNT_PATH} 挂载，如存在）"
http GET /api/admin/storage/list "" "$TOKEN"
check_eq "storage/list.before.status" "200" "$HTTP_STATUS"
EXISTING_STORAGE_ID="$(jeval '(() => {
  const norm = (p) => "/" + String(p || "").split("/").filter(Boolean).join("/");
  const hit = (j?.data?.content || []).find((s) => norm(s.mount_path) === "/t");
  return hit ? String(hit.id) : "";
})()')"
if [[ -n "$EXISTING_STORAGE_ID" ]]; then
  http POST "/api/admin/storage/delete?id=${EXISTING_STORAGE_ID}" "" "$TOKEN"
  show_http
  check_eq "storage/delete.status" "200" "$HTTP_STATUS"
  check_eq "storage/delete.code" "200" "$(jget code)"
  printf '  deleted old storage id=%s\n' "$EXISTING_STORAGE_ID"
else
  printf '  OK   %-44s expected=none actual=none\n' "storage/delete.old"
fi

step "POST /api/admin/storage/create（driver=${STORAGE_DRIVER}, mount_path=${MOUNT_PATH}）"
# 注意：addition 必须是 JSON 字符串（服务端 resolvePath 会 JSON.parse），
# 传对象会得到 `"[object Object]" is not valid JSON`。
CREATE_BODY="$(node -e 'process.stdout.write(JSON.stringify({ driver: process.argv[1], mount_path: process.argv[2], order: 0, remark: "local-verify", disabled: false, addition: JSON.stringify({ binding: process.argv[3], prefix: "" }) }))' "$STORAGE_DRIVER" "$MOUNT_PATH" "$R2_BINDING")"
http POST /api/admin/storage/create "$CREATE_BODY" "$TOKEN"
show_http
check_eq "storage/create.status" "200" "$HTTP_STATUS"
check_eq "storage/create.code" "200" "$(jget code)"
check_eq "storage/create.driver" "$STORAGE_DRIVER" "$(jget data.driver)"
check_eq "storage/create.mount_path" "$MOUNT_PATH" "$(jget data.mount_path)"
check_eq "storage/create.addition.has_binding" "true" \
  "$(jeval "String(j.data.addition || '').includes('${R2_BINDING}')")"

step "GET /api/admin/storage/list（应包含 ${MOUNT_PATH} → ${STORAGE_DRIVER}）"
http GET /api/admin/storage/list "" "$TOKEN"
show_http
check_eq "storage/list.status" "200" "$HTTP_STATUS"
check_eq "storage/list.code" "200" "$(jget code)"
check_ge "storage/list.total" "1" "$(jget data.total)"
STORAGE_SUMMARY="$(jeval '(() => {
  const norm = (p) => "/" + String(p || "").split("/").filter(Boolean).join("/");
  const hit = (j?.data?.content || []).find((s) => norm(s.mount_path) === "/t");
  if (!hit) return "missing||||";
  return [hit.driver, hit.mount_path, hit.id, hit.disabled === true ? "disabled" : "enabled"].join("|");
})()')"
IFS='|' read -r ST_DRIVER ST_MOUNT ST_ID ST_ENABLED <<<"$STORAGE_SUMMARY"
check_eq "storage/list.${MOUNT_PATH}.driver" "$STORAGE_DRIVER" "$ST_DRIVER"
check_eq "storage/list.${MOUNT_PATH}.mount_path" "$MOUNT_PATH" "$ST_MOUNT"
check_eq "storage/list.${MOUNT_PATH}.enabled" "enabled" "$ST_ENABLED"
printf '  key fields: id=%s driver=%s mount_path=%s\n' "$ST_ID" "$ST_DRIVER" "$ST_MOUNT"

# ---------------------------------------------------------------------------
# 8. fs mkdir（走 R2Binding 写 marker 对象）
# ---------------------------------------------------------------------------
if [[ "$RESET_OPLOG" == "1" ]]; then
  # 先清空本地验证日志，再做本次 mkdir，保证连续两次运行的 list/stats 输出一致。
  step "POST /api/admin/oplog/clear（本地幂等重置）"
  http POST /api/admin/oplog/clear "" "$TOKEN"
  show_http
  check_eq "oplog/clear.status" "200" "$HTTP_STATUS"
  check_eq "oplog/clear.code" "200" "$(jget code)"
fi

step "POST /api/fs/mkdir（${PROBE_PATH}）"
http POST /api/fs/mkdir "{\"path\":\"${PROBE_PATH}\"}" "$TOKEN"
show_http
check_eq "fs/mkdir.status" "200" "$HTTP_STATUS"
check_eq "fs/mkdir.code" "200" "$(jget code)"
printf '  key fields: path=%s message=%s\n' "$PROBE_PATH" "$(jget message)"

# ---------------------------------------------------------------------------
# 9. oplog list + stats
# ---------------------------------------------------------------------------
step "GET /api/admin/oplog/list（应有 mkdir ${PROBE_PATH} 记录）"
http GET /api/admin/oplog/list "" "$TOKEN"
show_http
check_eq "oplog/list.status" "200" "$HTTP_STATUS"
check_eq "oplog/list.code" "200" "$(jget code)"
OPLOG_TOTAL="$(jget data.total)"
if [[ "$RESET_OPLOG" == "1" ]]; then
  check_eq "oplog/list.total" "1" "$OPLOG_TOTAL"
else
  check_ge "oplog/list.total" "1" "$OPLOG_TOTAL"
fi
check_ge "oplog/list.content.length" "1" "$(jget data.content.length)"
check_eq "oplog/list.latest.action" "mkdir" "$(jget data.content.0.action)"
check_eq "oplog/list.latest.success" "true" "$(jget data.content.0.success)"
check_eq "oplog/list.latest.path" "$PROBE_PATH" "$(jget data.content.0.paths.0)"
check_eq "oplog/list.latest.username" "$ADMIN_USER" "$(jget data.content.0.username)"
check_match "oplog/list.latest.timestamp" '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' "$(jget data.content.0.timestamp)"
printf '  key fields: total=%s latest=%s %s success=%s\n' \
  "$OPLOG_TOTAL" "$(jget data.content.0.action)" "$(jget data.content.0.paths.0)" "$(jget data.content.0.success)"

step "GET /api/admin/oplog/stats"
http GET /api/admin/oplog/stats "" "$TOKEN"
show_http
check_eq "oplog/stats.status" "200" "$HTTP_STATUS"
check_eq "oplog/stats.code" "200" "$(jget code)"
if [[ "$RESET_OPLOG" == "1" ]]; then
  check_eq "oplog/stats.total" "1" "$(jget data.total)"
  check_eq "oplog/stats.today" "1" "$(jget data.today)"
  check_eq "oplog/stats.failed" "0" "$(jget data.failed)"
  check_eq "oplog/stats.unique_users" "1" "$(jget data.unique_users)"
else
  check_ge "oplog/stats.total" "1" "$(jget data.total)"
  check_ge "oplog/stats.today" "1" "$(jget data.today)"
  check_ge "oplog/stats.unique_users" "1" "$(jget data.unique_users)"
fi
printf '  key fields: total=%s today=%s failed=%s unique_users=%s\n' \
  "$(jget data.total)" "$(jget data.today)" "$(jget data.failed)" "$(jget data.unique_users)"

printf '\n== ALL CHECKS PASSED (%d steps) ==\n' "$STEP"
printf 'dev log: %s (脚本退出时已清理)\n' "$DEV_LOG"
