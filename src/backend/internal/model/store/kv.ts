import type { DbSnapshot, StoreBackend, StoreReadResult } from "./types"
import { TABLES, diffEntities, joinSnapshot, splitSnapshot } from "./schema"

const META_KEY = "nl:meta"
const INDEX_PREFIX = "nl:idx:"
const ROW_PREFIX = "nl:r:"
const LEGACY_KEY = "nextlist_config"

export const KV_LEGACY_REV = "kv:legacy"

export type KvInfo = { binding: any; platform: string; mode: string }

function apiUrl(binding: any, key: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${binding.accountId}/storage/kv/namespaces/${binding.namespaceId}/values/${encodeURIComponent(key)}`
}

export async function kvReadString(
  kv: KvInfo,
  key: string,
): Promise<string | null> {
  const { binding, mode } = kv
  if (!binding) return null
  if (mode === "api") {
    const res = await fetch(apiUrl(binding, key), {
      headers: { Authorization: `Bearer ${binding.token}` },
    })
    if (!res.ok) return null
    const text = await res.text()
    return text || null
  }
  // 单次 get：CF KV 的 get(key) 默认返回文本，EdgeOne/Blob 也接受；
  // 之前"返回 null 就再 get 一次"的写法让每个 miss 多花一次读配额。
  let value: any = null
  value = await binding.get(key)
  if (value === undefined || value === null) return null
  if (typeof value === "string") return value
  if (typeof value.text === "function") return await value.text()
  return JSON.stringify(value)
}

export async function kvWriteString(
  kv: KvInfo,
  key: string,
  value: string,
  opts?: { expirationTtl?: number },
): Promise<void> {
  const { binding, mode } = kv
  if (!binding) throw new Error("storage binding missing")
  if (mode === "api") {
    const res = await fetch(apiUrl(binding, key), {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${binding.token}`,
        "Content-Type": "text/plain",
      },
      body: value,
    })
    if (!res.ok) {
      throw new Error(`KV REST write failed: ${res.status} ${key}`)
    }
    return
  }
  if (typeof binding.put === "function") {
    await binding.put(key, value, opts)
    return
  }
  if (typeof binding.set === "function") {
    await binding.set(key, value, opts)
    return
  }
  throw new Error("storage binding has no write method")
}

export async function kvDeleteKey(kv: KvInfo, key: string): Promise<void> {
  const { binding, mode } = kv
  if (!binding) return
  if (mode === "api") {
    await fetch(apiUrl(binding, key), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${binding.token}` },
    })
    return
  }
  const del = binding.delete || binding.del
  if (typeof del === "function") await del.call(binding, key)
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let cursor = 0
  const workers = new Array(Math.min(limit, items.length || 1))
    .fill(0)
    .map(async () => {
      while (cursor < items.length) {
        const index = cursor++
        out[index] = await fn(items[index])
      }
    })
  await Promise.all(workers)
  return out
}

export class KvStore implements StoreBackend {
  readonly kind = "kv" as const
  readonly layoutTag = "row"
  readonly platform: string
  private readonly kv: KvInfo

  constructor(kvInfo: KvInfo) {
    this.kv = kvInfo
    this.platform = `${kvInfo.platform} · 行级键`
  }

  private rowKey(table: string, id: any): string {
    return `${ROW_PREFIX}${table}:${encodeURIComponent(String(id))}`
  }

  private indexKey(table: string): string {
    return `${INDEX_PREFIX}${table}`
  }

  private async readMeta(): Promise<{ rev: number; extras: any } | null> {
    const raw = await kvReadString(this.kv, META_KEY)
    if (!raw) return null
    try {
      const meta = JSON.parse(raw)
      return { rev: Number(meta?.rev) || 0, extras: meta?.extras || {} }
    } catch {
      return { rev: 0, extras: {} }
    }
  }

  async readRevision(): Promise<string | null> {
    const meta = await this.readMeta()
    return meta ? `kv:${meta.rev}` : null
  }

  async read(): Promise<StoreReadResult | null> {
    const meta = await this.readMeta()
    if (!meta) {
      const legacy = await kvReadString(this.kv, LEGACY_KEY)
      if (!legacy) return null
      try {
        return { rev: KV_LEGACY_REV, db: JSON.parse(legacy) as DbSnapshot }
      } catch {
        return null
      }
    }

    const tables: Record<string, any[]> = {}
    await Promise.all(
      TABLES.map(async (t) => {
        const rawIndex = await kvReadString(this.kv, this.indexKey(t.name))
        let ids: any[] = []
        if (rawIndex) {
          try {
            ids = JSON.parse(rawIndex)
          } catch {
            ids = []
          }
        }
        if (!Array.isArray(ids) || ids.length === 0) {
          tables[t.name] = []
          return
        }
        const rows = await mapLimit(ids, 12, (id) =>
          kvReadString(this.kv, this.rowKey(t.name, id)),
        )
        tables[t.name] = rows
          .filter((row): row is string => Boolean(row))
          .map((row) => JSON.parse(row))
      }),
    )

    return {
      rev: `kv:${meta.rev}`,
      db: joinSnapshot(tables, meta.extras),
    }
  }

  async write(prev: DbSnapshot | null, next: DbSnapshot): Promise<string> {
    const meta = await this.readMeta()
    const currentRev = meta?.rev ?? 0
    const prevParts = prev ? splitSnapshot(prev) : null
    const nextParts = splitSnapshot(next)
    const now = new Date().toISOString()

    let changed = false
    const extrasChanged =
      JSON.stringify(prevParts?.extras || {}) !==
      JSON.stringify(nextParts.extras || {})

    for (const t of TABLES) {
      const prevArr = prevParts?.tables[t.name] || []
      const nextArr = nextParts.tables[t.name]
      const diff = diffEntities(prevArr, nextArr, t.idField)
      const prevIds = prevArr.map((item) => String(item?.[t.idField]))
      const nextIds = nextArr.map((item) => String(item?.[t.idField]))
      const indexChanged = prevIds.join("\u0000") !== nextIds.join("\u0000")
      if (!diff.changed && !indexChanged) continue
      changed = true

      await mapLimit(diff.upserts, 8, (op) =>
        kvWriteString(
          this.kv,
          this.rowKey(t.name, op.id),
          JSON.stringify(op.item),
        ),
      )
      for (const id of diff.deletes) {
        await kvDeleteKey(this.kv, this.rowKey(t.name, id))
      }
      if (indexChanged) {
        await kvWriteString(
          this.kv,
          this.indexKey(t.name),
          JSON.stringify(nextIds),
        )
      }
    }

    if (!changed && !extrasChanged) return `kv:${currentRev}`

    const rev = currentRev + 1
    await kvWriteString(
      this.kv,
      META_KEY,
      JSON.stringify({
        rev,
        extras: nextParts.extras,
        updated_at: now,
      }),
    )
    return `kv:${rev}`
  }

  async status(): Promise<Record<string, any>> {
    const meta = await this.readMeta()
    const counts: Record<string, number> = {}
    await Promise.all(
      TABLES.map(async (t) => {
        const raw = await kvReadString(this.kv, this.indexKey(t.name))
        try {
          counts[t.name] = raw ? JSON.parse(raw).length : 0
        } catch {
          counts[t.name] = 0
        }
      }),
    )
    return {
      connected: true,
      layout: meta
        ? "row"
        : (await kvReadString(this.kv, LEGACY_KEY))
          ? "blob"
          : "empty",
      hasData: Boolean(meta),
      counts,
    }
  }
}

export function createKvBackend(kvInfo: KvInfo): KvStore {
  return new KvStore(kvInfo)
}
