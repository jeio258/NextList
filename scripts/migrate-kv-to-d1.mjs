#!/usr/bin/env node
/**
 * 把 KV 里的现有配置搬到 D1（一次性预置，避免首次请求现场导入）。
 *
 * 读取顺序：单键 `nextlist_config`（blob 低模式）优先；
 * 否则读行级键（`nl:meta` + `nl:idx:*` + `nl:r:*`）。
 * 写入：生成 INSERT OR REPLACE 的 SQL，交给 `wrangler d1 execute --file`。
 *
 * 用法：
 *   node scripts/migrate-kv-to-d1.mjs --database nextlist
 *   node scripts/migrate-kv-to-d1.mjs --database nextlist --dry-run
 */
import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import path from "node:path"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const dryRun = args.includes("--dry-run")
const database = valueOf("--database") || "nextlist"
const namespaceId = valueOf("--namespace-id") || namespaceIdFromWrangler()

const TABLES = [
  { name: "settings", d1: "nl_settings", idField: "key" },
  { name: "users", d1: "nl_users", idField: "id" },
  { name: "storages", d1: "nl_storages", idField: "id" },
  { name: "metas", d1: "nl_metas", idField: "id" },
  { name: "shares", d1: "nl_shares", idField: "id" },
  { name: "plugins", d1: "nl_plugins", idField: "id" },
]
const META_KEY = "nl:meta"
const INDEX_PREFIX = "nl:idx:"
const ROW_PREFIX = "nl:r:"
const BLOB_KEY = "nextlist_config"
const CONCURRENCY = 8

function valueOf(flag) {
  const i = args.indexOf(flag)
  return i !== -1 ? args[i + 1] : ""
}

function namespaceIdFromWrangler() {
  const toml = readFileSync(path.join(ROOT, "wrangler.toml"), "utf8")
  const block = toml.split("[[kv_namespaces]]")[1] || ""
  const m = block.match(/^\s*id\s*=\s*"([^"]+)"/m)
  return m ? m[1] : ""
}

function wrangler(argsList, { allowFail = false } = {}) {
  const res = spawnSync("npx", ["wrangler", ...argsList], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  if (res.status !== 0) {
    if (allowFail) return null
    throw new Error(
      `wrangler ${argsList.join(" ")} failed:\n${res.stderr || res.stdout}`,
    )
  }
  return res.stdout
}

function wranglerAsync(argsList) {
  return new Promise((resolve) => {
    const child = spawn("npx", ["wrangler", ...argsList], { cwd: ROOT })
    let out = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (out += d))
    child.on("close", (code) => resolve(code === 0 ? out : null))
  })
}

function getKey(key) {
  return wrangler(
    ["kv", "key", "get", key, "--namespace-id", namespaceId, "--remote"],
    { allowFail: true },
  )
}

function parseJsonValue(out) {
  if (!out) return null
  const starts = [out.indexOf("{"), out.indexOf("[")].filter((i) => i !== -1)
  if (starts.length === 0) return null
  const from = Math.min(...starts)
  try {
    return JSON.parse(out.slice(from))
  } catch {
    return null
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length || 1) }, async () => {
    while (cursor < items.length) {
      const i = cursor++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return out
}

function sqlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

if (!namespaceId) {
  console.error("[错误] 找不到 KV namespace id，请用 --namespace-id 指定")
  process.exit(1)
}

const listed = parseJsonValue(
  wrangler(["kv", "key", "list", "--namespace-id", namespaceId, "--remote"]),
)
const names = (listed || []).map((k) => k.name)
console.log(`KV 键数量: ${names.length}`)

const blobRaw = getKey(BLOB_KEY)
const blob = parseJsonValue(blobRaw)

let snapshot = null
if (blob && Array.isArray(blob.settings)) {
  snapshot = blob
  console.log("数据来源: 单键 nextlist_config")
} else {
  const meta = parseJsonValue(getKey(META_KEY)) || { extras: {} }
  const indexes = {}
  for (const t of TABLES) {
    indexes[t.name] = parseJsonValue(getKey(INDEX_PREFIX + t.name)) || []
  }
  const rowKeys = []
  for (const t of TABLES) {
    for (const id of indexes[t.name]) {
      rowKeys.push({ table: t.name, id, key: `${ROW_PREFIX}${t.name}:${encodeURIComponent(String(id))}` })
    }
  }
  console.log(`数据来源: 行级键（${rowKeys.length} 行）`)
  const rawRows = await mapLimit(rowKeys, CONCURRENCY, (r) => getKey(r.key))
  snapshot = { settings: [], users: [], storages: [], metas: [], shares: [], plugins: [] }
  for (const t of TABLES) {
    snapshot[t.name] = []
  }
  rowKeys.forEach((r, i) => {
    const doc = parseJsonValue(rawRows[i])
    if (doc) snapshot[r.table].push(doc)
  })
  snapshot._extras = meta.extras || {}
}

const now = new Date().toISOString()
const statements = []
for (const t of TABLES) {
  const rows = snapshot[t.name] || []
  rows.forEach((doc, ord) => {
    const id = String(doc?.[t.idField] ?? doc?.id ?? ord)
    statements.push(
      `INSERT OR REPLACE INTO ${t.d1} (id, ord, doc, updated_at) VALUES (${sqlQuote(id)}, ${ord}, ${sqlQuote(JSON.stringify(doc))}, ${sqlQuote(now)});`,
    )
  })
  console.log(`  ${t.name}: ${rows.length}`)
}
const extras = snapshot._extras || {}
statements.push(
  `UPDATE nl_meta SET rev = 1, extras = ${sqlQuote(JSON.stringify(extras))}, updated_at = ${sqlQuote(now)} WHERE id = 1;`,
)

const dir = mkdtempSync(path.join(tmpdir(), "nextlist-d1-"))
const file = path.join(dir, "seed.sql")
writeFileSync(file, statements.join("\n"), "utf8")
console.log(`SQL 语句: ${statements.length} 条 -> ${file}`)

if (dryRun) {
  console.log("--dry-run：未写入 D1")
  process.exit(0)
}

const out = wrangler([
  "d1",
  "execute",
  database,
  "--remote",
  "--file",
  file,
])
console.log((out || "").split("\n").slice(-6).join("\n"))

const check = wrangler([
  "d1",
  "execute",
  database,
  "--remote",
  "--command",
  "SELECT (SELECT COUNT(*) FROM nl_settings) AS settings, (SELECT COUNT(*) FROM nl_users) AS users, (SELECT COUNT(*) FROM nl_storages) AS storages, (SELECT rev FROM nl_meta WHERE id=1) AS rev",
])
console.log((check || "").split("\n").slice(-8).join("\n"))
