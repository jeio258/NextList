import { Hono } from "hono"
import { setupRouter } from "./server/router"
import { rawRouter } from "./server/raw"
import { webdavRouter } from "./server/webdav"
import {
  getSettingsView,
  runInDbRequestScope,
  setEnvCtx,
} from "./internal/model/db"

const app = new Hono()

// SPA 兜底 HTML（由 EdgeOne 入口 api/_makers.ts 在构建期注入 dist/index.html；
// 其他平台入口不注入，保持原有 ASSETS / 404 行为）
let spaFallbackHtml: string | null = null

export function setSpaFallbackHtml(html: string) {
  spaFallbackHtml = html
}

// 站点设置里的"自定义头部/自定义脚本"（customize_head / customize_body）。
// SPA 由 ASSETS/KV 直出，注入只能发生在服务端这一层。
// 缓存键 = (revision + 模板)：rev 未变时同一份模板只拼装一次；settings 取自
// db.ts 的内存索引，命中缓存不触发 getDb 装配。
let composedIndex: { key: string; html: string } | null = null

export function resetCustomHtmlCache() {
  composedIndex = null
}

/** 导出仅供测试：注入缓存行为需要直接验证 */
export async function composeIndexHtml(template: string): Promise<string> {
  const view = await getSettingsView()
  const key = `${view.rev ?? "none"}\u0000${template}`
  if (composedIndex?.key === key) return composedIndex.html

  const head = String(view.settings.customize_head ?? "").trim()
  const body = String(view.settings.customize_body ?? "").trim()
  let html = template
  if (head) html = html.replace(/<\/head>/i, `${head}\n</head>`)
  if (body) html = html.replace(/<\/body>/i, `${body}\n</body>`)
  composedIndex = { key, html }
  return html
}

app.use("*", async (c, next) => {
  const start = Date.now()
  // 关键：每个请求注入 KV binding 上下文（CF Workers 多实例/冷启动时
  // 模块级 globalEnvCtx 为 null，会导致 getDb()/saveDb() 退回内存模式，
  // 网盘账号密码与 access_token 无法从 KV 持久化读取）
  setEnvCtx(c.env)
  console.log(`[Backend] ${c.req.method} ${c.req.path}`)
  // 请求级 db 作用域：同一请求内多次 getDb 只探测一次 backend revision
  await runInDbRequestScope(async () => {
    await next()
    console.log(`[Backend] ${c.res.status} (${Date.now() - start}ms)`)
  })
})

// 在 Serverless 环境中，所有逻辑都是无状态的且由请求触发。
// 这里不应该初始化任何常驻的后台任务 (如 Cron 或 线程池)。

// 挂载 API 到 /api
const api = new Hono()
setupRouter(api)
app.route("/api", api)

// Mount specific short paths at root for better compatibility
app.route("/d", rawRouter)
app.route("/sd", rawRouter)
app.route("/p", rawRouter)

// WebDAV server (RFC 4918) — mounted before the static/SPA catch-all so
// PROPFIND/PUT/MOVE/... never fall through to index.html
app.route("/dav", webdavRouter)

// 带内容哈希的构建产物（/assets/*、/static/*）可安全长期强缓存。
// HTML 入口、/api/*、/dav 等动态路径绝不加该头。
// 缓存策略唯一来源：EdgeOne/Pages 的 public/_headers 与 scripts/test-asset-cache.mts
// 都以此为准，不得各自写死字符串。
//   /assets/*  —— Vite 产物，文件名带内容 hash，可安全一年 immutable。
//   /static/*  —— monaco/katex/mermaid 等预览库，URL 不带 hash：7 天 + SWR，
//                 升级后最多 7 天收敛，代价是每周至多一次条件请求（304 极轻）。
//   index.html —— 浏览器不强缓存，边缘 60s，保证发版后不再拿到旧壳。
export const HASHED_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable"
export const UNHASHED_ASSET_CACHE_CONTROL =
  "public, max-age=604800, s-maxage=604800, stale-while-revalidate=86400"
export const HTML_CACHE_CONTROL = "public, max-age=0, s-maxage=60, must-revalidate"
const HASHED_PREFIXES = ["/assets/"]
const UNHASHED_PREFIXES = ["/static/"]

/** 解码并折叠 `.` / `..`，避免 `/assets/../index.html` 之类误命中强缓存。 */
function normalizePathname(pathname: string): string {
  let decoded = pathname
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    // 非法百分号编码：保持原样，后续判定自然不会命中静态前缀
  }
  const segments: string[] = []
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return `/${segments.join("/")}`
}

/** 是否为可长期强缓存的静态产物路径（导出仅供测试）。 */
export function assetCacheControl(pathname: string): string | null {
  const normalized = normalizePathname(pathname)
  if (HASHED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return HASHED_ASSET_CACHE_CONTROL
  }
  if (UNHASHED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return UNHASHED_ASSET_CACHE_CONTROL
  }
  return null
}

/** 是否为带内容 hash 的构建产物（导出仅供测试）。 */
export function isImmutableAssetPath(pathname: string): boolean {
  return assetCacheControl(pathname) !== null
}

/** 静态产物响应改写为长缓存（保留状态码、ETag 等原有头部）。 */
function withAssetCache(res: Response, cacheControl: string): Response {
  const headers = new Headers(res.headers)
  headers.set("Cache-Control", cacheControl)
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}

/** 直出 index.html 时注入自定义头部/脚本，并统一 no-cache。 */
async function serveIndexFromResponse(
  c: any,
  res: Response,
): Promise<Response> {
  const headers = new Headers(res.headers)
  headers.set("Cache-Control", HTML_CACHE_CONTROL)
  headers.set("Content-Type", "text/html; charset=utf-8")
  if (c.req.method === "HEAD" || res.status !== 200) {
    return new Response(res.body, { status: res.status, headers })
  }
  const html = await composeIndexHtml(await res.text())
  return new Response(html, { status: 200, headers })
}

app.all("*", async (c) => {
  const env = c.env as any
  if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
    const url = new URL(c.req.url)
    const res = await env.ASSETS.fetch(c.req.raw)
    if (res.status !== 404) {
      // 修复「部署新版本后生产环境仍是旧界面」：index.html 若不设缓存头，
      // 会被 Cloudflare 边缘/浏览器长期缓存，导致旧 HTML 引用旧 hash 的 JS/CSS。
      // 只对 HTML 入口 no-cache（JS/CSS 带 hash 可安全长期缓存）。
      if (url.pathname === "/" || url.pathname === "/index.html") {
        return serveIndexFromResponse(c, res)
      }
      // 静态产物强缓存：仅作用于 ASSETS 实际命中的 /assets/*、/static/*。
      // SPA fallback 与 EdgeOne 内联壳仍走 no-cache。
      const assetCache = assetCacheControl(url.pathname)
      if (assetCache) {
        return withAssetCache(res, assetCache)
      }
      return res
    }
    // SPA fallback: return index.html for non-asset routes (e.g. /login, /manage)
    // 不能取 /index.html：Cloudflare Assets 会把 *.html 301 到无后缀路径，
    // 我们把这个 301 原样返回给浏览器，就表现为"访问任何深层路径都被跳回首页"。
    // 统一从 "/" 取模板（Assets 对 "/" 直接 200 返回 index.html，不重定向）。
    const indexReq = new Request(new URL("/", url).toString(), c.req.raw)
    return serveIndexFromResponse(c, await env.ASSETS.fetch(indexReq))
  }
  // EdgeOne 等 ASSETS 缺席的环境：直接返回构建期内联的 SPA 壳，
  // 避免前端路由（/@manage/* 等）落到 404 文本导致整站不可达
  if (spaFallbackHtml && (c.req.method === "GET" || c.req.method === "HEAD")) {
    const html =
      c.req.method === "HEAD"
        ? spaFallbackHtml
        : await composeIndexHtml(spaFallbackHtml)
    return c.body(html, 200, {
      "Content-Type": "text/html; charset=utf-8",
      // HTML 入口必须 no-cache，否则新版本部署后旧 HTML 仍引用旧 hash 的 JS/CSS
      "Cache-Control": "no-cache, must-revalidate",
    })
  }
  return c.text("404 Not Found", 404)
})

export default app
