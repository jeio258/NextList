import { createKvBackend } from "./kv"
import { createD1Backend } from "./d1"
import { createBlobBackend } from "./blob"

export { createKvBackend, createD1Backend, createBlobBackend }
export { KV_LEGACY_REV } from "./kv"
export { TABLES, splitSnapshot, joinSnapshot, cloneDb, keyOf } from "./schema"
export type { DbSnapshot, StoreBackend, StoreReadResult } from "./types"

const D1_BINDING_KEYS = ["DB", "NEXTLIST_DB", "DATABASE_D1", "D1"]

export function detectD1Binding(env: any): any | null {
  const scope = env || {}
  const g = typeof globalThis !== "undefined" ? (globalThis as any) : {}
  for (const key of D1_BINDING_KEYS) {
    const candidate = scope[key] || g[key]
    if (
      candidate &&
      typeof candidate.prepare === "function" &&
      typeof candidate.batch === "function"
    ) {
      return candidate
    }
  }
  return null
}
