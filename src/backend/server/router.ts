import { Hono } from "hono"
import { cors } from "hono/cors"
import { fsRouter } from "./fs"
import {
  authRouter,
  meHandler,
  meUpdateHandler,
  logoutHandler,
  meRouter,
} from "./auth"
import { adminRouter } from "./admin"
import { rawRouter } from "./raw"
import { publicRouter, cachePolicyGuard } from "./public"
import { installRouter } from "./install"
import { mcpRouter } from "./mcp"
import { debugRouter } from "./debug"
import { shareRouter } from "./share"
import { updatePwdHandler } from "./user"
import { getDb, getKvStatus, getStorageDiagnostics } from "../internal/model/db"

export function setupRouter(app: Hono) {
  // CORS Middleware
  app.use(
    "*",
    cors({
      origin: (origin) => origin,
      allowHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
      exposeHeaders: ["Content-Length", "Content-Type"],
      maxAge: 600,
      credentials: true,
    }),
  )

  // 缓存策略兜底（跟随 cors 之后挂载，避免影响 OPTIONS 预检）：
  // 写操作、未声明 Cache-Control 的响应、带凭证的「公共可缓存」响应 → no-store。
  // 策略常量与归类的唯一来源见 public.ts 顶部的 CACHE_CONTROL_VALUES。
  app.use("*", cachePolicyGuard)

  // API core sub-routing (mounted at /api by the parent)
  app.route("/raw", rawRouter)
  app.route("/fs", fsRouter)
  app.route("/auth", authRouter)
  app.route("/public", publicRouter)
  app.route("/install", installRouter)
  app.route("/admin", adminRouter)
  app.route("/mcp", mcpRouter)
  app.route("/debug", debugRouter)
  app.route("/share", shareRouter)

  // Direct short-paths for compatibility
  app.route("/d", rawRouter)
  app.route("/sd", rawRouter)
  app.route("/p", rawRouter)

  // Current user handler queried directly by the frontend
  app.get("/me", meHandler)
  app.post("/me/update", meUpdateHandler)
  app.route("/me", meRouter)
  app.post("/user/update_pwd", updatePwdHandler)
  app.get("/logout", logoutHandler)
  app.post("/logout", logoutHandler)

  // Simple service health check — includes version/brand so you can verify
  // the deployed Worker is running the latest build (dev vs prod consistency)
  app.get("/health", (c) =>
    c.json({
      ok: true,
      name: "NextList",
      version: "alpha0.2.1",
      environment: (c.env as any)?.ENVIRONMENT || "development",
    }),
  )

  // 存储自检：不需要登录，只暴露后端类型/条数/错误文本，不含任何密钥。
  // 用来区分「站点跑在哪个 Worker」以及「配置到底有没有落盘」。
  app.get("/healthz", async (c) => {
    // 轻量版：优先读进程内诊断；若本 isolate 还没解析过后端（首次请求），
    // 做一次 getDb 把 backend/revision 填充起来，之后就不再打 D1。
    let diag = getStorageDiagnostics()
    if (diag.backend === "memory") {
      try {
        await getDb(c.env)
      } catch {}
      diag = getStorageDiagnostics()
    }
    const payload: Record<string, any> = {
      ok: diag.backend !== "memory" && !diag.last_read_error,
      name: "NextList",
      version: "alpha0.2.1",
      backend: diag.backend,
      platform: diag.platform,
      layout: diag.layout,
      revision: diag.revision,
      read_error: diag.last_read_error,
      last_save: diag.last_save,
    }
    if (String(c.req.query("deep") || "") === "1") {
      try {
        const db = await getDb(c.env)
        const status = await getKvStatus(c.env)
        payload.deep = true
        payload.counts = status.counts
        payload.settings = db.settings?.length || 0
        payload.storages = db.storages?.length || 0
        payload.users = db.users?.length || 0
        payload.ok = !getStorageDiagnostics().last_read_error &&
          (payload.settings > 0 || payload.users > 0)
      } catch (err: any) {
        payload.error = err?.message || String(err)
        payload.ok = false
      }
    }
    return c.json(payload, payload.ok ? 200 : 503)
  })
}
