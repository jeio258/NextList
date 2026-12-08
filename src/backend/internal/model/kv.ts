/**
 * 小键（非主配置）的统一 KV 访问层。
 *
 * 主配置走 `store/`（D1 / KV 单键 / KV 行级），这里只处理那些"与主配置隔离"
 * 的小键：JWT 密钥、登录失败计数、操作日志、注销黑名单、审计日志。
 *
 * 之所以集中到一处：这些键原先在 4 个模块里各自实现了 blob/binding/REST
 * 三种模式的分支，任何一次修 bug 都只改到其中一两个（"改 A 坏 B" 的来源）。
 */
import type { KvInfo } from "./store/kv"
import { kvDeleteKey, kvReadString, kvWriteString } from "./store/kv"
import { detectD1Binding } from "./store"
import { getEnvCtx } from "./db"

// 纯 D1 部署时，小键（JWT 密钥 / 登录失败计数 / 注销黑名单）落在这张表里；
// 没有 KV 绑定也不会退化成"只在单实例内存里有效"。
const D1_KV_TABLE = "nl_kv"
let d1TableReady = false

function d1Of(env?: any): any | null {
  return detectD1Binding(
    env || getEnvCtx() || (typeof process !== "undefined" ? process.env : {}),
  )
}

async function ensureD1Table(d1: any): Promise<void> {
  if (d1TableReady) return
  await d1
    .prepare(
      `CREATE TABLE IF NOT EXISTS ${D1_KV_TABLE} (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER)`,
    )
    .run()
  d1TableReady = true
}

function toExpiresAt(ttl?: number): number | null {
  return ttl && ttl > 0 ? Math.floor(Date.now() / 1000) + Math.floor(ttl) : null
}

export type KvWriteOptions = { expirationTtl?: number }

async function resolveKv(env?: any): Promise<KvInfo | null> {
  try {
    const { getKvBinding } = await import("./db")
    const kvInfo = await getKvBinding(env)
    if (kvInfo.mode === "none" || !kvInfo.binding) return null
    return kvInfo as KvInfo
  } catch {
    return null
  }
}

export async function kvAvailable(env?: any): Promise<boolean> {
  if (d1Of(env)) return true
  return Boolean(await resolveKv(env))
}

export async function kvGetText(
  key: string,
  env?: any,
): Promise<string | null> {
  const info = await resolveKv(env)
  if (info) return kvReadString(info, key)
  const d1 = d1Of(env)
  if (!d1) return null
  try {
    await ensureD1Table(d1)
    const row = await d1
      .prepare(
        `SELECT v FROM ${D1_KV_TABLE} WHERE k = ? AND (exp IS NULL OR exp > ?)`,
      )
      .bind(key, Math.floor(Date.now() / 1000))
      .first()
    return row?.v ?? null
  } catch {
    return null
  }
}

export async function kvPutText(
  key: string,
  value: string,
  env?: any,
  opts?: KvWriteOptions,
): Promise<boolean> {
  const info = await resolveKv(env)
  if (info) {
    try {
      await kvWriteString(info, key, value, opts)
      return true
    } catch {
      return false
    }
  }
  const d1 = d1Of(env)
  if (!d1) return false
  try {
    await ensureD1Table(d1)
    await d1
      .prepare(
        `INSERT OR REPLACE INTO ${D1_KV_TABLE} (k, v, exp) VALUES (?, ?, ?)`,
      )
      .bind(key, value, toExpiresAt(opts?.expirationTtl))
      .run()
    return true
  } catch {
    return false
  }
}

export async function kvRemove(key: string, env?: any): Promise<void> {
  const info = await resolveKv(env)
  if (info) {
    try {
      await kvDeleteKey(info, key)
    } catch {
      // 删除失败不影响业务流程
    }
    return
  }
  const d1 = d1Of(env)
  if (!d1) return
  try {
    await ensureD1Table(d1)
    await d1.prepare(`DELETE FROM ${D1_KV_TABLE} WHERE k = ?`).bind(key).run()
  } catch {
    // 同上
  }
}

export async function kvGetJson<T = any>(
  key: string,
  env?: any,
): Promise<T | null> {
  const raw = await kvGetText(key, env)
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export async function kvPutJson(
  key: string,
  value: unknown,
  env?: any,
  opts?: KvWriteOptions,
): Promise<boolean> {
  return kvPutText(key, JSON.stringify(value), env, opts)
}
