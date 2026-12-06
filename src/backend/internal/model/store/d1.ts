import type { DbSnapshot, StoreBackend, StoreReadResult } from "./types"
import {
  D1_DDL,
  META_TABLE,
  TABLES,
  diffEntities,
  joinSnapshot,
  splitSnapshot,
} from "./schema"

const BATCH_LIMIT = 50

// 表结构缺失的报错（D1 与 node:sqlite 都是 "no such table: nl_meta"，
// 部分驱动会包成 "...: SQLITE_ERROR: no such table"）
const SCHEMA_MISSING =
  /no such table|no such column|no such index|unknown table|does not exist/i

type D1Like = {
  prepare: (sql: string) => any
  batch: (statements: any[]) => Promise<any[]>
  exec?: (sql: string) => Promise<any>
}

export class D1Store implements StoreBackend {
  readonly kind = "d1" as const
  readonly layoutTag = "table"
  readonly platform = "Cloudflare D1 · 表级"
  private ready = false
  private schemaBuild: Promise<void> | null = null

  constructor(private readonly db: D1Like) {}

  /**
   * 冷启动不跑 DDL：先按「表已存在」（migrations 或上次部署建过）直接读，
   * 只有报错是表/列缺失才建表并重试一次——省掉每次冷启动的一次写往返。
   */
  private async withSchema<T>(operation: () => Promise<T>): Promise<T> {
    if (this.ready) return operation()
    try {
      const result = await operation()
      this.ready = true
      return result
    } catch (err: any) {
      if (!SCHEMA_MISSING.test(String(err?.message || err))) throw err
      await this.buildSchema()
      const result = await operation()
      this.ready = true
      return result
    }
  }

  private buildSchema(): Promise<void> {
    if (this.schemaBuild) return this.schemaBuild
    this.schemaBuild = (async () => {
      try {
        if (typeof this.db.exec === "function") {
          await this.db.exec(D1_DDL)
        } else {
          for (const statement of D1_DDL.split(";").map((s) => s.trim())) {
            if (statement) await this.db.prepare(statement).run()
          }
        }
      } catch (err: any) {
        // 建表失败不应让整站读不出数据：记录原因，让重试自己报错
        //（表已由 `wrangler d1 migrations apply` 建好时，这里失败也无所谓）
        console.error(
          "[DB/D1] ensureSchema failed:",
          err?.message || String(err),
        )
      }
    })()
    return this.schemaBuild
  }

  private async readMeta(): Promise<{ rev: number; extras: any }> {
    const row = await this.db
      .prepare(`SELECT rev, extras FROM ${META_TABLE} WHERE id = 1`)
      .first()
    if (!row) return { rev: 0, extras: {} }
    let extras: any = {}
    try {
      extras = row.extras ? JSON.parse(row.extras) : {}
    } catch {
      extras = {}
    }
    return { rev: Number(row.rev) || 0, extras }
  }

  async readRevision(): Promise<string | null> {
    return this.withSchema(async () => {
      const meta = await this.readMeta()
      return `d1:${meta.rev}`
    })
  }

  async read(): Promise<StoreReadResult | null> {
    return this.withSchema(async () => {
      const meta = await this.readMeta()
      const tables: Record<string, any[]> = {}
      let total = 0

      await Promise.all(
        TABLES.map(async (t) => {
          const result = await this.db
            .prepare(`SELECT doc FROM ${t.d1} ORDER BY ord ASC`)
            .all()
          const rows = (result?.results || [])
            .map((row: any) => {
              try {
                return JSON.parse(row.doc)
              } catch {
                return null
              }
            })
            .filter(Boolean)
          tables[t.name] = rows
          total += rows.length
        }),
      )

      if (
        total === 0 &&
        meta.rev === 0 &&
        Object.keys(meta.extras).length === 0
      ) {
        return null
      }

      return {
        rev: `d1:${meta.rev}`,
        db: joinSnapshot(tables, meta.extras),
      }
    })
  }

  async write(prev: DbSnapshot | null, next: DbSnapshot): Promise<string> {
    return this.withSchema(async () => {
      const meta = await this.readMeta()
      const currentRev = meta.rev
      const prevParts = prev ? splitSnapshot(prev) : null
      const nextParts = splitSnapshot(next)
      const now = new Date().toISOString()

      const statements: any[] = []

      for (const t of TABLES) {
        const prevArr = prevParts?.tables[t.name] || []
        const nextArr = nextParts.tables[t.name]
        const diff = diffEntities(prevArr, nextArr, t.idField)
        const prevIds = prevArr.map((item) => String(item?.[t.idField]))
        const nextIds = nextArr.map((item) => String(item?.[t.idField]))
        const indexChanged = prevIds.join("\u0000") !== nextIds.join("\u0000")
        if (!diff.changed && !indexChanged) continue

        for (const op of diff.upserts) {
          statements.push(
            this.db
              .prepare(
                `INSERT OR REPLACE INTO ${t.d1} (id, ord, doc, updated_at) VALUES (?, ?, ?, ?)`,
              )
              .bind(op.id, op.ord, JSON.stringify(op.item), now),
          )
        }
        for (const id of diff.deletes) {
          statements.push(
            this.db.prepare(`DELETE FROM ${t.d1} WHERE id = ?`).bind(id),
          )
        }
      }

      const extrasChanged =
        JSON.stringify(prevParts?.extras || {}) !==
        JSON.stringify(nextParts.extras || {})

      if (statements.length === 0 && !extrasChanged) {
        return `d1:${currentRev}`
      }

      const rev = currentRev + 1
      statements.push(
        this.db
          .prepare(
            `UPDATE ${META_TABLE} SET rev = ?, extras = ?, updated_at = ? WHERE id = 1`,
          )
          .bind(rev, JSON.stringify(nextParts.extras || {}), now),
      )

      for (let i = 0; i < statements.length; i += BATCH_LIMIT) {
        await this.db.batch(statements.slice(i, i + BATCH_LIMIT))
      }

      return `d1:${rev}`
    })
  }

  async status(): Promise<Record<string, any>> {
    return this.withSchema(async () => {
      const meta = await this.readMeta()
      const counts: Record<string, number> = {}
      await Promise.all(
        TABLES.map(async (t) => {
          const row = await this.db
            .prepare(`SELECT COUNT(*) AS n FROM ${t.d1}`)
            .first()
          counts[t.name] = Number(row?.n) || 0
        }),
      )
      const hasData = Object.values(counts).some((n) => n > 0)
      return { connected: true, layout: "table", hasData, counts }
    })
  }
}

export function createD1Backend(binding: D1Like): D1Store {
  return new D1Store(binding)
}
