#!/usr/bin/env node
/**
 * 重置管理员口令（直接写 KV，离线救急用）。
 *
 * 用于「忘了密码 + 被防爆破锁定」导致进不去后台的场景：
 * 按 wrangler.toml 里的 KV 命名空间读取管理员行，写入新的双层哈希
 * （与 OpenList 兼容：sha256(sha256(pwd-salt)-userSalt)），同时若存在
 * 单键整对象 `nextlist_config` 也一并更新，避免两种布局打架。
 *
 * 用法：
 *   node scripts/reset-admin-password.mjs --password '新口令'
 *   node scripts/reset-admin-password.mjs --password '新口令' --user-id 1
 *   node scripts/reset-admin-password.mjs --password '新口令' --dry-run
 */
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import path from "node:path"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const STATIC_HASH_SALT = "https://github.com/alist-org/alist"
const BLOB_KEY = "nextlist_config"

const args = process.argv.slice(2)
const dryRun = args.includes("--dry-run")
const password = valueOf("--password")
const userId = Number(valueOf("--user-id") || 1)
const namespaceId = valueOf("--namespace-id") || namespaceIdFromWrangler()
const database = valueOf("--database") || "nextlist"

function valueOf(flag) {
  const i = args.indexOf(flag)
  return i !== -1 ? args[i + 1] : ""
}

function namespaceIdFromWrangler() {
  try {
    const toml = readFileSync(path.join(ROOT, "wrangler.toml"), "utf8")
    const block = toml.split("[[kv_namespaces]]")[1] || ""
    const m = block.match(/^\s*id\s*=\s*"([^"]+)"/m)
    return m ? m[1] : ""
  } catch {
    return ""
  }
}

function wrangler(wranglerArgs, { allowFail = false } = {}) {
  const res = spawnSync("npx", ["wrangler", ...wranglerArgs], {
    cwd: ROOT,
    encoding: "utf8",
  })
  if (res.status !== 0) {
    if (allowFail) return null
    throw new Error(
      `wrangler ${wranglerArgs.join(" ")} failed:\n${res.stderr || res.stdout}`,
    )
  }
  return res.stdout
}

function sha256Hex(input) {
  return createHash("sha256").update(input, "utf8").digest("hex")
}

function hashPassword(plain, salt) {
  return sha256Hex(`${sha256Hex(`${plain}-${STATIC_HASH_SALT}`)}-${salt}`)
}

async function readUserRow(id) {
  // 1) D1 主表
  try {
    const out = wrangler([
      "d1",
      "execute",
      database,
      "--remote",
      "--command",
      `SELECT doc FROM nl_users WHERE id = ${Number(id)}`,
      "--json",
    ])
    const start = out.indexOf("[")
    const parsed = start === -1 ? null : JSON.parse(out.slice(start))
    const doc = parsed?.[0]?.results?.[0]?.doc
    if (doc) return { row: JSON.parse(doc), where: "d1" }
  } catch {
    // 无 D1 绑定或表不存在
  }
  // 2) KV 行级布局
  const kvRow = readKey(`nl:r:users:${id}`)
  return kvRow ? { row: kvRow, where: "kv" } : { row: null, where: "none" }
}

function readKey(key) {
  if (!namespaceId) return null
  const out = wrangler(
    ["kv", "key", "get", key, "--namespace-id", namespaceId, "--remote"],
    { allowFail: true },
  )
  if (!out) return null
  const start = out.indexOf("{")
  if (start === -1) return null
  const json = out.slice(start)
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

function writeKey(key, value) {
  if (!namespaceId) return
  const dir = mkdtempSync(path.join(tmpdir(), "nextlist-reset-"))
  const file = path.join(dir, "value.json")
  writeFileSync(file, JSON.stringify(value), "utf8")
  wrangler([
    "kv",
    "key",
    "put",
    key,
    "--path",
    file,
    "--namespace-id",
    namespaceId,
    "--remote",
  ])
}

// 纯 D1 部署没有 KV namespace，属正常情况（KV 分支会自动跳过）
if (!password || password.length < 8) {
  console.error("[错误] 请用 --password 指定至少 8 位的新口令")
  process.exit(1)
}

const saltChars =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
const salt = Array.from({ length: 16 }, () =>
  saltChars.charAt(Math.floor(Math.random() * saltChars.length)),
).join("")
const hash = hashPassword(password, salt)
const now = new Date().toISOString()

// 纯 D1 部署：用户在主表 nl_users；KV 行级布局：nl:r:users:<id>
const { row, where } = await readUserRow(userId)
if (!row) {
  console.error("[错误] 读不到管理员记录（D1 nl_users 与 KV nl:r:users 都没有）")
  process.exit(1)
}

const nextRow = { ...row, salt, password: hash, pwd_update_at: now }
console.log(`目标账号: ${nextRow.username} (id=${nextRow.id})，存储于 ${where}`)
if (dryRun) {
  console.log("--dry-run：未写入")
  process.exit(0)
}
if (where === "d1") {
  const sql = `UPDATE nl_users SET doc = '${JSON.stringify(nextRow).replace(/'/g, "''")}' WHERE id = ${Number(userId)};`
  const dir = mkdtempSync(path.join(tmpdir(), "nextlist-reset-"))
  const file = path.join(dir, "update.sql")
  writeFileSync(file, sql, "utf8")
  wrangler(["d1", "execute", database, "--remote", "--file", file])
  console.log(`已更新 D1 nl_users (id=${userId})`)
} else {
  writeKey(`nl:r:users:${userId}`, nextRow)
  console.log(`已更新 KV nl:r:users:${userId}`)
}

const blob = readKey(BLOB_KEY)
if (Array.isArray(blob?.users)) {
  const idx = blob.users.findIndex(
    (u) => Number(u.id) === userId || u.username === nextRow.username,
  )
  if (idx !== -1) {
    blob.users[idx] = { ...blob.users[idx], salt, password: hash, pwd_update_at: now }
    writeKey(BLOB_KEY, blob)
    console.log(`已同步更新 ${BLOB_KEY}`)
  }
}

console.log("\n完成：口令已重置，登录后请立刻改成自己的强口令")
