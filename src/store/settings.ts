import { createSignal } from "solid-js"
import { ext, recordToArray, strToRegExp } from "~/utils"

const settings: Record<string, string> = {}

/**
 * 前端兜底默认值：/public/bootstrap 失败（离线）或后端白名单缺键时生效。
 * 后端 src/backend/server/public.ts 的 SETTINGS_DEFAULTS 是同源默认值，
 * 这里只保留首屏渲染必需项；有值的键仍以服务端下发为准。
 */
const DEFAULT_SETTINGS: Record<string, string> = {
  site_title: "NextList",
  logo: "/logo.png",
  favicon: "/favicon.png",
  announcement: "欢迎使用 NextList! (运行于 Serverless 离线 fallback 模式)",
  main_color: "#1890ff",
  home_container: "hope_container",
  home_icon: "nextlist",
  settings_layout: "simple",
  version: "alpha0.1.2",
}

export const setSettings = (items: Record<string, string>) => {
  Object.keys(items).forEach((key) => {
    settings[key] = items[key]
  })
  const version = getSetting("version") || "Unknown"
  console.log(
    `%c NextList %c ${version} %c https://github.com/OpenListTeam/OpenList`,
    "color: #fff; background: #5f5f5f",
    "color: #fff; background: #70c6be",
    "",
  )
}

export const getSetting = (key: string) =>
  settings[key] ?? DEFAULT_SETTINGS[key] ?? ""
export const getSettingBool = (key: string) => {
  const value = getSetting(key)
  return value === "true" || value === "1"
}
export const getSettingNumber = (key: string, defaultV?: number) => {
  const value = getSetting(key)
  if (value) {
    return Number(value)
  }
  return defaultV ?? 0
}
export const getMainColor = (): string => {
  if (window.NEXTLIST_CONFIG.main_color) {
    return window.NEXTLIST_CONFIG.main_color
  }
  return getSetting("main_color") || "#1890ff"
}

/**
 * 访客开关，来自首屏 /public/bootstrap：
 *   null = 未知（bootstrap 失败，沿用「允许访客」的离线 fallback）
 *   true / false = 后端下发的 guest 状态
 * 路由守卫与登录页共用此信号，不再各自请求 /public/guest。
 */
const [guestEnabled, setGuestEnabled] = createSignal<boolean | null>(null)

export { guestEnabled, setGuestEnabled }

/**
 * like this:
{
  "ppt,pptx":{
    "example1":"https://example1.com/ppt?url=$url",
    "example2":"https://example2.com/ppt?url=$url"
  }
}
 */

type Previews = Record<string, Record<string, string>>
let previewsRecord: Record<string, Previews> = {}
type PreviewsType = "external_previews" | "iframe_previews"

const getPreviews = (type: PreviewsType): Previews => {
  if (!previewsRecord[type]) {
    try {
      const setting = getSetting(type)
      if (!setting) {
        previewsRecord[type] = {}
      } else {
        previewsRecord[type] = JSON.parse(setting)
      }
    } catch (e) {
      console.error(`failed parse ${type}, use default`, e)
      previewsRecord[type] = {}
    }
  }
  return previewsRecord[type]
}

const getPreviewsByName = (name: string, type: PreviewsType) => {
  const extension = ext(name).toLowerCase()
  const res: { key: string; value: string }[] = []
  for (const key in getPreviews(type)) {
    if (key.startsWith("/")) {
      const reg = strToRegExp(key)
      if (reg.test(extension)) {
        res.push(...recordToArray(getPreviews(type)[key]))
      }
    } else if (key.split(",").includes(extension)) {
      res.push(...recordToArray(getPreviews(type)[key]))
    }
  }
  return res
}

export const getExternalPreviews = (name: string) =>
  getPreviewsByName(name, "external_previews")
export const getIframePreviews = (name: string) =>
  getPreviewsByName(name, "iframe_previews")

export const getPagination = (): {
  size: number
  type: "all" | "pagination" | "load_more" | "auto_load_more"
} => {
  return {
    type: (getSetting("pagination_type") || "all") as any,
    size: getSettingNumber("default_page_size", 30),
  }
}

let hideFiles: RegExp[]

export const getHideFiles = () => {
  if (!hideFiles) {
    hideFiles = getSetting("hide_files")
      .split(/\n/g)
      .filter((item) => !!item.trim())
      .map((item) => {
        item = item.trim()
        let str = item.replace(/^\/(.*)\/([a-z]*)$/, "$1")
        let args = item.replace(/^\/(.*)\/([a-z]*)$/, "$2")
        return new RegExp(str, args)
      })
  }
  return hideFiles
}
