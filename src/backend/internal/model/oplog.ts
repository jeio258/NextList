/**
 * 文件操作日志 (Operation Log)：谁在什么时候对哪个文件做了什么。
 *
 * 存储后端按优先级自动选择：
 *   1. D1（nl_oplogs 表）—— 纯 D1 部署下唯一能跨实例可见的选择
 *   2. KV（nextlist_op_logs 单键）—— 无 D1 时的兼容路径
 *   3. 内存 —— 两者都没有时仅保留当前实例
 * 进程内还有一份缓存供查询；写入按 15s 合并落盘（OPLOG_FLUSH_MS 可调），
 * 表/键内最多保留 MAX_ENTRIES 条（环形裁剪）。
 */

export interface OpLogEntry {
  id: string
  /** 操作发生时间（ISO 8601，含时区偏移的本地展示由前端处理） */
  timestamp: string
  /** 操作者用户 ID */
  user_id?: number
  /** 操作者账号名（guest / api-token 等虚拟账号同样记录） */
  username: string
  /** 操作类型：mkdir / upload / rename / batch_rename / remove / move / copy / remove_empty_directory */
  action: string
  /** 操作目标路径（可多个，如批量删除） */
  paths: string[]
  /** 附加信息（目标目录、文件大小等） */
  details?: Record<string, any>
  /** 客户端 IP */
  ip?: string
  /** User-Agent */
  user_agent?: string
  /** 操作结果 */
  success: boolean
  /** 失败原因 */
  error?: string
  /** 耗时（毫秒） */
  duration_ms?: number
}

const OPLOG_KV_KEY = "nextlist_op_logs"
const OPLOG_TABLE = "nl_oplogs"
import { kvGetJson, kvPutJson } from "./kv"
import { detectD1Binding } from "./store"
import { getEnvCtx } from "./db"

const MAX_ENTRIES = 5000
// 3s 一写对 KV 配额太贵（文件操作频繁时相当于持续写），默认 15s，可调
const DEFAULT_FLUSH_INTERVAL_MS = 15000
function flushIntervalMs(): number {
  const raw =
    typeof process !== "undefined" ? Number(process.env.OPLOG_FLUSH_MS || 0) : 0
  return raw > 0 ? raw : DEFAULT_FLUSH_INTERVAL_MS
}

// ---- 进程内缓存 ----
let memoryLogs: OpLogEntry[] = []
let loaded = false
let pendingFlush: Promise<void> | null = null
let dirty = false
let lastFlushAt = 0
// 需要落盘的 id（D1/KV 都只写这些，避免每次整表重写）
const dirtyIds = new Set<string>()
let oplogTableReady = false
// 内存环形裁剪掉条目后才需要执行 D1 的 DELETE 裁剪，避免每次写都跑子查询
let needsPrune = false

function generateId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** 读取 KV（独立键，与主配置隔离） */
function resolveEnv(env?: any): any {
  return env || getEnvCtx() || (typeof process !== "undefined" ? process.env : {})
}

function d1Of(env?: any): any | null {
  return detectD1Binding(resolveEnv(env))
}

async function ensureOplogTable(d1: any): Promise<void> {
  if (oplogTableReady) return
  await d1
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${OPLOG_TABLE} (id TEXT PRIMARY KEY, ts TEXT NOT NULL, doc TEXT NOT NULL)`,
    )
    .run()
  oplogTableReady = true
}

async function loadFromStore(env?: any): Promise<OpLogEntry[]> {
  const d1 = d1Of(env)
  if (d1) {
    try {
      await ensureOplogTable(d1)
      const res = await d1
        .prepare(`SELECT doc FROM ${OPLOG_TABLE} ORDER BY ts ASC`)
        .all()
      return (res?.results || [])
        .map((row: any) => {
          try {
            return JSON.parse(row.doc) as OpLogEntry
          } catch {
            return null
          }
        })
        .filter(Boolean) as OpLogEntry[]
    } catch (err) {
      console.warn("[OpLog] D1 load failed:", err)
      return []
    }
  }
  const parsed = await kvGetJson<OpLogEntry[]>(OPLOG_KV_KEY, resolveEnv(env))
  return Array.isArray(parsed) ? parsed : []
}

async function persistToStore(env?: any): Promise<boolean> {
  const d1 = d1Of(env)
  if (d1) {
    try {
      await ensureOplogTable(d1)
      const statements: any[] = []
      for (const id of dirtyIds) {
        const entry = memoryLogs.find((l) => l.id === id)
        if (!entry) continue
        statements.push(
          d1
            .prepare(
              `INSERT OR REPLACE INTO ${OPLOG_TABLE} (id, ts, doc) VALUES (?, ?, ?)`,
            )
            .bind(entry.id, entry.timestamp, JSON.stringify(entry)),
        )
      }
      // 环形裁剪：只在内存确实丢弃过条目时才执行
      if (needsPrune) {
        statements.push(
          d1
            .prepare(
              `DELETE FROM ${OPLOG_TABLE} WHERE id NOT IN (SELECT id FROM ${OPLOG_TABLE} ORDER BY ts DESC LIMIT ?)`,
            )
            .bind(MAX_ENTRIES),
        )
        needsPrune = false
      }
      for (let i = 0; i < statements.length; i += 50) {
        await d1.batch(statements.slice(i, i + 50))
      }
      dirtyIds.clear()
      return true
    } catch (err) {
      console.warn("[OpLog] D1 persist failed:", err)
      return false
    }
  }

  const ok = await kvPutJson(OPLOG_KV_KEY, memoryLogs, resolveEnv(env))
  if (!ok) console.warn("[OpLog] Failed to persist logs to KV")
  if (ok) dirtyIds.clear()
  return ok
}

async function clearStore(env?: any): Promise<boolean> {
  const d1 = d1Of(env)
  if (d1) {
    try {
      await ensureOplogTable(d1)
      await d1.prepare(`DELETE FROM ${OPLOG_TABLE}`).run()
      dirtyIds.clear()
      return true
    } catch (err) {
      console.warn("[OpLog] D1 clear failed:", err)
      return false
    }
  }
  const info = await kvGetJson<OpLogEntry[]>(OPLOG_KV_KEY, resolveEnv(env))
  void info
  return persistToStore(env)
}

/**
 * 带节流的异步落盘：日志写入不阻塞业务请求；
 * 至少间隔 flushIntervalMs() 才真正写一次 KV，中间的写入合并进内存。
 */
function scheduleFlush(env?: any): void {
  dirty = true
  const now = Date.now()
  const elapsed = now - lastFlushAt
  const delay = Math.max(0, flushIntervalMs() - elapsed)
  if (pendingFlush) return
  pendingFlush = new Promise<void>((resolve) => {
    setTimeout(async () => {
      pendingFlush = null
      if (!dirty) return resolve()
      dirty = false
      lastFlushAt = Date.now()
      await persistToStore(env)
      resolve()
    }, delay)
  })
}

/** 确保内存缓存已从存储加载（首次访问时拉取一次） */
export async function ensureOpLogsLoaded(env?: any): Promise<void> {
  if (loaded) return
  loaded = true
  const stored = await loadFromStore(env)
  if (stored.length > 0) memoryLogs = stored.slice(-MAX_ENTRIES)
}

/**
 * 记录一条文件操作日志（fire-and-forget，绝不抛出异常影响主业务）
 */
export async function logOp(
  entry: Omit<OpLogEntry, "id" | "timestamp"> & { timestamp?: string },
  env?: any,
): Promise<void> {
  try {
    await ensureOpLogsLoaded(env)
    const full: OpLogEntry = {
      id: generateId(),
      timestamp: entry.timestamp || new Date().toISOString(),
      user_id: entry.user_id,
      username: entry.username || "guest",
      action: entry.action,
      paths: entry.paths || [],
      details: entry.details,
      ip: entry.ip,
      user_agent: entry.user_agent,
      success: entry.success,
      error: entry.error,
      duration_ms: entry.duration_ms,
    }
    memoryLogs.push(full)
    if (memoryLogs.length > MAX_ENTRIES) {
      memoryLogs = memoryLogs.slice(-MAX_ENTRIES)
      needsPrune = true
    }
    dirtyIds.add(full.id)
    // D1 模式下立即落盘：Workers 的 setTimeout 在响应结束后可能被冻结，
    // 15s 延迟落盘会导致后台"看不到日志"。D1 本来按行计费，一两次写入很便宜。
    if (d1Of(env)) {
      dirty = false
      lastFlushAt = Date.now()
      await persistToStore(env)
    } else {
      scheduleFlush(env)
    }
  } catch (err) {
    console.warn("[OpLog] Failed to log operation:", err)
  }
}

export interface OpLogQueryFilters {
  username?: string
  action?: string
  /** 路径/错误信息模糊匹配 */
  keyword?: string
  success?: boolean
  start_time?: string
  end_time?: string
  page?: number
  per_page?: number
}

/**
 * 查询操作日志（内存缓存，最新在前），支持筛选 + 分页
 */
export async function queryOpLogs(
  filters: OpLogQueryFilters = {},
  env?: any,
): Promise<{ content: OpLogEntry[]; total: number }> {
  await ensureOpLogsLoaded(env)
  let results = [...memoryLogs]

  if (filters.username) {
    const u = filters.username.toLowerCase()
    results = results.filter((l) => l.username?.toLowerCase() === u)
  }
  if (filters.action) {
    const a = filters.action.toLowerCase()
    results = results.filter((l) => l.action?.toLowerCase() === a)
  }
  if (filters.keyword) {
    const kw = filters.keyword.toLowerCase()
    results = results.filter(
      (l) =>
        l.paths?.some((p) => p.toLowerCase().includes(kw)) ||
        l.error?.toLowerCase().includes(kw),
    )
  }
  if (filters.success !== undefined && filters.success !== null) {
    results = results.filter((l) => l.success === filters.success)
  }
  if (filters.start_time) {
    results = results.filter((l) => l.timestamp >= filters.start_time!)
  }
  if (filters.end_time) {
    results = results.filter((l) => l.timestamp <= filters.end_time!)
  }

  // 最新在前
  results.sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
  )

  const total = results.length
  const page = Math.max(1, parseInt(String(filters.page)) || 1)
  const perPage = Math.min(
    200,
    Math.max(1, parseInt(String(filters.per_page)) || 30),
  )
  const start = (page - 1) * perPage
  return { content: results.slice(start, start + perPage), total }
}

/** 清空全部日志（同时清掉持久化） */
export async function clearOpLogs(env?: any): Promise<boolean> {
  await ensureOpLogsLoaded(env)
  memoryLogs = []
  dirty = false
  dirtyIds.clear()
  return clearStore(env)
}

/** 统计信息（仪表盘用） */
export async function getOpLogStats(env?: any): Promise<{
  total: number
  today: number
  failed: number
  unique_users: number
}> {
  await ensureOpLogsLoaded(env)
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayStr = todayStart.toISOString()
  return {
    total: memoryLogs.length,
    today: memoryLogs.filter((l) => l.timestamp >= todayStr).length,
    failed: memoryLogs.filter((l) => !l.success).length,
    unique_users: new Set(memoryLogs.map((l) => l.username)).size,
  }
}

/** 强制立即落盘（供优雅关闭 / 测试使用） */
export async function flushOpLogs(env?: any): Promise<void> {
  if (pendingFlush) await pendingFlush
  if (dirty) {
    dirty = false
    lastFlushAt = Date.now()
    await persistToStore(env)
  }
}
