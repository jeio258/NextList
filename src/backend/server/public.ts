import { Hono } from "hono"
import type { Context } from "hono"
import { getDb } from "../internal/model/db"
import { isInstallRequired } from "./install"

// ============================================================================
// 统一缓存策略（全站唯一来源）
// ============================================================================
// 本文件的 Cache-Control 常量是**唯一**来源：fs.ts / raw.ts 只引用 cacheHeaders()
// 与 setCacheHeaders()，handler 内不得再散写缓存字符串；未分类的路由由
// router.ts 挂载的 cachePolicyGuard 兜底为 no-store。
//
// 为什么放在 public.ts：它是三个可改文件里唯一「语义上就是公共读」的模块，
// 且 fs.ts / raw.ts 都能单向 import 它而不产生循环（router.ts 若作为宿主机
// 就会被 fs.ts/raw.ts 反向引用，形成环）。
//
// 分类铁律：
// - 共享缓存（CDN / 反向代理 / 边缘节点）会把缓存下来的响应原样发给**下一位**
//   访问者。因此只有「响应体与请求者身份、密码校验结果、会话状态完全无关」的
//   读接口才允许 public；其余一切（鉴权读、个人数据、按请求密码判权的读、
//   内容会被覆盖的字节流、签名直链跳转、写操作）必须 no-store。
// - Vary：CORS 中间件（router.ts 的 cors({ origin })）已对所有 /api 响应追加
//   `Vary: Origin`，因此公共缓存天然按 Origin 分键，本层无需重复声明；
//   而 Vary 到 Cookie/Authorization 会让每个会话独立成一条缓存条目，既拿不到
//   命中率、又不提供额外安全（本层 public 分类的响应体本身不随凭证变化）。

export type CacheKind =
  /** 公共读：与登录态无关，边缘可复用 + 后台重验证 */
  | "public"
  /** 公共读（进程内常量/几乎不变的清单）：可长期缓存 */
  | "public-immutable"
  /** 鉴权读 / 个人数据 / 非幂等读 / 写操作 / 文件字节流：绝不缓存 */
  | "no-store"

const CACHE_CONTROL_VALUES: Record<CacheKind, string> = {
  // 浏览器每次重验证（max-age=0），边缘 60s 内直接命中，之后 stale 期间后台刷新。
  public:
    "public, max-age=0, s-maxage=60, stale-while-revalidate=600, stale-if-error=86400",
  "public-immutable":
    "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800, stale-if-error=604800",
  "no-store": "no-store",
}

/** 策略对应的 Cache-Control 值（唯一源头）。 */
export function cacheControlValue(kind: CacheKind): string {
  return CACHE_CONTROL_VALUES[kind]
}

/** 可直接交给 c.json(obj, status, cacheHeaders(kind)) / c.text(...) / c.body(...)。 */
export function cacheHeaders(kind: CacheKind): Record<string, string> {
  return { "Cache-Control": cacheControlValue(kind) }
}

/** 流式响应 / 重定向等无法传 headers 参数的返回路径：把策略写到上下文。 */
export function setCacheHeaders(c: Context, kind: CacheKind): void {
  c.header("Cache-Control", cacheControlValue(kind))
}

/**
 * 给第三方（驱动 / 上游 fetch）返回的 Response 套策略。
 * keepExisting 为 true 时尊重对方已声明的 Cache-Control（上游对象存储的授权），
 * 仅在对方未声明时回退到 kind。
 */
export function withCacheHeaders(
  res: Response,
  kind: CacheKind,
  keepExisting = false,
): Response {
  if (keepExisting && res.headers.has("Cache-Control")) return res
  const headers = new Headers(res.headers)
  headers.set("Cache-Control", cacheControlValue(kind))
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  })
}

/** 响应是否声明了「可进入共享缓存」。用于兜底中间件的污染判定。 */
export function isSharedCacheable(cacheControl: string | null): boolean {
  return !!cacheControl && /\bpublic\b|s-maxage/i.test(cacheControl)
}

/**
 * 兜底中间件（由 router.ts 在所有 API 路由之前挂载）：
 * 1. 写操作（非 GET/HEAD）一律 no-store；
 * 2. 未声明 Cache-Control 的响应一律 no-store（新增路由忘记归类时默认不缓存）；
 * 3. 声明为共享可缓存、却携带 Set-Cookie（会话凭证）的响应降级为 no-store，
 *    避免凭证随缓存响应发给下一位访问者。
 */
export async function cachePolicyGuard(
  c: Context,
  next: () => Promise<void>,
): Promise<void> {
  await next()
  const res = c.res
  const isRead = c.req.method === "GET" || c.req.method === "HEAD"
  const cacheControl = res.headers.get("Cache-Control")
  const mustNotCache =
    !isRead ||
    !cacheControl ||
    (isSharedCacheable(cacheControl) && res.headers.has("Set-Cookie"))
  if (!mustNotCache) return
  if (cacheControl === CACHE_CONTROL_VALUES["no-store"]) return
  // 注意：不能用 `c.res = new Response(...)` —— Hono 的 res setter 会用旧响应的
  // headers 覆盖新响应（想覆盖 Cache-Control 反而会被恢复）。c.header() 在响应已
  // 定型后会先复制一份可写 headers，能真正覆盖，且流式 body 不会被消费。
  c.header("Cache-Control", cacheControlValue("no-store"))
}

export const publicRouter = new Hono()

// Default settings aligned with Go backend InitialSettings()
// Source: internal/bootstrap/data/setting.go + internal/conf/const.go
// 仅 SETTINGS_WHITELIST 内的键会被下发，此处保留全量默认值供参考与未来放开。
const SETTINGS_DEFAULTS: Record<string, string> = {
    // --- Site ---
    title: "NextList Serverless",
    site_title: "NextList Serverless",
    version: "alpha0.1.2",
    announcement: "",
    pagination_type: "all",
    default_page_size: "30",
    allow_indexed: "false",
    allow_mounted: "true",
    robots_txt: "User-agent: *\nAllow: /",

    // --- Appearance ---
    logo: "/logo.png",
    favicon: "/favicon.png",
    main_color: "#1890ff",
    hide_storage_details: "false",
    hide_storage_details_in_manage_page: "false",
    customize_head: "",
    customize_body: "",

    // --- Preview types (must match Go defaults exactly) ---
    // text_types: file extensions that should open in text/code editor
    text_types:
      "txt,htm,html,xml,java,properties,sql,js,md,json,conf,ini,vue,php,py,bat,gitignore,yml,yaml,toml,Makefile,mk,dockerfile,sh,pub,lock,gradle,ts,tsx,jsx,go,rs,c,cpp,h,cs,rb,swift,kt,dart,r,m,pl,pm,lua,ex,exs",
    // audio_types: file extensions treated as audio
    audio_types: "mp3,flac,ogg,m4a,wav,opus,wma,aac,aiff,ape",
    // video_types: file extensions treated as video
    video_types: "mp4,mkv,avi,mov,rmvb,webm,flv,m3u8,ts,wmv,m2ts,mpg,mpeg,3gp",
    // image_types: file extensions treated as image
    image_types:
      "jpg,tiff,jpeg,png,gif,bmp,svg,ico,webp,avif,heic,heif,raw,cr2,nef,arw,dng",
    // proxy_types: file types that should be proxied through server (blank = none forced)
    proxy_types: "",
    // proxy_ignore_headers: headers to strip when proxying
    proxy_ignore_headers: "",

    // --- Preview behavior ---
    audio_autoplay: "false",
    video_autoplay: "false",
    readme_autorender: "true",
    filter_readme_scripts: "true",
    preview_download_by_default: "false",
    preview_archives_by_default: "false",
    share_preview_download_by_default: "false",
    share_preview_archives_by_default: "false",

    // --- Sharing ---
    // IMPORTANT: share_preview must be "true" — frontend blocks ALL previews when false
    share_preview: "true",
    share_archive_preview: "true",

    // --- Global ---
    hide_files: "/\\.DS_Store/i",
    link_expiration: "0",
    sign_all: "false",
    filename_char_mapping: "{}",
    forward_direct_link_params: "false",
    ignore_direct_link_params: "",
    package_download: "true",
    offline_download: "true",
    ocr_api: "",
    privacy_regs: "",

    // --- External / iframe previews (JSON map, default empty) ---
    // Format: {"ext1,ext2": {"preview_name": "https://example.com/?url=$url"}}
    iframe_previews: "{}",
    external_previews: "{}",

    // --- Security ---
    check_down_link: "false",
    check_update: "false",

    // --- Auth ---
    webauthn_login_enabled: "false",
    sso_login_enabled: "false",
    sso_compatibility_mode: "false",
    ldap_login_enabled: "false",

    // --- Display ---
    show_disk_usage_in_plain_text: "false",
    non_efs_zip_encoding: "UTF-8",
  }

/**
 * /public/settings 与 /public/bootstrap 下发的键白名单。
 *
 * 来源：静态扫描 src/ 内 getSetting / getSettingBool / getSettingNumber 的
 * 字面量参数；仅 src/store/settings.ts 的 getPreviews() 按类型动态取键，
 * 其取值域是 external_previews / iframe_previews，故一并列入。
 * 白名单外的新键不会下发（前端 getSetting 会退化到
 * src/store/settings.ts 的 DEFAULT_SETTINGS 兜底），新增取键点时须同步此数组。
 *
 * 核对命令（输出应与本数组逐项一致）：
 *   grep -rhoE "getSetting(Bool|Number)?\\(['\"][^'\"]+" src --include=*.ts --include=*.tsx \
 *     | sed -E "s/.*\\(['\"]//" | sort -u
 */
const SETTINGS_WHITELIST: readonly string[] = [
  "announcement",
  "audio_autoplay",
  "audio_cover",
  "default_page_size",
  "external_previews",
  "filter_readme_scripts",
  "hide_files",
  "home_container",
  "home_icon",
  "iframe_previews",
  "ldap_login_enabled",
  "ldap_login_tips",
  "logo",
  "main_color",
  "package_download",
  "pagination_type",
  "preview_download_by_default",
  "readme_autorender",
  "search_index",
  "settings_layout",
  "share_icon",
  "share_preview",
  "share_preview_download_by_default",
  "share_summary_content",
  "show_disk_usage_in_plain_text",
  "site_title",
  "sso_compatibility_mode",
  "sso_login_enabled",
  "sso_login_platform",
  "version",
  "video_autoplay",
]

const WHITELIST = new Set(SETTINGS_WHITELIST)

/** 白名单内的默认值 + 数据库覆盖值 */
const buildSettings = (db: any): Record<string, string> => {
  const settingsObj: Record<string, string> = {}
  SETTINGS_WHITELIST.forEach((key) => {
    settingsObj[key] = SETTINGS_DEFAULTS[key] ?? ""
  })
  ;(db.settings || []).forEach((s: any) => {
    if (!s || s.value === undefined || !WHITELIST.has(s.key)) return
    settingsObj[s.key] = s.value
  })
  return settingsObj
}

/** 访客账号是否存在且未被禁用 */
const isGuestEnabled = (db: any): boolean => {
  const guest = (db.users || []).find((u: any) => u.username === "guest")
  return !!guest && !guest.disabled
}

// 公共读：站点设置（白名单键），与请求者身份无关 → 边缘可缓存。
publicRouter.get("/settings", async (c) => {
  const db = await getDb(c.env)
  return c.json(
    {
      code: 200,
      message: "success",
      data: buildSettings(db),
    },
    200,
    cacheHeaders("public"),
  )
})

// GET /api/public/bootstrap — 首屏聚合：{ settings, guest, install_required }。
// 前端启动只打这一次，替代原来的 /public/settings + /public/guest + /install/status。
// 公共读：content 只由「站点级配置」组成（设置白名单 / guest 开关 / 安装态），
// 不随 Cookie、Authorization、会话变化 → 可公共缓存 60s。
publicRouter.get("/bootstrap", async (c) => {
  const db = await getDb(c.env)
  return c.json(
    {
      code: 200,
      message: "success",
      data: {
        settings: buildSettings(db),
        guest: isGuestEnabled(db),
        install_required: await isInstallRequired(c.env),
      },
    },
    200,
    cacheHeaders("public"),
  )
})

// GET /api/public/guest — whether anonymous (guest) browsing is currently
// allowed. The frontend uses this to decide between rendering the home page
// as a guest and redirecting unauthenticated visitors to the login page.
// 公共读：访客开关（站点级配置）→ 可公共缓存。
publicRouter.get("/guest", async (c) => {
  const db = await getDb(c.env)
  return c.json(
    {
      code: 200,
      message: "success",
      data: { enabled: isGuestEnabled(db) },
    },
    200,
    cacheHeaders("public"),
  )
})

// 公共读（常量）：编译期固定清单，可长期缓存。
publicRouter.get("/archive_extensions", (c) => {
  return c.json(
    {
      code: 200,
      message: "success",
      data: [
        "zip",
        "rar",
        "7z",
        "tar",
        "gz",
        "bz2",
        "xz",
        "tar.gz",
        "tar.bz2",
        "tar.xz",
      ],
    },
    200,
    cacheHeaders("public-immutable"),
  )
})

// 公共读（常量）：Serverless 环境恒为空清单，可长期缓存。
publicRouter.get("/offline_download_tools", (c) => {
  return c.json(
    {
      code: 200,
      message: "success",
      data: [], // Serverless environment: no background download tools
    },
    200,
    cacheHeaders("public-immutable"),
  )
})

// 公共读：已启用插件清单（站点级配置，插件开关低频变更）→ 可公共缓存。
publicRouter.get("/plugins", async (c) => {
  const db = await getDb(c.env)
  const plugins = db.plugins || []
  const activePlugins = plugins.filter((p: any) => p.enabled)
  return c.json(
    {
      code: 200,
      message: "success",
      data: activePlugins,
    },
    200,
    cacheHeaders("public"),
  )
})
