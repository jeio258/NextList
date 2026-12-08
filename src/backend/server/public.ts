import { Hono } from "hono"
import { getDb } from "../internal/model/db"
import { isInstallRequired } from "./install"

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

publicRouter.get("/settings", async (c) => {
  const db = await getDb(c.env)
  return c.json({
    code: 200,
    message: "success",
    data: buildSettings(db),
  })
})

// GET /api/public/bootstrap — 首屏聚合：{ settings, guest, install_required }。
// 前端启动只打这一次，替代原来的 /public/settings + /public/guest + /install/status。
publicRouter.get("/bootstrap", async (c) => {
  const db = await getDb(c.env)
  return c.json({
    code: 200,
    message: "success",
    data: {
      settings: buildSettings(db),
      guest: isGuestEnabled(db),
      install_required: await isInstallRequired(c.env),
    },
  })
})

// GET /api/public/guest — whether anonymous (guest) browsing is currently
// allowed. The frontend uses this to decide between rendering the home page
// as a guest and redirecting unauthenticated visitors to the login page.
publicRouter.get("/guest", async (c) => {
  const db = await getDb(c.env)
  return c.json({
    code: 200,
    message: "success",
    data: { enabled: isGuestEnabled(db) },
  })
})

publicRouter.get("/archive_extensions", (c) => {
  return c.json({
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
  })
})

publicRouter.get("/offline_download_tools", (c) => {
  return c.json({
    code: 200,
    message: "success",
    data: [], // Serverless environment: no background download tools
  })
})

publicRouter.get("/plugins", async (c) => {
  const db = await getDb(c.env)
  const plugins = db.plugins || []
  const activePlugins = plugins.filter((p: any) => p.enabled)
  return c.json({
    code: 200,
    message: "success",
    data: activePlugins,
  })
})
