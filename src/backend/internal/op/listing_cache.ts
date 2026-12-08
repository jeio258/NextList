// 目录列表服务端缓存（进程内 Map，LRU 淘汰，无外部依赖）。
//
// 缓存对象只有 driver.list() 的原始结果（FileItem[]）；挂载点合并、类型计算、
// 分页等仍在 listItems() 里按请求实时完成，因此返回结构与分页语义不变。
//
// 缓存键 = 存储 id + 归一化物理路径 + 排序参数（order_by / order_direction）。
// 排序参数由驱动在服务端生效（addition.order_by / storage.order_by），它们
// 直接改变 list() 的返回顺序，必须参与键的构造，否则不同排序会互相串缓存。
// 另外叠加存储配置代际（storage.modified）：存储被编辑（改 root_folder_path /
// extract_folder / 驱动参数…）后旧条目自然不再命中，无需依赖 admin 侧接线。
// 由于键里含物理路径，失效必须使用同一套归一化规则（normalizeListingPath），
// 否则 "/a/b" 与 "/a//b/" 会被当作两条不同记录。
//
// 生命周期由存储行里的 cache_expiration（秒）控制：
//   undefined / "" / NaN → 默认 30 秒
//   0 / 负数           → 不缓存
// 进程重启即清空；没有 KV / D1 也能工作。

import type { FileItem } from "../driver/base"

/** 进程内条目上限；超出后按 LRU 淘汰最久未使用的条目。 */
export const LISTING_CACHE_MAX_ENTRIES = 500

/** 存储行未配置 cache_expiration 时的默认秒数。 */
export const DEFAULT_CACHE_EXPIRATION_SECONDS = 30

export interface ListingCacheRequest {
  /** 存储 id（存储行 id）。 */
  storageId: string | number
  /** 存储内物理路径；比较前统一归一化。 */
  physicalPath: string
  /** 排序字段（参与服务端排序时才有意义）。 */
  orderBy?: unknown
  /** 排序方向（ASC / DESC，大小写不敏感）。 */
  orderDirection?: unknown
  /**
   * 存储配置代际（storage.modified）。存储行被编辑后它的值会变，
   * 旧缓存自然不再命中——admin 侧失效接线缺失时不会读到旧配置的结果。
   */
  configVersion?: unknown
}

export interface ListingCacheEntry {
  storageId: string
  physicalPath: string
  orderBy: string
  orderDirection: string
  items: FileItem[]
  /** 写入时间（毫秒时间戳）。 */
  cachedAt: number
}

export interface ListingInvalidationTarget {
  /** 受影响的目录物理路径。 */
  path: string
  /** 是否连同该路径下的所有子目录缓存一起清除（删除 / 重命名 / 移动时用）。 */
  includeDescendants?: boolean
}

const listingCache = new Map<string, ListingCacheEntry>()

/**
 * 归一化物理路径：
 *  - 统一分隔符为 "/"（Windows 驱动会给出 "C:\\data"）
 *  - 折叠重复的 "/"，去掉末尾 "/"（根路径保留 "/"）
 * 不改大小写：大小写敏感性由驱动决定，这里只做表示层归一化。
 */
export function normalizeListingPath(path: unknown): string {
  const unified = String(path ?? "")
    .replace(/\\/g, "/")
    .trim()
  if (!unified) return "/"
  const collapsed = unified.replace(/\/{2,}/g, "/")
  if (collapsed === "/") return "/"
  const trimmed = collapsed.replace(/\/+$/, "")
  return trimmed || "/"
}

/** 归一化排序参数：大小写与首尾空白不影响缓存命中。 */
function normalizeSortValue(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
}

/** 构造缓存键；分隔符用 "\u0000"，物理路径里不可能出现该字符。 */
export function buildListingCacheKey(req: ListingCacheRequest): string {
  return [
    String(req.storageId ?? ""),
    normalizeListingPath(req.physicalPath),
    normalizeSortValue(req.orderBy),
    normalizeSortValue(req.orderDirection),
    normalizeSortValue(req.configVersion),
  ].join("\u0000")
}

/**
 * cache_expiration（秒）→ 毫秒 TTL；<= 0 表示禁用缓存，返回 0。
 * 缺省 / 非法值回落到 DEFAULT_CACHE_EXPIRATION_SECONDS。
 */
export function resolveCacheExpirationMs(seconds: unknown): number {
  if (seconds === undefined || seconds === null || seconds === "") {
    return DEFAULT_CACHE_EXPIRATION_SECONDS * 1000
  }
  const value = Number(seconds)
  if (!Number.isFinite(value)) return DEFAULT_CACHE_EXPIRATION_SECONDS * 1000
  if (value <= 0) return 0
  return value * 1000
}

function cloneItems(items: readonly FileItem[]): FileItem[] {
  // 浅拷贝即可：listItems 之后只往数组里 push 挂载点、给条目补 type。
  return (items || []).map((item) => ({ ...item }))
}

/**
 * 读取缓存。命中时刷新 LRU 位置，返回条目副本（调用方可以安全地修改数组）。
 * 过期条目顺手删除；ttlMs <= 0 直接视为未命中，不做任何缓存。
 */
export function readListingCache(
  req: ListingCacheRequest,
  ttlMs: number,
  now: number = Date.now(),
): FileItem[] | null {
  if (!(ttlMs > 0)) return null
  const key = buildListingCacheKey(req)
  const entry = listingCache.get(key)
  if (!entry) return null
  if (now - entry.cachedAt >= ttlMs) {
    listingCache.delete(key)
    return null
  }
  // Map 迭代顺序即插入顺序：删掉再写回，把条目挪到队尾（最近使用）。
  listingCache.delete(key)
  listingCache.set(key, entry)
  return cloneItems(entry.items)
}

/** 写入缓存（覆盖同键旧条目），并在超过上限时按 LRU 淘汰。 */
export function writeListingCache(
  req: ListingCacheRequest,
  items: readonly FileItem[],
  now: number = Date.now(),
): void {
  const key = buildListingCacheKey(req)
  const entry: ListingCacheEntry = {
    storageId: String(req.storageId ?? ""),
    physicalPath: normalizeListingPath(req.physicalPath),
    orderBy: normalizeSortValue(req.orderBy),
    orderDirection: normalizeSortValue(req.orderDirection),
    items: cloneItems(items),
    cachedAt: now,
  }
  listingCache.delete(key)
  listingCache.set(key, entry)
  while (listingCache.size > LISTING_CACHE_MAX_ENTRIES) {
    const oldest = listingCache.keys().next()
    if (oldest.done) break
    listingCache.delete(oldest.value)
  }
}

/**
 * 按「受影响路径前缀」精确清除某个存储的缓存：
 *  - 精确命中：目录自身列表变了（增删文件、上传覆盖）
 *  - includeDescendants：目录被删除 / 重命名 / 移动，其子目录缓存一并作废
 * 返回被清除的条目数。路径统一走 normalizeListingPath，避免表示差异漏清。
 */
export function invalidateListingPaths(
  storageId: string | number,
  targets: readonly ListingInvalidationTarget[],
): number {
  const sid = String(storageId ?? "")
  if (!sid || !targets || targets.length === 0) return 0

  const normalized = targets
    .map((target) => ({
      path: normalizeListingPath(target?.path),
      descendants: Boolean(target?.includeDescendants),
      valid: target?.path !== undefined && target?.path !== null,
    }))
    .filter((target) => target.valid && target.path !== "")
  if (normalized.length === 0) return 0

  let removed = 0
  for (const [key, entry] of listingCache) {
    if (entry.storageId !== sid) continue
    const hit = normalized.some((target) => {
      if (entry.physicalPath === target.path) return true
      if (!target.descendants) return false
      // "/" 前缀表示整个存储，其余前缀必须带 "/" 边界，
      // 否则 "/a" 会误伤 "/ab"。
      const prefix = target.path === "/" ? "" : target.path + "/"
      return entry.physicalPath.startsWith(prefix)
    })
    if (hit) {
      listingCache.delete(key)
      removed++
    }
  }
  return removed
}

/**
 * 清空某个存储的全部列表缓存。
 * 存储被修改 / 禁用 / 删除时调用（admin 侧接线不在本次写集内，
 * 由 storage.ts 以同名导出转出，供 admin 模块后续接入）。
 */
export function invalidateStorageListing(storageId: string | number): number {
  const sid = String(storageId ?? "")
  if (!sid) return 0
  let removed = 0
  for (const [key, entry] of listingCache) {
    if (entry.storageId !== sid) continue
    listingCache.delete(key)
    removed++
  }
  return removed
}

/** 当前缓存条目数（测试 / 观测用）。 */
export function getListingCacheSize(): number {
  return listingCache.size
}

/** 清空全部缓存（存储配置整体重载、测试隔离用）。 */
export function clearListingCache(): void {
  listingCache.clear()
}
