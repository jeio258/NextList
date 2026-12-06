import { createKvBackend } from "./kv"
import { createD1Backend } from "./d1"
import { createBlobBackend } from "./blob"

export { createKvBackend, createD1Backend, createBlobBackend }
export { KV_LEGACY_REV } from "./kv"

/**
 * 行级布局（DB_LAYOUT=row）状态标记 —— EXPERIMENTAL。
 *
 * 行级布局把每个实体拆成一行（TABLES / splitSnapshot / joinSnapshot 及
 * d1.ts、kv.ts 的 `layoutTag = "row"` 路径），换来单实体写入，但读/写次数
 * 比整快照布局高一个量级（见 blob.ts 顶部说明）。目前仅作为可选布局保留，
 * 不改变默认行为，也不在运行时分叉。
 */
export const STORE_ROW_LAYOUT_STATUS = "experimental" as const

/** 存储布局：snapshot 为默认稳定布局，row 为实验性布局。 */
export type StoreLayout = "snapshot" | "row"

export interface StoreLayoutStatus {
  snapshot: "stable"
  row: typeof STORE_ROW_LAYOUT_STATUS
}

/** 布局稳定性声明（供 admin/status 输出使用，不参与读写逻辑）。 */
export const STORE_LAYOUT_STATUS: StoreLayoutStatus = {
  snapshot: "stable",
  row: STORE_ROW_LAYOUT_STATUS,
}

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
