/**
 * OpenList-compatible export / import endpoints.
 *
 *   POST /api/admin/export          body { format?, password? }
 *   GET  /api/admin/export?format=&password=&download=1
 *   POST /api/admin/import?override=&password=&format=
 *
 * Both endpoints live under the admin router so the existing JWT admin
 * middleware applies. The exported payload is byte-compatible with the
 * backup file the OpenList web UI produces, which means it can be imported
 * straight from OpenList's own "Backup & Restore" page — and files exported
 * by OpenList can be imported here without any manual editing.
 *
 * Only standard HTTP + JSON is involved; no local file or database access
 * is shared between the two systems.
 */

import type { Hono } from "hono"
import { getDb, saveDb, defaultDb } from "../internal/model/db"
import { checkAllStorages } from "../internal/op/health"
import {
  assembleExport,
  encryptPayload,
  decryptPayload,
  importBackupData,
  convertImportStorage,
  type BackupLogCode,
  type BackupLogType,
  type BackupPayload,
} from "../compat/openlist"

export { convertImportStorage }

export type LogType = BackupLogType

export type LogParams = Record<string, string | number>

export type LogCode = BackupLogCode

export interface LogEntry {
  type: LogType
  msg: string
  code: LogCode
  params: LogParams
}

/**
 * English text used for the `msg` fallback field. The frontend renders
 * `backup.log.<code>` from the active locale and only falls back to `msg`
 * when that key is missing. Keep the `msg` field for API compatibility.
 */
const LOG_TEMPLATES: Record<LogCode, (p: LogParams) => string> = {
  setting_applied: (p) => `setting [${p.key}] applied`,
  setting_created: (p) => `setting [${p.key}] created`,
  setting_failed: (p) => `setting [${p.key}] failed: ${p.error}`,
  settings_applied: (p) => `${p.count} setting(s) applied`,
  no_settings: () => "no settings in backup",
  user_created: (p) => `user [${p.username}] created (password hash preserved)`,
  user_updated: (p) => `user [${p.username}] updated`,
  user_skipped: (p) => `user [${p.username}] exists, skipped`,
  user_failed: (p) => `user [${p.username}] failed: ${p.error}`,
  no_users: () => "no users in backup",
  no_importable_users: () => "no importable users in backup",
  storage_imported: (p) => `storage [${p.path}] (${p.driver}) imported`,
  unsupported_driver: (p) =>
    `storage [${p.path}] (${p.driver}) imported as disabled — driver unsupported by NextList`,
  storage_updated: (p) => `storage [${p.path}] updated`,
  storage_skipped: (p) => `storage [${p.path}] exists, skipped`,
  storage_invalid: (p) => `storage [${p.path}] invalid, skipped`,
  storage_failed: (p) => `storage [${p.path}] failed: ${p.error}`,
  no_storages: () => "no storages in backup",
  meta_created: (p) => `meta [${p.path}] created`,
  meta_updated: (p) => `meta [${p.path}] updated`,
  meta_skipped: (p) => `meta [${p.path}] exists, skipped`,
  meta_invalid: (p) => `meta [${p.path}] invalid, skipped`,
  meta_failed: (p) => `meta [${p.path}] failed: ${p.error}`,
  no_metas: () => "no metas in backup",
  share_created: (p) => `share [${p.id}] created`,
  share_skipped: (p) => `share [${p.id}] exists or invalid, skipped`,
  share_failed: (p) => `share [${p.id}] failed: ${p.error}`,
  shares_not_importable: (p) =>
    `${p.count} share(s) present but not importable from OpenList format — skipped`,
  done: () => "done",
}

export function makeLogEntry(
  type: LogType,
  code: LogCode,
  params: LogParams = {},
): LogEntry {
  return { type, msg: LOG_TEMPLATES[code](params), code, params }
}

export function registerCompatRoutes(adminRouter: Hono) {
  // -----------------------------------------------------------------------
  // POST /api/admin/export — body: { format?: "openlist"|"nextlist", password? }
  // -----------------------------------------------------------------------
  adminRouter.post("/export", async (c) => {
    const body = await c.req.json().catch(() => ({}))
    const format = body?.format === "nextlist" ? "nextlist" : "openlist"
    const password = typeof body?.password === "string" ? body.password : ""
    const db = await getDb(c.env)
    let payload = assembleExport(db, format)
    if (password) payload = encryptPayload(payload, password)
    return c.json({ code: 200, message: "success", data: payload })
  })

  // -----------------------------------------------------------------------
  // GET /api/admin/export?format=openlist&password=&download=1
  // Convenience variant for curl / direct download links.
  // -----------------------------------------------------------------------
  adminRouter.get("/export", async (c) => {
    const format =
      c.req.query("format") === "nextlist" ? "nextlist" : "openlist"
    const password = c.req.query("password") || ""
    const db = await getDb(c.env)
    let payload = assembleExport(db, format)
    if (password) payload = encryptPayload(payload, password)
    if (c.req.query("download")) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-")
      const name =
        format === "nextlist"
          ? `nextlist_backup_${stamp}.json`
          : `openlist_backup_${stamp}.json`
      c.header("Content-Disposition", `attachment; filename="${name}"`)
    }
    return c.json(payload)
  })

  // -----------------------------------------------------------------------
  // POST /api/admin/import?override=&password=&format=
  // Body: the backup payload ({encrypted, settings, users, storages, ...}).
  // -----------------------------------------------------------------------
  adminRouter.post("/import", async (c) => {
    const override = ["true", "1", "yes"].includes(
      (c.req.query("override") || "").toLowerCase(),
    )
    const password = c.req.query("password") || ""
    const format =
      c.req.query("format") === "nextlist" ? "nextlist" : "openlist"
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return c.json({
        code: 400,
        message: "invalid backup payload",
        data: null,
      })
    }

    const log: LogEntry[] = []
    const push = (type: LogType, code: LogCode, params: LogParams = {}) =>
      log.push(makeLogEntry(type, code, params))
    const counts = {
      settings: 0,
      users: 0,
      storages: 0,
      metas: 0,
      shares: 0,
      skipped: 0,
      failed: 0,
    }

    try {
      const data: BackupPayload = body.encrypted
        ? decryptPayload(body, password)
        : body

      const db = await getDb(c.env)
      await importBackupData(
        db,
        data,
        { format, defaultSettings: defaultDb.settings, override },
        counts,
        push,
      )

      await saveDb(db, c.env)
      // Fire-and-forget: probe every storage (including freshly imported
      // ones) so the admin UI shows truthful statuses without user action.
      // Kept off the response path — cloud drivers can take seconds each.
      try {
        const ctx = (c as any).executionCtx
        if (ctx?.waitUntil) {
          ctx.waitUntil(checkAllStorages(c.env).catch((e) => console.warn("[health] checkAllStorages 后台探测失败:", e)))
        } else {
          void checkAllStorages(c.env).catch((e) => console.warn("[health] checkAllStorages 后台探测失败:", e))
        }
      } catch {
        // status probing is best-effort; never break the import response
      }
      return c.json({ code: 200, message: "success", data: { log, counts } })
    } catch (e: any) {
      return c.json({
        code: 400,
        message: e.message || "import failed",
        data: { log, counts },
      })
    }
  })
}
