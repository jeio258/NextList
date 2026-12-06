#!/usr/bin/env node
/**
 * 清除生产环境登录防爆破计数（`login_fail:*` 键）。
 *
 * 触发场景：管理员被「Too many login attempts」挡住，且不想等锁定窗口过期。
 * 只删除失败计数，不动配置、token、用户数据。
 * 纯 D1 部署下计数在 D1 的 nl_kv 表；有 KV 时在 KV 的 login_fail:* 键，两处都清。
 *
 * 用法：
 *   node scripts/unlock-login.mjs            列出并删除全部 login_fail:* 键
 *   node scripts/unlock-login.mjs --dry-run  只列出，不删除
 *   node scripts/unlock-login.mjs --namespace-id <id>  覆盖 wrangler.toml 里的 KV id
 */
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const dryRun = args.includes("--dry-run")
const nsFlag = args.indexOf("--namespace-id")
const namespaceId =
  nsFlag !== -1 && args[nsFlag + 1]
    ? args[nsFlag + 1]
    : readNamespaceIdFromWrangler()

function readNamespaceIdFromWrangler() {
  try {
    const toml = readFileSync(path.join(ROOT, "wrangler.toml"), "utf8")
    const block = toml.split("[[kv_namespaces]]")[1] || ""
    const id = block.match(/^\s*id\s*=\s*"([^"]+)"/m)
    return id ? id[1] : ""
  } catch {
    return ""
  }
}

function wrangler(wranglerArgs) {
  const res = spawnSync("npx", ["wrangler", ...wranglerArgs], {
    cwd: ROOT,
    encoding: "utf8",
  })
  if (res.status !== 0) {
    throw new Error(
      `wrangler ${wranglerArgs.join(" ")} failed:\n${res.stderr || res.stdout}`,
    )
  }
  return res.stdout
}

// 1) 纯 D1：删除 nl_kv 里的 login_fail 行
try {
  if (dryRun) throw new Error("dry-run")
  const out = wrangler([
    "d1",
    "execute",
    "nextlist",
    "--remote",
    "--command",
    "DELETE FROM nl_kv WHERE k LIKE 'login_fail:%'",
  ])
  console.log((out || "").trim() ? "D1: 已清除 login_fail:* 记录" : "D1: 无记录")
} catch {
  console.log("D1: 跳过（未绑定或表不存在）")
}

// 2) KV（若仍在用）
if (!namespaceId) {
  console.log("KV: 未配置命名空间（纯 D1 部署），跳过")
  console.log("\n完成")
  process.exit(0)
}
const raw = wrangler([
  "kv",
  "key",
  "list",
  "--namespace-id",
  namespaceId,
  "--remote",
])
let keys = []
try {
  keys = JSON.parse(raw)
} catch {
  console.error("[错误] 无法解析 kv key list 输出")
  process.exit(1)
}

const lockKeys = keys
  .map((k) => k.name)
  .filter((n) => n.startsWith("login_fail:"))
if (lockKeys.length === 0) {
  console.log("KV: 没有 login_fail:* 键")
  process.exit(0)
}

console.log(`发现 ${lockKeys.length} 个锁定计数键：`)
for (const key of lockKeys) console.log(`  - ${key}`)

if (dryRun) {
  console.log("\n--dry-run：未删除")
  process.exit(0)
}

for (const key of lockKeys) {
  wrangler([
    "kv",
    "key",
    "delete",
    key,
    "--namespace-id",
    namespaceId,
    "--remote",
  ])
  console.log(`已删除 ${key}`)
}
console.log("\n完成：现在可以重新登录")
