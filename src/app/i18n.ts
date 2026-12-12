import * as i18n from "@solid-primitives/i18n"
import { createResource, createSignal, createRoot } from "solid-js"
export { i18n }

// 语言字典一律按需加载：类型仅编译期存在（type-only import 不产生运行时代码），
// 其余语言走下方 dictImports 的动态导入，避免把中英两套完整字典无条件打进首屏。
import type enEntry from "../lang/en/entry"
import type zhCNEntry from "../lang/zh-CN/entry"

type EntryModule = { default: unknown }

const dictImports = import.meta.glob("../lang/*/entry.ts") as Record<
  string,
  () => Promise<EntryModule>
>

/** 按语言代码定位 entry.ts 的动态导入器（大小写、zh 变体归一）。 */
function entryImporterFor(locale: string): (() => Promise<EntryModule>) | null {
  const loc = (locale || "").toLowerCase().replace(/_/g, "-")
  const key = Object.keys(dictImports).find((k) => {
    const normalized = k.replace(/\\/g, "/").toLowerCase()
    return normalized.endsWith(`/${loc}/entry.ts`)
  })
  return key ? dictImports[key] : null
}

const unknownDict = {} as unknown

// Glob search by Vite for index.json descriptors
const rawLangs = import.meta.glob("../lang/*/index.json", {
  eager: true,
}) as Record<string, any>

const globLanguages = Object.keys(rawLangs).map((langPath) => {
  const parts = langPath.replace(/\\/g, "/").split("/")
  const langCode = parts[parts.length - 2] || "en"
  const item = rawLangs[langPath]
  const langName =
    item?.default?.lang ||
    item?.lang ||
    (langCode.startsWith("zh") ? "简体中文" : langCode)
  return { code: langCode, lang: langName }
})

const defaultLanguages = [
  { code: "en", lang: "English" },
  { code: "zh-CN", lang: "简体中文" },
]

// Merge & deduplicate by language code & display name
const langMap = new Map<string, { code: string; lang: string }>()
for (const l of defaultLanguages) {
  langMap.set(l.code, l)
}
for (const l of globLanguages) {
  if (l.code && l.lang) {
    const canonicalCode = l.code.toLowerCase().startsWith("zh")
      ? "zh-CN"
      : l.code
    if (!langMap.has(canonicalCode)) {
      langMap.set(canonicalCode, { code: canonicalCode, lang: l.lang })
    }
  }
}

export const languages = Array.from(langMap.values())

// Determine browser's default language
const userLang = navigator.language.toLowerCase()
const defaultLang =
  languages.find((lang) => lang.code.toLowerCase() === userLang)?.code ||
  languages.find(
    (lang) => lang.code.toLowerCase().split("-")[0] === userLang.split("-")[0],
  )?.code ||
  "zh-CN"

// Get initial language from localStorage or fallback to defaultLang
export let initialLang = localStorage.getItem("lang") ?? defaultLang

if (
  initialLang === "zh" ||
  initialLang === "zh_CN" ||
  initialLang === "zh-cn"
) {
  initialLang = "zh-CN"
}

if (!languages.some((lang) => lang.code === initialLang)) {
  initialLang = defaultLang
}

export type Lang = string
export type RawDictionary = typeof enEntry
export type Dictionary = i18n.Flatten<RawDictionary>

// Fetch and flatten the dictionary with high fault tolerance
const fetchDictionary = async (locale: Lang): Promise<any> => {
  const loc = (locale || "zh-CN").toLowerCase().replace(/_/g, "-")
  const importer = entryImporterFor(loc)
  if (importer) {
    try {
      const module = await importer()
      const dictObj = module.default
      if (dictObj && typeof dictObj === "object") {
        return i18n.flatten(dictObj as any) as any
      }
    } catch (err) {
      console.error(`Error loading dictionary for locale: ${locale}`, err)
    }
  }

  // 回退链：当前语言缺失时用 zh-CN，再退 en；均为动态导入，不进首屏
  const fallbackLocales = loc.startsWith("zh")
    ? ["zh-CN", "en"]
    : ["en", "zh-CN"]
  for (const fb of fallbackLocales) {
    const fbImporter = entryImporterFor(fb)
    if (!fbImporter) continue
    try {
      const module = await fbImporter()
      const dictObj = module.default
      if (dictObj && typeof dictObj === "object") {
        return i18n.flatten(dictObj as any) as any
      }
    } catch (err) {
      console.error(`Error loading fallback dictionary ${fb}`, err)
    }
  }
  console.warn(`Dictionary not found for locale: ${locale}`)
  return i18n.flatten(unknownDict as any) as any
}

// Signals to track current language and dictionary state
export const [currentLang, setCurrentLang] = createSignal<Lang>(initialLang)

export const { dict, t } = createRoot(() => {
  const [dict] = createResource(currentLang, fetchDictionary)
  const t = i18n.translator(dict, i18n.resolveTemplate)
  return { dict, t }
})
