import type { DbSnapshot } from "./types"

export interface TableDef {
  name: "settings" | "users" | "storages" | "metas" | "shares" | "plugins"
  idField: string
  d1: string
}

export const TABLES: TableDef[] = [
  { name: "settings", idField: "key", d1: "nl_settings" },
  { name: "users", idField: "id", d1: "nl_users" },
  { name: "storages", idField: "id", d1: "nl_storages" },
  { name: "metas", idField: "id", d1: "nl_metas" },
  { name: "shares", idField: "id", d1: "nl_shares" },
  { name: "plugins", idField: "id", d1: "nl_plugins" },
]

export const META_TABLE = "nl_meta"

export const D1_DDL = `
CREATE TABLE IF NOT EXISTS ${META_TABLE} (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rev INTEGER NOT NULL DEFAULT 0,
  extras TEXT,
  updated_at TEXT
);
INSERT OR IGNORE INTO ${META_TABLE} (id, rev, extras, updated_at) VALUES (1, 0, '{}', '');
${TABLES.map(
  (t) => `CREATE TABLE IF NOT EXISTS ${t.d1} (
  id TEXT PRIMARY KEY,
  ord INTEGER NOT NULL DEFAULT 0,
  doc TEXT NOT NULL,
  updated_at TEXT
);`,
).join("\n")}
CREATE TABLE IF NOT EXISTS nl_oplogs (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  doc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS nl_oplogs_ts ON nl_oplogs(ts);
`

export interface SnapshotParts {
  tables: Record<string, any[]>
  extras: Record<string, any>
}

export function splitSnapshot(db: DbSnapshot | any): SnapshotParts {
  const source: any = db || {}
  const tables: Record<string, any[]> = {}
  for (const t of TABLES) {
    tables[t.name] = Array.isArray(source[t.name]) ? source[t.name] : []
  }
  const extras: Record<string, any> = {}
  for (const key of Object.keys(source)) {
    if (TABLES.some((t) => t.name === key)) continue
    if (source[key] === undefined) continue
    extras[key] = source[key]
  }
  return { tables, extras }
}

export function joinSnapshot(
  tables: Record<string, any[]>,
  extras: Record<string, any> | null | undefined,
): DbSnapshot {
  const db: any = {}
  for (const t of TABLES) {
    db[t.name] = tables[t.name] || []
  }
  for (const [key, value] of Object.entries(extras || {})) {
    if (TABLES.some((t) => t.name === key)) continue
    db[key] = value
  }
  return db as DbSnapshot
}

export interface EntityDiff {
  upserts: { id: string; ord: number; item: any }[]
  deletes: string[]
  orderChanged: boolean
  changed: boolean
}

export function diffEntities(
  prev: any[],
  next: any[],
  idField: string,
): EntityDiff {
  const prevMap = new Map<string, any>()
  const prevOrder: string[] = []
  for (const item of prev) {
    const id = String(item?.[idField])
    prevMap.set(id, item)
    prevOrder.push(id)
  }
  const nextOrder = next.map((item) => String(item?.[idField]))
  const orderChanged = prevOrder.join("\u0000") !== nextOrder.join("\u0000")

  const upserts: { id: string; ord: number; item: any }[] = []
  const seen = new Set(nextOrder)
  const deletes: string[] = []
  for (const id of prevOrder) {
    if (!seen.has(id)) deletes.push(id)
  }

  next.forEach((item, ord) => {
    const id = String(item?.[idField])
    const prevItem = prevMap.get(id)
    if (
      orderChanged ||
      prevItem === undefined ||
      JSON.stringify(prevItem) !== JSON.stringify(item)
    ) {
      upserts.push({ id, ord, item })
    }
  })

  return {
    upserts,
    deletes,
    orderChanged,
    changed: upserts.length > 0 || deletes.length > 0,
  }
}

export function cloneDb(db: any): DbSnapshot {
  return JSON.parse(JSON.stringify(db ?? {}))
}

export function keyOf(kvInfo: any): any {
  if (!kvInfo || !kvInfo.binding) return null
  if (kvInfo.mode === "api") {
    return `${kvInfo.binding.accountId}::${kvInfo.binding.namespaceId}`
  }
  return kvInfo.binding
}
