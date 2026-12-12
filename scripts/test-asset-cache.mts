// 静态产物缓存头测试：/assets/*、/static/* 长缓存；index.html / api / dav 不受影响。
//
// Run: npx tsx --test scripts/test-asset-cache.mts
import test from "node:test"
import assert from "node:assert/strict"
import app, {
  assetCacheControl,
  HASHED_ASSET_CACHE_CONTROL,
  UNHASHED_ASSET_CACHE_CONTROL,
  HTML_CACHE_CONTROL,
} from "../src/backend/index"

const IMMUTABLE = HASHED_ASSET_CACHE_CONTROL
const STATIC_ASSET = UNHASHED_ASSET_CACHE_CONTROL
const INDEX_HTML_CACHE = HTML_CACHE_CONTROL
const INDEX_HTML =
  '<!doctype html><html><head><title>Loading...</title></head><body><div id="root"></div></body></html>'

/** 模拟 Cloudflare ASSETS 绑定：静态文件 200，未命中（含显式 missing）404。 */
function createAssetsEnv(options: { missing?: string[] } = {}) {
  const missing = new Set(options.missing ?? [])
  const hits: string[] = []
  const env = {
    ASSETS: {
      async fetch(req: Request) {
        const { pathname } = new URL(req.url)
        hits.push(pathname)
        if (missing.has(pathname)) {
          return new Response("Not Found", { status: 404 })
        }
        if (pathname === "/" || pathname === "/index.html") {
          return new Response(INDEX_HTML, {
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "public, max-age=0, must-revalidate",
              ETag: '"index-etag"',
            },
          })
        }
        if (
          pathname.startsWith("/assets/") ||
          pathname.startsWith("/static/")
        ) {
          return new Response("/* built asset */", {
            headers: {
              "Content-Type": "text/javascript; charset=utf-8",
              "Cache-Control": "public, max-age=0, must-revalidate",
              ETag: '"asset-etag"',
            },
          })
        }
        return new Response("Not Found", { status: 404 })
      },
    },
  }
  return { env, hits }
}

async function request(
  path: string,
  init: RequestInit = {},
  env: any = createAssetsEnv().env,
) {
  const res = await app.request(path, init, env)
  return res
}

test("/assets/x.js 返回 immutable 长缓存", async () => {
  const res = await request("/assets/x.js")
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), IMMUTABLE)
  // 原有头部不被破坏
  assert.equal(res.headers.get("etag"), '"asset-etag"')
  assert.match(res.headers.get("content-type") ?? "", /javascript/)
  assert.equal(await res.text(), "/* built asset */")
})

test("/static/* 无内容 hash，返回 7 天缓存 + SWR（不再 immutable）", async () => {
  const res = await request("/static/monaco-editor/loader.js")
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), STATIC_ASSET)
})

test("/assets/* 带查询串与 HEAD 请求同样长缓存", async () => {
  const withQuery = await request("/assets/x.js?v=1.2.3")
  assert.equal(withQuery.headers.get("cache-control"), IMMUTABLE)
  const head = await request("/assets/x.js", { method: "HEAD" })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get("cache-control"), IMMUTABLE)
})

test("/index.html 保持 no-cache，不被长缓存误伤", async () => {
  const res = await request("/index.html")
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), INDEX_HTML_CACHE)
  assert.match(res.headers.get("content-type") ?? "", /text\/html/)
})

test("/ 保持 no-cache", async () => {
  const res = await request("/")
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), INDEX_HTML_CACHE)
})

test("SPA fallback 返回的 index.html 保持 no-cache", async () => {
  const { env } = createAssetsEnv()
  const res = await request("/@manage/storage", {}, env)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), INDEX_HTML_CACHE)
  assert.match(await res.text(), /<div id="root"><\/div>/)
})

test("未命中的 /assets/* 走 SPA fallback，不被打上 immutable", async () => {
  // ASSETS 对未知文件返回 404 → Worker 回退 index.html，必须是 no-cache
  const { env } = createAssetsEnv({ missing: ["/assets/missing-hash.js"] })
  const res = await request("/assets/missing-hash.js", {}, env)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get("cache-control"), INDEX_HTML_CACHE)
})

test("/api/* 不添加 immutable", async () => {
  const res = await request("/api/health")
  assert.equal(res.status, 200)
  assert.notEqual(res.headers.get("cache-control"), IMMUTABLE)
})

test("/dav 不添加 immutable", async () => {
  const res = await request("/dav", { method: "PROPFIND" })
  assert.notEqual(res.headers.get("cache-control"), IMMUTABLE)
})

test("assetCacheControl 按前缀区分缓存层级（hash 产物 / 无 hash 预览库）", () => {
  for (const pathname of [
    "/assets/index-abc123.js",
    "/assets/nested/chunk.css",
    "/static/monaco-editor/loader.js",
    "/static/katex/katex.min.css",
  ]) {
    assert.equal(assetCacheControl(pathname), pathname.startsWith("/assets/") ? IMMUTABLE : STATIC_ASSET, pathname)
  }
  for (const pathname of [
    "/",
    "/index.html",
    "/manifest.json",
    "/api/health",
    "/api/p/test.txt",
    "/dav",
    "/dav/file.txt",
    "/assetsx/index.js",
    "/staticx/file.js",
    "/assets",
    "/static",
    "/assets/../index.html",
    "/assets/%2e%2e/index.html",
    "/assets/./../../index.html",
    "/ASSETS/index.js",
  ]) {
    assert.equal(assetCacheControl(pathname), null, pathname)
  }
})
