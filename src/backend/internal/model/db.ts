// Global default configuration payload for Cloudflare Workers
import {
  createBlobBackend,
  createD1Backend,
  createKvBackend,
  cloneDb,
  detectD1Binding,
  keyOf,
} from "./store"
import type { DbSnapshot, StoreBackend } from "./store"
import { KV_LEGACY_REV } from "./store"

export const defaultDb = {
  settings: [
    // Group 1: SITE (https://doc.oplist.org/configuration/site)
    {
      key: "version",
      value: "alpha0.2.1",
      type: "string",
      help: "Application Version",
      group: 1,
      flag: 1,
    },
    {
      key: "site_title",
      value: "NextList",
      type: "string",
      help: "Site Title",
      group: 1,
      flag: 0,
    },
    {
      key: "plugin_market_api",
      value: "https://nextlist.eu.cc",
      type: "string",
      help: "Plugin Market API base URL (NextListWeb)",
      group: 4,
      flag: 1,
    },
    {
      key: "announcement",
      value: "",
      type: "text",
      help: "Site Announcement",
      group: 1,
      flag: 0,
    },
    {
      key: "pagination_type",
      value: "all",
      type: "select",
      options: "all,pagination,load_more",
      help: "Pagination Type",
      group: 1,
      flag: 0,
    },
    {
      key: "default_page_size",
      value: "30",
      type: "number",
      help: "Default Page Size",
      group: 1,
      flag: 0,
    },
    {
      key: "allow_indexed",
      value: "false",
      type: "bool",
      help: "Allow Search Engine Indexing",
      group: 1,
      flag: 0,
    },
    {
      key: "allow_mounted",
      value: "true",
      type: "bool",
      help: "Allow Mounted Storages",
      group: 1,
      flag: 0,
    },
    {
      key: "robots_txt",
      value: "User-agent: *\nDisallow: /",
      type: "text",
      help: "Robots Txt Content",
      group: 1,
      flag: 0,
    },

    // Group 2: STYLE (https://doc.oplist.org/configuration/style)
    {
      key: "logo",
      value: "/logo.png",
      type: "string",
      help: "Site Logo URL",
      group: 2,
      flag: 0,
    },
    {
      key: "favicon",
      value: "/favicon.png",
      type: "string",
      help: "Favicon URL",
      group: 2,
      flag: 0,
    },
    {
      key: "main_color",
      value: "#1890ff",
      type: "string",
      help: "Main Theme Color",
      group: 2,
      flag: 0,
    },
    {
      key: "home_icon",
      value: "nextlist",
      type: "string",
      help: "Home Icon Name",
      group: 2,
      flag: 0,
    },
    {
      key: "home_container",
      value: "hope_container",
      type: "select",
      options: "hope_container,max_980px",
      help: "Home Container Width",
      group: 2,
      flag: 0,
    },
    {
      key: "settings_layout",
      value: "responsive",
      type: "select",
      options: "list,responsive",
      help: "Settings Layout Mode",
      group: 2,
      flag: 0,
    },
    {
      key: "customize_head",
      value: "",
      type: "text",
      help: "Custom Head HTML/CSS",
      group: 2,
      flag: 0,
    },
    {
      key: "customize_body",
      value: "",
      type: "text",
      help: "Custom Body Script",
      group: 2,
      flag: 0,
    },

    // Group 3: PREVIEW (https://doc.oplist.org/configuration/preview)
    {
      key: "text_types",
      value:
        "txt,htm,html,xml,java,properties,sql,js,json,c,cpp,python,py,php,go,rst,css,typescript,ts,log,conf,yaml,yml,cmd,bash,sh,vue,ini",
      type: "text",
      help: "Text File Extensions",
      group: 3,
      flag: 0,
    },
    {
      key: "audio_types",
      value: "mp3,ogg,aac,wav,wma,flac,m4a,opus",
      type: "text",
      help: "Audio File Extensions",
      group: 3,
      flag: 0,
    },
    {
      key: "video_types",
      value: "mp4,mkv,webm,avi,mov,flv,m3u8,ts",
      type: "text",
      help: "Video File Extensions",
      group: 3,
      flag: 0,
    },
    {
      key: "image_types",
      value: "jpg,png,jpeg,gif,bmp,svg,ico,webp,avif,tiff",
      type: "text",
      help: "Image File Extensions",
      group: 3,
      flag: 0,
    },
    {
      key: "proxy_types",
      value: "",
      type: "text",
      help: "Proxy File Extensions",
      group: 3,
      flag: 0,
    },
    {
      key: "proxy_ignore_headers",
      value: "",
      type: "text",
      help: "Proxy Ignore Headers",
      group: 3,
      flag: 0,
    },
    {
      key: "external_previews",
      value: "{}",
      type: "text",
      help: "External Previews JSON Config",
      group: 3,
      flag: 0,
    },
    {
      key: "iframe_previews",
      value: "{}",
      type: "text",
      help: "Iframe Previews JSON Config",
      group: 3,
      flag: 0,
    },
    {
      key: "audio_cover",
      value: "https://file.nn.ci/alist/cover.png",
      type: "string",
      help: "Audio Default Cover Image URL",
      group: 3,
      flag: 0,
    },
    {
      key: "audio_autoplay",
      value: "false",
      type: "bool",
      help: "Autoplay Audio",
      group: 3,
      flag: 0,
    },
    {
      key: "video_autoplay",
      value: "false",
      type: "bool",
      help: "Autoplay Video",
      group: 3,
      flag: 0,
    },
    {
      key: "preview_archives_by_default",
      value: "false",
      type: "bool",
      help: "Preview Archives By Default",
      group: 3,
      flag: 0,
    },
    {
      key: "readme_autorender",
      value: "true",
      type: "bool",
      help: "Readme Autorender",
      group: 3,
      flag: 0,
    },
    {
      key: "filter_readme_scripts",
      value: "true",
      type: "bool",
      help: "Filter Readme Scripts",
      group: 3,
      flag: 0,
    },
    {
      key: "force_preview",
      value: "",
      type: "text",
      help: "Force Preview Config",
      group: 3,
      flag: 0,
    },
    {
      key: "specify_preview",
      value: "",
      type: "text",
      help: "Specify Preview Layout Config",
      group: 3,
      flag: 0,
    },
    {
      key: "markdown_autorender",
      value: "true",
      type: "bool",
      help: "Autorender Markdown",
      group: 3,
      flag: 0,
    },
    {
      key: "code_editor_theme",
      value: "vs-dark",
      type: "select",
      options: "vs,vs-dark,hc-black",
      help: "Monaco Theme",
      group: 3,
      flag: 0,
    },
    {
      key: "office_preview",
      value: "true",
      type: "bool",
      help: "Enable Office Document Preview",
      group: 3,
      flag: 0,
    },
    {
      key: "pdf_preview",
      value: "true",
      type: "bool",
      help: "Enable PDF Preview",
      group: 3,
      flag: 0,
    },

    // Group 4: GLOBAL (https://doc.oplist.org/configuration/global)
    {
      key: "hide_files",
      value: "",
      type: "text",
      help: "Files Regex to Hide",
      group: 4,
      flag: 0,
    },
    {
      key: "package_download",
      value: "true",
      type: "bool",
      help: "Package Download Enabled",
      group: 4,
      flag: 0,
    },
    {
      key: "link_expiration",
      value: "0",
      type: "number",
      help: "Link Expiration in Seconds",
      group: 4,
      flag: 0,
    },
    {
      key: "sign_all",
      value: "false",
      type: "bool",
      help: "Sign All Download Links",
      group: 4,
      flag: 0,
    },
    {
      key: "privacy_regs",
      value: "",
      type: "text",
      help: "Privacy Regex Rules",
      group: 4,
      flag: 0,
    },
    {
      key: "ocr_api",
      value: "",
      type: "string",
      help: "OCR API Endpoint",
      group: 4,
      flag: 0,
    },
    {
      key: "filename_char_mapping",
      value: "{}",
      type: "text",
      help: "Filename Char Mapping JSON",
      group: 4,
      flag: 0,
    },
    {
      key: "forward_direct_link_params",
      value: "",
      type: "string",
      help: "Forward Direct Link Params",
      group: 4,
      flag: 0,
    },
    {
      key: "ignore_direct_link_params",
      value: "",
      type: "string",
      help: "Ignore Direct Link Params",
      group: 4,
      flag: 0,
    },
    {
      key: "webauthn_login_enabled",
      value: "false",
      type: "bool",
      help: "Webauthn Login Enabled",
      group: 4,
      flag: 0,
    },
    {
      key: "allow_previewing_sharing_files",
      value: "true",
      type: "bool",
      help: "Allow Previewing Sharing Files",
      group: 4,
      flag: 0,
    },
    {
      key: "allow_previewing_sharing_archives",
      value: "true",
      type: "bool",
      help: "Allow Previewing Sharing Archives",
      group: 4,
      flag: 0,
    },
    {
      key: "force_proxy_sharing_files",
      value: "false",
      type: "bool",
      help: "Force Proxy Sharing Files",
      group: 4,
      flag: 0,
    },
    {
      key: "share_summary_content",
      value: "",
      type: "text",
      help: "Share Summary Content",
      group: 4,
      flag: 0,
    },
    {
      key: "handle_hook_after_writing",
      value: "",
      type: "string",
      help: "Handle Hook After Writing",
      group: 4,
      flag: 0,
    },
    {
      key: "handle_hook_rate_limit",
      value: "0",
      type: "number",
      help: "Handle Hook Rate Limit",
      group: 4,
      flag: 0,
    },
    {
      key: "ignore_system_files",
      value: "true",
      type: "bool",
      help: "Ignore System Files (.DS_Store, desktop.ini, etc.)",
      group: 4,
      flag: 0,
    },
    {
      key: "auto_update_index",
      value: "false",
      type: "bool",
      help: "Auto Update Search Index",
      group: 4,
      flag: 0,
    },

    // Group 7: SSO
    {
      key: "sso_client_id",
      value: "",
      type: "string",
      help: "SSO Client ID",
      group: 7,
      flag: 0,
    },
    {
      key: "sso_client_secret",
      value: "",
      type: "string",
      help: "SSO Client Secret",
      group: 7,
      flag: 0,
    },
    {
      key: "sso_login_url",
      value: "",
      type: "string",
      help: "SSO Authorization Endpoint",
      group: 7,
      flag: 0,
    },

    // Group 8: LDAP
    {
      key: "ldap_host",
      value: "",
      type: "string",
      help: "LDAP Server Host",
      group: 8,
      flag: 0,
    },
    {
      key: "ldap_port",
      value: "389",
      type: "number",
      help: "LDAP Server Port",
      group: 8,
      flag: 0,
    },

    // Group 10: TRAFFIC
    {
      key: "traffic_limit",
      value: "0",
      type: "number",
      help: "Traffic Limit in MB",
      group: 10,
      flag: 0,
    },
    {
      key: "ip_limit",
      value: "0",
      type: "number",
      help: "IP Rate Limit Per Minute",
      group: 10,
      flag: 0,
    },

    // Group 14: OTHER (https://doc.oplist.org/configuration/other)
    // Aria2
    {
      key: "aria2_uri",
      value: "http://localhost:6800/jsonrpc",
      type: "string",
      help: "Aria2 RPC Address",
      group: 14,
      flag: 0,
    },
    {
      key: "aria2_secret",
      value: "",
      type: "string",
      help: "Aria2 RPC Token / Secret",
      group: 14,
      flag: 0,
    },
    {
      key: "aria2_path",
      value: "",
      type: "string",
      help: "Aria2 Download Path",
      group: 14,
      flag: 0,
    },
    {
      key: "aria2_keep_files",
      value: "false",
      type: "bool",
      help: "Aria2 Keep Files After Download",
      group: 14,
      flag: 0,
    },

    // qBittorrent
    {
      key: "qbittorrent_url",
      value: "http://localhost:8080",
      type: "string",
      help: "qBittorrent Web UI URL",
      group: 14,
      flag: 0,
    },
    {
      key: "qbittorrent_seed_time",
      value: "0",
      type: "number",
      help: "qBittorrent Seed Time Limit (Minutes)",
      group: 14,
      flag: 0,
    },
    {
      key: "qbittorrent_path",
      value: "",
      type: "string",
      help: "qBittorrent Download Path",
      group: 14,
      flag: 0,
    },
    {
      key: "qbittorrent_username",
      value: "",
      type: "string",
      help: "qBittorrent Username",
      group: 14,
      flag: 0,
    },
    {
      key: "qbittorrent_password",
      value: "",
      type: "string",
      help: "qBittorrent Password",
      group: 14,
      flag: 0,
    },

    // 115 / PikPak / Thunder
    {
      key: "token",
      value: "",
      type: "string",
      help: "115 / PikPak / Thunder Token",
      // group 5 = Group.ARIA2（前端「其他设置」页按 ARIA2/SINGLE 分组查询该 key，
      // 见 src/types/setting.ts 与 pages/manage/settings/Other.tsx）
      group: 5,
      flag: 0,
    },

    // Miscellaneous
    {
      key: "package_download_disabled",
      value: "false",
      type: "bool",
      help: "Disable Package Download",
      group: 14,
      flag: 0,
    },
  ],
  storages: [],
  users: [
    {
      id: 1,
      username: "admin",
      password: "",
      role: 2,
      permission: 0,
      base_path: "/",
      disabled: false,
      sso_id: "",
      allow_ldap: false,
      pwd_update_at: new Date().toISOString(),
    },
    {
      id: 2,
      username: "guest",
      password: "",
      role: 1,
      permission: 0,
      base_path: "/",
      // Guest (anonymous browsing) is disabled by default: without login
      // the frontend redirects to the login page. Admins can re-enable it
      // in 用户管理 (User Management) by unticking "disabled".
      disabled: true,
      sso_id: "",
      allow_ldap: false,
      pwd_update_at: new Date().toISOString(),
    },
  ],
  metas: [],
  shares: [],
  plugins: [],
}

let memoryDb: any = null
let globalEnvCtx: any = null

// 持久化后端（D1 优先，回退 KV 行级键 / 内存）与请求级快照缓存。
// 缓存键是 revision：KV 模式一次廉价读、D1 模式一次 SELECT，命中则不重新装配。
let activeBackend: StoreBackend | null = null
let activeBackendKey: any = null
let activeBackendLayout: string | null = null
let cachedRev: string | null = null
let cachedSnapshot: DbSnapshot | null = null
let lastSave: { ok: boolean; error?: string; at: string } | null = null
// 最近一次读库失败原因：读失败时绝不能把内存默认值当成真实数据回写，
// 否则一次网络抖动就会用出厂默认覆盖线上配置。
let lastReadError: string | null = null

// settings 内存索引：只在装配 / 落盘时重建。HTML 注入等只读场景直接用它，
// 不必为了几个 key 再走一次 getDb 装配。
let cachedSettings: Record<string, any> = {}

const rebuildSettingsIndex = () => {
  const map: Record<string, any> = {}
  const list = Array.isArray(memoryDb?.settings) ? memoryDb.settings : []
  for (const s of list) {
    if (s && s.key !== undefined) map[String(s.key)] = s.value
  }
  cachedSettings = map
}

// ---- 请求级 revision 记忆 ---------------------------------------------------
// 同一请求内多次 getDb 只探测一次 revision（KV 一次廉价读 / D1 一次 SELECT）。
// 作用域用 AsyncLocalStorage 绑到请求的异步上下文，模块级跨请求缓存
// （memoryDb / cachedRev）保持不变；无作用域的调用点（后台脚本、定时任务）
// 自动退化为「每次 getDb 探测一次」，与优化前一致。
type DbRequestScope = {
  backend: StoreBackend | null
  revision: Promise<string | null> | null
}

let asyncLocalStorage: any = null
let asyncLocalStorageLoading: Promise<any> | null = null

function loadAsyncLocalStorage(): Promise<any> {
  if (asyncLocalStorageLoading) return asyncLocalStorageLoading
  asyncLocalStorageLoading = import("node:async_hooks")
    .then((mod: any) => {
      if (typeof mod?.AsyncLocalStorage === "function") {
        asyncLocalStorage = new mod.AsyncLocalStorage()
      }
      return asyncLocalStorage
    })
    .catch(() => null)
  return asyncLocalStorageLoading
}

/** 在请求作用域内执行 fn：同一请求内的 getDb 只探测一次 revision。 */
export async function runInDbRequestScope<T>(fn: () => Promise<T>): Promise<T> {
  const als = await loadAsyncLocalStorage()
  if (!als) return fn()
  const scope: DbRequestScope = { backend: null, revision: null }
  return als.run(scope, fn)
}

function readRevisionOnce(backend: StoreBackend): Promise<string | null> {
  const als = asyncLocalStorage
  const scope: DbRequestScope | null = als ? (als.getStore() ?? null) : null
  if (!scope) return backend.readRevision()
  if (scope.backend !== backend) {
    scope.backend = backend
    scope.revision = null
  }
  if (!scope.revision) {
    const pending = backend.readRevision()
    scope.revision = pending
    // 探测失败不缓存，允许同一请求里的后续调用重试
    pending.catch(() => {
      if (scope.revision === pending) scope.revision = null
    })
  }
  return scope.revision
}

/**
 * 补默认项 / 迁移旧默认值。补齐后的内容必须落盘后才能把快照当作最新状态使用，
 * 因此这里等待 saveDb 完成（Workers 在响应返回后会丢弃未完成的 Promise，
 * fire-and-forget 的落盘等于没落盘）。返回值表示是否已成功写回后端。
 */
const normalizeDb = async (
  db: any,
): Promise<{ db: any; persisted: boolean }> => {
  const persisted = await ensureDefaultSettings(db)
  ensureDefaultStorages(db)
  ensureDefaultShares(db)
  ensureDefaultPlugins(db)
  return { db, persisted }
}

const adoptDb = async (db: DbSnapshot, rev: string) => {
  const normalized = await normalizeDb(db)
  memoryDb = normalized.db
  if (normalized.persisted) {
    // 补齐项已写回后端：saveDb 同步了新的 cachedSnapshot / cachedRev，
    // 不能再拿本次读到的旧 rev 覆盖，否则下一次 getDb 会用旧 rev 命中
    // 缺少补齐项的快照。
    rebuildSettingsIndex()
    return memoryDb
  }
  cachedSnapshot = cloneDb(memoryDb)
  cachedRev = rev
  rebuildSettingsIndex()
  return memoryDb
}

async function resolveBackend(envCtx?: any): Promise<StoreBackend | null> {
  const env =
    envCtx ||
    globalEnvCtx ||
    (typeof process !== "undefined" ? process.env : {})
  const forced = String((env && env.DB_BACKEND) || "").toLowerCase()
  // 默认低模式：KV 单键整对象 + 进程内缓存，只为省配额；
  // DB_LAYOUT=row 才用行级键（单实体写，但读写次数高一个量级）。
  const layout = String((env && env.DB_LAYOUT) || "").toLowerCase() || "blob"

  const d1 = forced === "kv" ? null : detectD1Binding(env)
  if (d1) {
    if (activeBackendKey !== d1 || activeBackendLayout !== "d1") {
      activeBackend = createD1Backend(d1)
      activeBackendKey = d1
      activeBackendLayout = "d1"
      cachedRev = null
      cachedSnapshot = null
    }
    return activeBackend
  }

  const kvInfo = await getKvBinding(envCtx)
  if (kvInfo.mode !== "none" && kvInfo.binding) {
    const key = keyOf(kvInfo) || kvInfo.binding
    const wantRow = layout === "row"
    if (activeBackendKey !== key || activeBackendLayout !== layout) {
      const ttlMs = Number((env && env.DB_CACHE_TTL_MS) || 0) || undefined
      activeBackend = wantRow
        ? createKvBackend(kvInfo as any)
        : createBlobBackend(kvInfo as any, ttlMs)
      activeBackendKey = key
      activeBackendLayout = layout
      cachedRev = null
      cachedSnapshot = null
    }
    return activeBackend
  }

  activeBackend = null
  activeBackendKey = null
  activeBackendLayout = null
  return null
}

/** 仅用于测试/切换绑定后重置进程内缓存 */
export function resetDbState() {
  activeBackend = null
  activeBackendKey = null
  activeBackendLayout = null
  cachedRev = null
  cachedSnapshot = null
  memoryDb = null
  cachedSettings = {}
}

export function getLastSaveResult() {
  return lastSave
}

export function getStorageDiagnostics() {
  return {
    backend: activeBackend?.kind || "memory",
    platform: activeBackend?.platform || "Memory",
    layout: activeBackendLayout,
    revision: cachedRev,
    last_read_error: lastReadError,
    last_save: lastSave,
  }
}

// ---- EdgeOne Blob SDK (HTTP API, avoids Redis RESP protocol crashes) ----
let _blobStore: any = null
let _blobChecked = false

async function getBlobStore(): Promise<any | null> {
  if (_blobChecked) return _blobStore
  _blobChecked = true
  try {
    // @ts-ignore
    const { getStore } = await import("@edgeone/pages-blob")
    // In Makers Functions, projectId/token are auto-injected by the runtime.
    // TypeScript types require them, but the SDK works without them inside Functions.
    _blobStore = getStore({
      name: "nextlist_db",
      consistency: "strong",
    } as any)
  } catch {
    _blobStore = null
  }
  return _blobStore
}

// ---- Safety net: catch uncaught exceptions from KV binding RESP parser ----
// Only registered in EdgeOne environments (invoked by getKvBinding detection),
// so Cloudflare Workers / local Node.js keep their default global error behavior.
// EdgeOne 的 KV binding 走 Redis RESP 协议，其解析器抛出的未捕获异常会击穿
// process 级错误边界直接杀死函数实例，这里选择吞掉并让后续请求降级到内存模式。
let _respSafetyNetInstalled = false
function installRespSafetyNet() {
  if (_respSafetyNetInstalled) return
  _respSafetyNetInstalled = true
  if (typeof process === "undefined" || typeof process.on !== "function") return
  process.on("uncaughtException", (err: any) => {
    if (
      err?.message?.includes("RESP") ||
      err?.message?.includes("Unknown type") ||
      err?.stack?.includes("processResponses")
    ) {
      console.error(
        "[KV/RESP] Caught uncaught exception from storage binding, continuing:",
        err.message,
      )
      // Do NOT re-throw — let the function instance survive.
      // Subsequent requests will fall back to memoryDb.
    }
    // All other errors: let Node.js default handler process them.
  })
}

/**
 * 在请求处理开始时注入当前环境的 KV binding 上下文。
 * CF Workers 每个实例的模块级 globalEnvCtx 初始为 null，且请求会被负载均衡到
 * 不同实例——若不设置，getDb()/saveDb() 会退回内存模式，导致 KV 中的配置
 * （含网盘账号密码、access_token）读取/持久化失败。
 */
export function setEnvCtx(env: any) {
  if (env) globalEnvCtx = env
}

/** 当前请求注入的绑定上下文（供未显式传 env 的模块使用）。 */
export function getEnvCtx(): any {
  return globalEnvCtx
}

/**
 * Universal KV / Blob Storage Adapter for EdgeOne Makers & Cloudflare Workers
 *
 * Detection order:
 *   1. @edgeone/pages-blob SDK (EdgeOne — HTTP API, no RESP crashes)
 *   2. KV namespace binding (Cloudflare Workers native / EdgeOne KV)
 *   3. CF REST API (env vars)
 *   4. None (memory fallback)
 */
export async function getKvBinding(envCtx?: any): Promise<{
  binding: any
  platform: string
  mode: "binding" | "blob" | "api" | "none"
}> {
  if (envCtx) {
    globalEnvCtx = envCtx
  }
  const env =
    envCtx ||
    globalEnvCtx ||
    (typeof process !== "undefined" ? process.env : {})
  const g = typeof globalThis !== "undefined" ? (globalThis as any) : {}

  // 1. EdgeOne Blob SDK (HTTP API — avoids RESP protocol crashes)
  try {
    const blobStore = await getBlobStore()
    if (blobStore) {
      // Blob SDK only initializes inside the EdgeOne Makers runtime
      installRespSafetyNet()
      return {
        binding: blobStore,
        platform: "EdgeOne Blob (@edgeone/pages-blob, strong consistency)",
        mode: "blob",
      }
    }
  } catch {}

  // 2. KV namespace binding (Cloudflare Workers native — no RESP issues)
  const customKvName =
    (env && (env.EDGEONE_KV_NAME || env.KV_NAMESPACE || env.KV_NAME)) ||
    g.EDGEONE_KV_NAME ||
    g.KV_NAMESPACE

  const candidates = [
    ...(customKvName ? [{ key: customKvName, name: customKvName }] : []),
    { key: "NEXTLIST_KV", name: "NEXTLIST_KV" },
    { key: "NEXTLIST_KV_ID", name: "NEXTLIST_KV_ID" },
    { key: "EDGEONE_KV", name: "EDGEONE_KV" },
    { key: "EO_KV", name: "EO_KV" },
    { key: "KV", name: "KV" },
    { key: "CF_KV", name: "CF_KV" },
    { key: "DATABASE_KV", name: "DATABASE_KV" },
  ]

  for (const c of candidates) {
    const b = (env && env[c.key]) || g[c.key]
    if (
      b &&
      typeof b.get === "function" &&
      (typeof b.put === "function" || typeof b.set === "function")
    ) {
      const isEdgeOne =
        c.key.startsWith("EDGEONE") ||
        c.key.startsWith("EO") ||
        Boolean(env && (env.EDGEONE || env.EO_REGION || env.EDGEONE_KV_NAME)) ||
        Boolean(g.EDGEONE_KV || g.EO_KV)
      if (isEdgeOne) installRespSafetyNet()
      const platformName = isEdgeOne
        ? `EdgeOne KV (${c.name})`
        : `Cloudflare / EdgeOne KV (${c.name})`

      return {
        binding: b,
        platform: platformName,
        mode: "binding",
      }
    }
  }

  // 3. Cloudflare REST API mode
  const cfAccountId =
    env.CF_ACCOUNT_ID ||
    (typeof process !== "undefined" ? process.env.CF_ACCOUNT_ID : "")
  const cfNamespaceId =
    env.CF_KV_NAMESPACE_ID ||
    (typeof process !== "undefined" ? process.env.CF_KV_NAMESPACE_ID : "")
  const cfApiToken =
    env.CF_API_TOKEN ||
    (typeof process !== "undefined" ? process.env.CF_API_TOKEN : "")

  if (cfAccountId && cfNamespaceId && cfApiToken) {
    return {
      binding: {
        type: "cf_rest",
        accountId: cfAccountId,
        namespaceId: cfNamespaceId,
        token: cfApiToken,
      },
      platform: "Cloudflare KV (REST API)",
      mode: "api",
    }
  }

  return { binding: null, platform: "Memory", mode: "none" }
}

// 已知的旧默认值 → 当前默认值迁移表。
// 修复「开发环境(无 KV，用新默认值)与生产环境(KV 里保存了旧默认值)不一致」：
// 早期默认 logo/favicon 为空或 res.oplist.org 旧地址、site_title=OpenList、
// home_icon=openlist，品牌统一后默认值已更新，但已写入 KV 的旧值不会被
// ensureDefaultSettings 的「仅补缺失 key」逻辑覆盖，导致 prod 显示旧图标/标题。
const LEGACY_SETTING_MIGRATIONS: Record<string, { from: any[]; to: string }> = {
  logo: {
    from: ["", "https://res.oplist.org/logo/logo.png"],
    to: "/logo.png",
  },
  favicon: {
    from: ["", "https://res.oplist.org/logo/logo.svg"],
    to: "/favicon.png",
  },
  site_title: {
    from: ["OpenList"],
    to: "NextList",
  },
  home_icon: {
    from: ["openlist", "oplist"],
    to: "nextlist",
  },
}

const ensureDefaultSettings = async (db: any): Promise<boolean> => {
  if (!db) return false
  if (!Array.isArray(db.settings)) {
    db.settings = []
  }
  // 一次 Map 索引（O(n)）替代每条默认项都 find 一遍（O(n·m)）
  const byKey = new Map<any, any>()
  for (const s of db.settings) {
    if (!s || s.key === undefined) continue
    // 与 find 语义一致：重复 key 保留第一条
    if (!byKey.has(s.key)) byKey.set(s.key, s)
  }
  let modified = false
  for (const defSetting of defaultDb.settings) {
    const existing = byKey.get(defSetting.key)
    if (!existing) {
      const added = JSON.parse(JSON.stringify(defSetting))
      db.settings.push(added)
      byKey.set(defSetting.key, added)
      modified = true
      continue
    }
    // 旧默认值迁移：KV 中保存的值若等于已知旧默认值，更新为当前默认
    const migration = LEGACY_SETTING_MIGRATIONS[defSetting.key]
    if (migration && migration.from.includes(existing.value)) {
      existing.value = migration.to
      modified = true
    }
  }
  if (!modified) return false
  // 补齐 / 迁移必须落盘后才算生效；saveDb 内部记录失败原因，这里只回报结果。
  const saved = await saveDb(db)
  return saved.ok
}

const ensureDefaultStorages = (db: any) => {
  if (!db) return
  if (!db.storages) {
    db.storages = []
  }
}

const ensureDefaultShares = (db: any) => {
  if (!db) return
  if (!db.shares) {
    db.shares = []
  }
}

const ensureDefaultPlugins = (db: any) => {
  if (!db) return
  if (!db.plugins) {
    db.plugins = []
  }
}

export const getDb = async (envCtx?: any) => {
  if (envCtx) {
    globalEnvCtx = envCtx
  }

  const backend = await resolveBackend(envCtx)
  if (backend) {
    try {
      const rev = await readRevisionOnce(backend)
      if (memoryDb && rev !== null && rev === cachedRev) {
        lastReadError = null
        // 命中快照：默认项补齐（normalizeDb）只在首次装配 / rev 变化时跑
        return memoryDb
      }
      const snapshot = await backend.read()
      if (snapshot) {
        if (snapshot.rev === KV_LEGACY_REV) {
          // 旧布局是单键整对象：读一次即转换为行级键，避免继续整库覆盖写
          const newRev = await backend.write(null, snapshot.db)
          return await adoptDb(snapshot.db, newRev)
        }
        lastReadError = null
        return await adoptDb(snapshot.db, snapshot.rev)
      }
      // 低模式空库：记住 rev，避免每次 getDb 都走一次 read()。
      // 行级/表级布局不能这样做：内存里的默认值还没有落盘。
      if (rev && (backend as any).layoutTag === "blob" && memoryDb) {
        cachedRev = rev
      }
      if (backend.kind === "d1") {
        const imported = await importFromKv(backend, envCtx)
        if (imported) return imported
      }
    } catch (err: any) {
      lastReadError = err?.message || String(err)
      console.error("[DB] store read failed:", lastReadError)
    }
  }

  if (memoryDb) {
    return memoryDb
  }

  // Priority 2: Environment Variable
  if (
    typeof process !== "undefined" &&
    process.env &&
    process.env.DATABASE_JSON
  ) {
    try {
      memoryDb = (await normalizeDb(JSON.parse(process.env.DATABASE_JSON))).db
      rebuildSettingsIndex()
      return memoryDb
    } catch (err) {
      console.error("Failed to parse DATABASE_JSON env variable:", err)
    }
  }

  // Priority 3: In-Memory DB
  memoryDb = (await normalizeDb(JSON.parse(JSON.stringify(defaultDb)))).db
  rebuildSettingsIndex()
  return memoryDb
}

/**
 * settings 只读视图（revision + 进程内索引），供 HTML 注入等场景使用：
 * rev 未变时直接命中内存索引，不触发 getDb 装配；rev 变化才同步一次。
 */
export async function getSettingsView(
  envCtx?: any,
): Promise<{ rev: string | null; settings: Record<string, any> }> {
  if (envCtx) {
    globalEnvCtx = envCtx
  }
  const backend = await resolveBackend(envCtx)
  if (backend) {
    try {
      const rev = await readRevisionOnce(backend)
      if (memoryDb && rev !== null && rev === cachedRev) {
        return { rev, settings: cachedSettings }
      }
    } catch (err: any) {
      lastReadError = err?.message || String(err)
      console.error("[DB] settings view revision probe failed:", lastReadError)
      if (memoryDb) return { rev: cachedRev, settings: cachedSettings }
    }
  }
  // 首次装配或 rev 变化：走一次完整同步（同一请求内 rev 已记住，不会重复探测）
  await getDb(envCtx)
  return { rev: cachedRev, settings: cachedSettings }
}

/** D1 空库时从 KV（新行级布局或旧整对象）一次性导入 */
async function importFromKv(backend: StoreBackend, envCtx?: any) {
  try {
    const kvInfo = await getKvBinding(envCtx)
    if (kvInfo.mode === "none" || !kvInfo.binding) return null
    const snapshot = await createKvBackend(kvInfo as any).read()
    if (!snapshot) return null
    const rev = await backend.write(null, snapshot.db)
    console.log(
      `[DB] Imported existing KV data into D1 (${snapshot.db.storages?.length || 0} storages)`,
    )
    return await adoptDb(snapshot.db, rev)
  } catch (err) {
    console.error("[DB] KV → D1 import failed:", err)
    return null
  }
}

export type SaveResult = { ok: boolean; rev?: string; error?: string }

export const saveDb = async (data: any, envCtx?: any): Promise<SaveResult> => {
  if (envCtx) {
    globalEnvCtx = envCtx
  }
  memoryDb = data

  const backend = await resolveBackend(envCtx)
  if (!backend) {
    lastSave = {
      ok: false,
      error: "no-storage-binding",
      at: new Date().toISOString(),
    }
    console.warn(
      "[DB] WARNING: No storage binding found! Configuration changes exist only in memory!",
    )
    return { ok: false, error: "no-storage-binding" }
  }

  if (lastReadError && cachedSnapshot === null) {
    const error = `storage read failed: ${lastReadError}`
    lastSave = { ok: false, error, at: new Date().toISOString() }
    console.error(`[DB] refuse to persist with unknown state (${error})`)
    return { ok: false, error }
  }

  try {
    const rev = await backend.write(cachedSnapshot, data)
    cachedSnapshot = cloneDb(data)
    cachedRev = rev
    rebuildSettingsIndex()
    lastSave = { ok: true, at: new Date().toISOString() }
    return { ok: true, rev }
  } catch (err: any) {
    const error = err?.message || String(err)
    lastSave = { ok: false, error, at: new Date().toISOString() }
    console.error(`[DB] Failed to persist (${backend.platform}):`, error)
    return { ok: false, error }
  }
}

export async function getKvStatus(envCtx?: any) {
  const backend = await resolveBackend(envCtx)
  if (!backend) {
    return {
      configured: false,
      connected: false,
      platform: "Memory",
      mode: "none",
      backend: "memory",
      layout: "memory",
      hasData: false,
      counts: {},
      lastSave,
      error: null,
    }
  }

  try {
    const info = await backend.status()
    return {
      configured: true,
      connected: info.connected !== false,
      platform: backend.platform,
      mode: "binding",
      backend: backend.kind,
      layout: info.layout,
      hasData: Boolean(info.hasData),
      counts: info.counts || {},
      ops: info.ops || null,
      lastSave,
      error: null,
    }
  } catch (err: any) {
    return {
      configured: true,
      connected: false,
      platform: backend.platform,
      mode: "binding",
      backend: backend.kind,
      layout: null,
      hasData: false,
      counts: {},
      lastSave,
      error: err?.message || String(err),
    }
  }
}

export async function resolvePath(virtualPath: string) {
  const db = await getDb()

  let cleanPath = "/" + virtualPath.split("/").filter(Boolean).join("/")
  if (cleanPath === "") {
    cleanPath = "/"
  }

  const activeStorages = (db.storages || []).filter((s: any) => !s.disabled)

  if (activeStorages.length === 0) {
    throw new Error(
      "failed get storage: storage not found; please add a storage first",
    )
  }

  const sortedStorages = [...activeStorages].sort((a: any, b: any) => {
    const aMount =
      "/" + (a.mount_path || "").split("/").filter(Boolean).join("/")
    const bMount =
      "/" + (b.mount_path || "").split("/").filter(Boolean).join("/")
    return bMount.length - aMount.length
  })

  for (const storage of sortedStorages) {
    const mount =
      "/" + (storage.mount_path || "").split("/").filter(Boolean).join("/")
    const isRootMount = mount === "/"
    const isMatch =
      isRootMount || cleanPath === mount || cleanPath.startsWith(mount + "/")

    if (isMatch) {
      let relPath = cleanPath
      if (!isRootMount) {
        relPath = cleanPath.slice(mount.length)
      }
      if (!relPath.startsWith("/")) {
        relPath = "/" + relPath
      }

      const addition = JSON.parse(storage.addition || "{}")
      const defaultRoot = "/"
      let rootFolder =
        addition.root_folder_path !== undefined
          ? addition.root_folder_path
          : defaultRoot

      const parts = [rootFolder, relPath]
        .map((p) => p.replace(/\\/g, "/"))
        .filter((p) => Boolean(p) && p !== "/")
      // Keep root_folder_path intact (e.g. Windows "C:/data" must not be
      // split into segments) while normalizing separators and slashes.
      const physicalPath = (parts.join("/") || "/").replace(/\/{2,}/g, "/")

      return {
        storage,
        relative: relPath,
        physical: physicalPath,
        rootFolder,
        cleanPath,
        isVirtual: false,
      }
    }
  }

  let isVirtual = false
  for (const storage of activeStorages) {
    const mount =
      "/" + (storage.mount_path || "").split("/").filter(Boolean).join("/")
    if (
      mount !== "/" &&
      mount.startsWith(cleanPath === "/" ? "/" : cleanPath + "/")
    ) {
      isVirtual = true
      break
    }
  }

  if (isVirtual) {
    return {
      storage: null,
      relative: cleanPath,
      physical: null,
      rootFolder: null,
      cleanPath,
      isVirtual: true,
    }
  }

  throw new Error("failed get storage: storage not found")
}

export async function getSettings() {
  const db = await getDb()
  const settingsObj: Record<string, any> = {}
  if (db.settings) {
    db.settings.forEach((s: any) => {
      settingsObj[s.key] = s.value
    })
  }
  return settingsObj
}
