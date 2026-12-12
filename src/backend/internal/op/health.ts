import { getDb, saveDb, resolvePath } from "../model/db"
import { getDriver } from "./storage"

/**
 * Storage health-check module.
 *
 * The admin UI used to show a hardcoded `status: "work"` for every storage
 * regardless of the real driver state (broken token, dead endpoint, disabled
 * storage, ...). This module performs an actual round-trip against the
 * configured driver — getDriver() (which runs driver-specific init, e.g.
 * OAuth token refresh) followed by a real `list()` of the mount root — and
 * derives a truthful status:
 *
 *   - "disabled"  storage is disabled (no network call performed)
 *   - "work"      driver init + root listing succeeded
 *   - "exception" anything failed; the trimmed error message is recorded
 *
 * Probes are expensive (one or more outbound requests per storage), so results
 * are memoized in-process for DEFAULT_TTL_MS. The cache key is
 * `<storage id>_<storage modified>`: editing a storage bumps `modified`, which
 * invalidates the entry automatically. A `bypass` flag forces a real probe and
 * refreshes the entry (used by the admin "check now" buttons).
 */

export type StorageHealthStatus = "work" | "exception" | "disabled"

export interface StorageHealthResult {
  id: number
  mount_path: string
  driver: string
  status: StorageHealthStatus
  message: string
  checked_at: string
  /** true：本次直接复用未过期的缓存结果，未发外网请求 */
  cached?: boolean
  /** 缓存结果过期时刻；仅 cached 为 true 时带上 */
  expires_at?: string
}

export const DEFAULT_TIMEOUT_MS = 15_000
/** 探测结果复用窗口；到期后下一次请求会重新探测 */
export const DEFAULT_TTL_MS = 60_000
/** check_all 的并发上限：足够快，又不会让恶意/挂起的端点拖垮请求 */
export const MAX_PARALLEL_CHECKS = 4
/** Trimmed error message cap so a huge HTML error page cannot reach the UI */
const MAX_MESSAGE_LEN = 300

/** 探测入口的统一选项；也兼容旧的位置参数调用（见 resolveHealthOptions） */
export interface HealthCheckOptions {
  timeoutMs?: number
  /** false：调用方自己落盘，省一次 KV 写 */
  persist?: boolean
  /** true：忽略缓存重新探测（「立即检测」） */
  bypass?: boolean
  /** 缓存 TTL 覆盖值，<=0 表示不缓存 */
  ttlMs?: number
}

/** Reject slow drivers so a hanging endpoint cannot stall admin requests. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} timed out after ${ms}ms`)),
      ms,
    )
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

export function normalizeErrorMessage(e: unknown): string {
  let msg: string
  if (e instanceof Error) msg = e.message
  else if (typeof e === "string") msg = e
  else {
    try {
      msg = JSON.stringify(e)
    } catch {
      msg = String(e)
    }
  }
  msg = (msg || "unknown error").trim()
  if (msg.length > MAX_MESSAGE_LEN) msg = msg.slice(0, MAX_MESSAGE_LEN) + "…"
  return msg
}

// ── Probe result cache ─────────────────────────────────────────────────────

interface HealthCacheEntry {
  key: string
  result: StorageHealthResult
  expiresAt: number
}

const healthCache = new Map<number, HealthCacheEntry>()

/** 缓存键：存储 id + modified（编辑存储会刷新 modified，缓存自然失效） */
export function storageHealthCacheKey(storage: any): string {
  return `${storage?.id}_${storage?.modified ?? ""}`
}

/** 丢弃一个（或全部）存储的缓存；供保存/启停等写路径显式失效使用 */
export function invalidateStorageHealthCache(id?: number): void {
  if (id === undefined) healthCache.clear()
  else healthCache.delete(id)
}

function readCachedHealth(storage: any): StorageHealthResult | null {
  const entry = healthCache.get(storage?.id)
  if (!entry) return null
  if (entry.key !== storageHealthCacheKey(storage)) {
    // modified 变了（或 id 被复用）：旧结论不再代表当前配置
    healthCache.delete(storage.id)
    return null
  }
  if (Date.now() >= entry.expiresAt) {
    healthCache.delete(storage.id)
    return null
  }
  // 启停只改 disabled、不动 modified，必须单独校验，否则会把一条
  // "disabled" 结论复用到刚启用的存储上（反之亦然）。
  if ((entry.result.status === "disabled") !== Boolean(storage.disabled)) {
    healthCache.delete(storage.id)
    return null
  }
  return {
    ...entry.result,
    cached: true,
    expires_at: new Date(entry.expiresAt).toISOString(),
  }
}

function writeCachedHealth(
  storage: any,
  result: StorageHealthResult,
  ttlMs: number,
): void {
  if (!storage || typeof storage.id !== "number") return
  const now = Date.now()
  for (const [id, entry] of healthCache) {
    if (entry.expiresAt <= now) healthCache.delete(id)
  }
  if (ttlMs <= 0) {
    healthCache.delete(storage.id)
    return
  }
  healthCache.set(storage.id, {
    key: storageHealthCacheKey(storage),
    result: { ...result, cached: undefined, expires_at: undefined },
    expiresAt: now + ttlMs,
  })
}

/**
 * 兼容两种调用形态：
 *   checkStorageById(id, env, timeoutMs?, persist?, bypass?)
 *   checkStorageById(id, env, { bypass: true, persist: false })
 */
function resolveHealthOptions(
  optsOrTimeout?: HealthCheckOptions | number,
  persistArg = true,
  bypassArg = false,
): HealthCheckOptions {
  if (optsOrTimeout && typeof optsOrTimeout === "object") {
    return { persist: true, bypass: false, ...optsOrTimeout }
  }
  return {
    timeoutMs: optsOrTimeout as number | undefined,
    persist: persistArg,
    bypass: bypassArg,
  }
}

/**
 * Run a real health probe against one storage row. Bypasses the cache on
 * purpose — callers that want reuse go through probeStorageRow(). Never
 * throws — every failure mode is folded into a StorageHealthResult.
 */
export async function checkStorageHealth(
  storage: any,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<StorageHealthResult> {
  const base = {
    id: storage.id,
    mount_path: storage.mount_path,
    driver: storage.driver,
    checked_at: new Date().toISOString(),
  }

  if (storage.disabled) {
    return { ...base, status: "disabled", message: "" }
  }

  try {
    // resolvePath only matches enabled storages; the probe therefore also
    // verifies the mount path is actually reachable in the routing table.
    const resolved = await withTimeout(
      resolvePath(storage.mount_path),
      timeoutMs,
      "resolving mount path",
    )
    const storageCfg = resolved.storage ?? storage
    // getDriver runs driver init (token refresh, login, ...) and throws on
    // bad credentials/config.
    const driver = await withTimeout(
      getDriver(storage.driver, storageCfg),
      timeoutMs,
      "driver init",
    )
    const physical = resolved.physical ?? "/"
    await withTimeout(
      driver.list(storage.mount_path, physical),
      timeoutMs,
      "listing mount root",
    )
    return { ...base, status: "work", message: "" }
  } catch (e) {
    return {
      ...base,
      status: "exception",
      message: normalizeErrorMessage(e),
    }
  }
}

/** Write a probe result back onto a storage row (mutates in place). */
export function applyHealthResult(storage: any, r: StorageHealthResult): void {
  storage.status = r.status
  storage.status_message = r.message || ""
  storage.checked_at = r.checked_at
}

/**
 * Probe one row, reusing a non-expired cached verdict unless bypass is set,
 * apply the outcome to the row and refresh the cache. Never rejects.
 */
async function probeStorageRow(
  storage: any,
  opts: HealthCheckOptions,
): Promise<StorageHealthResult> {
  let result: StorageHealthResult
  try {
    const ttl = opts.ttlMs ?? DEFAULT_TTL_MS
    const cached = opts.bypass ? null : readCachedHealth(storage)
    if (cached) {
      result = cached
    } else {
      result = await checkStorageHealth(storage, opts.timeoutMs)
      writeCachedHealth(storage, result, ttl)
    }
  } catch (e) {
    // checkStorageHealth already folds driver errors in; this guards against
    // unexpected throws (e.g. a malformed storage row) so one bad row can
    // never abort a batch.
    result = {
      id: storage?.id,
      mount_path: storage?.mount_path || "",
      driver: storage?.driver || "",
      status: "exception",
      message: normalizeErrorMessage(e),
      checked_at: new Date().toISOString(),
    }
  }
  if (storage) applyHealthResult(storage, result)
  return result
}

/** 并发执行但不得超过 limit，结果按输入顺序返回 */
export async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  if (items.length === 0) return results
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await fn(items[index])
    }
  }
  const workers = Math.max(1, Math.min(limit, items.length))
  await Promise.all(Array.from({ length: workers }, () => worker()))
  return results
}

/**
 * Probe a single storage by id, persist the outcome and return the result.
 * Returns null when the id does not exist.
 */
export async function checkStorageById(
  id: number,
  envCtx?: any,
  optsOrTimeout?: HealthCheckOptions | number,
  persistArg = true,
  bypassArg = false,
): Promise<StorageHealthResult | null> {
  const opts = resolveHealthOptions(optsOrTimeout, persistArg, bypassArg)
  const db = await getDb(envCtx)
  const storage = (db.storages || []).find((s: any) => s.id === id)
  if (!storage) return null
  const result = await probeStorageRow(storage, opts)
  if (opts.persist !== false) await saveDb(db, envCtx)
  return result
}

/**
 * Probe every storage with bounded concurrency (MAX_PARALLEL_CHECKS).
 * Rows are independent — one failing probe never affects the others — and the
 * returned array keeps the input order so callers can map results by index.
 */
export async function checkAllStorages(
  envCtx?: any,
  optsOrTimeout?: HealthCheckOptions | number,
  persistArg = true,
  bypassArg = false,
): Promise<StorageHealthResult[]> {
  const opts = resolveHealthOptions(optsOrTimeout, persistArg, bypassArg)
  const db = await getDb(envCtx)
  const storages: any[] = db.storages || []
  const results = await mapWithLimit(storages, MAX_PARALLEL_CHECKS, (storage) =>
    probeStorageRow(storage, opts),
  )
  if (opts.persist !== false) await saveDb(db, envCtx)
  return results
}

export interface ScheduledHealthCheckOptions extends HealthCheckOptions {
  /** Cloudflare Workers 的 ctx.waitUntil：响应返回后继续跑完后台探测 */
  waitUntil?: (promise: Promise<unknown>) => void
}

/**
 * 探测并异步回填：立即返回，不阻塞调用方（创建/编辑存储的保存路径）。
 * 结果稍后写入 DB，前端重新拉列表即可看到——保存动作不被慢驱动拖住。
 */
export function scheduleStorageHealthCheck(
  id: number,
  envCtx?: any,
  opts: ScheduledHealthCheckOptions = {},
): Promise<void> {
  const task = (async () => {
    const db = await getDb(envCtx)
    const storage = (db.storages || []).find((s: any) => s.id === id)
    if (!storage) return
    // 刚保存过的配置必须真探测：缓存键里的 modified 已变，这里再显式 bypass
    await probeStorageRow(storage, { ...opts, bypass: opts.bypass ?? true })
    if (opts.persist !== false) await saveDb(db, envCtx)
  })().catch((e) => {
    console.warn("[health] background probe failed:", e)
  })
  if (opts.waitUntil) {
    try {
      opts.waitUntil(task)
    } catch {
      // execution context 不可用时只能尽力而为
    }
  }
  return task
}
