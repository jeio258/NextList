import type { DbSnapshot, StoreBackend, StoreReadResult } from "./types"
import {
  createKvBackend,
  KV_LEGACY_REV,
  kvReadString,
  kvWriteString,
  type KvInfo,
} from "./kv"

const BLOB_KEY = "nextlist_config"
const DEFAULT_TTL_MS = 10_000

export type StoreOps = { reads: number; writes: number }

/**
 * KV 低模式：整库仍是单键 `nextlist_config`（一次读写 = 一次配额），
 * 但用进程内缓存 + 内容去重把配额消耗压下来：
 * - 读：TTL 内的 getDb 不再读 KV（同一请求/同一实例只有一次读）
 * - 写：内容与上次落盘完全一致时跳过（健康检查回写、重复保存都是 0 次写）
 * 行级布局（`DB_LAYOUT=row`）换来单实体写入，但读/写次数都高得多。
 */
export class BlobStore implements StoreBackend {
  readonly kind = "kv" as const
  readonly layoutTag = "blob"
  readonly platform: string
  private cache: {
    rev: string
    raw: string
    db: DbSnapshot
    at: number
  } | null = null
  private lastRaw: string | null = null
  private emptyAt = 0
  private ops: StoreOps = { reads: 0, writes: 0 }

  constructor(
    private readonly kv: KvInfo,
    private readonly ttlMs = DEFAULT_TTL_MS,
  ) {
    this.platform = `${kv.platform} · 单键低模式`
  }

  private fresh(): boolean {
    return Boolean(this.cache && Date.now() - this.cache.at < this.ttlMs)
  }

  async readRevision(): Promise<string | null> {
    if (this.fresh()) return this.cache!.rev
    // 空库也要缓存：否则全新实例每次 getDb 都读一次 KV
    if (this.emptyAt && Date.now() - this.emptyAt < this.ttlMs) {
      return "blob:empty"
    }
    return null
  }

  async read(): Promise<StoreReadResult | null> {
    if (this.fresh()) {
      return { rev: this.cache!.rev, db: this.cache!.db }
    }
    if (this.emptyAt && Date.now() - this.emptyAt < this.ttlMs) return null

    const raw = await kvReadString(this.kv, BLOB_KEY)
    this.ops.reads += 1
    if (raw) {
      try {
        const db = JSON.parse(raw) as DbSnapshot
        this.cache = { rev: `blob:${Date.now()}`, raw, db, at: Date.now() }
        this.lastRaw = raw
        return { rev: this.cache.rev, db }
      } catch {
        return null
      }
    }

    // 反向迁移：整键缺失但行级键里有数据（曾被 DB_LAYOUT=row 写过）
    try {
      const rows = await createKvBackend(this.kv).read()
      if (rows && rows.rev !== KV_LEGACY_REV) {
        const rev = await this.write(null, rows.db)
        return { rev, db: rows.db }
      }
    } catch {
      // 行级键不可读时直接当作空库
    }
    this.emptyAt = Date.now()
    return null
  }

  async write(_prev: DbSnapshot | null, next: DbSnapshot): Promise<string> {
    const raw = JSON.stringify(next)
    if (this.lastRaw === raw && this.cache) {
      return this.cache.rev
    }
    await kvWriteString(this.kv, BLOB_KEY, raw)
    this.ops.writes += 1
    this.emptyAt = 0
    this.lastRaw = raw
    this.cache = { rev: `blob:${Date.now()}`, raw, db: next, at: Date.now() }
    return this.cache.rev
  }

  async status(): Promise<Record<string, any>> {
    return {
      connected: true,
      layout: "blob",
      hasData: Boolean(this.cache || this.lastRaw),
      counts: {},
      ops: { ...this.ops },
      cache_ttl_ms: this.ttlMs,
    }
  }
}

export function createBlobBackend(kvInfo: KvInfo, ttlMs?: number): BlobStore {
  return new BlobStore(kvInfo, ttlMs)
}
