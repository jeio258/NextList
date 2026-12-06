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
import { publicRouter } from "./public"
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
      version: "alpha0.2.0",
      environment: (c.env as any)?.ENVIRONMENT || "development",
    }),
  )

  // 存储自检：不需要登录，只暴露后端类型/条数/错误文本，不含任何密钥。
  // 用来区分「站点跑在哪个 Worker」以及「配置到底有没有落盘」。
  app.get("/healthz", async (c) => {
    const payload: Record<string, any> = {
      ok: false,
      name: "NextList",
      version: "alpha0.2.0",
    }
    try {
      const db = await getDb(c.env)
      const status = await getKvStatus(c.env)
      const diag = getStorageDiagnostics()
      payload.backend = status.backend
      payload.platform = status.platform
      payload.layout = status.layout
      payload.revision = diag.revision
      payload.counts = status.counts
      payload.settings = db.settings?.length || 0
      payload.storages = db.storages?.length || 0
      payload.users = db.users?.length || 0
      payload.read_error = diag.last_read_error
      payload.last_save = diag.last_save
      // JWT 密钥来源：无 KV 且未设 JWT_SECRET 时会退化为进程内随机，
      // 冷启动/多实例会导致登录态频繁失效，这里显式暴露给部署者。
      payload.jwt_secret_env = Boolean((c.env as any)?.JWT_SECRET)
      payload.ok =
        !diag.last_read_error && (payload.settings > 0 || payload.users > 0)
    } catch (err: any) {
      payload.error = err?.message || String(err)
    }
    return c.json(payload, payload.ok ? 200 : 503)
  })
}
