import { readdirSync, readFileSync } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

type Lang = "zh-CN" | "en"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const SCAN_DIRS = ["src/pages", "src/components", "src/app", "src/hooks"]
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx"])
const LANGS: Lang[] = ["zh-CN", "en"]

const CALL_RE =
  /(?<![\w$.])t\(\s*(?:"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\\n]|\\.)*)`)/g

interface Finding {
  file: string
  line: number
  key: string
}

const parseLangs = (args: string[]): Lang[] => {
  let value = "both"
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--help" || arg === "-h") {
      console.log("用法: tsx scripts/check-i18n.mts [--lang=zh-CN|en|both]")
      process.exit(0)
    }
    if (arg.startsWith("--lang=")) {
      value = arg.slice("--lang=".length)
    } else if (arg === "--lang") {
      value = args[++i] ?? ""
    } else {
      console.error(`未知参数: ${arg}`)
      process.exit(2)
    }
  }

  if (value === "both") return LANGS
  if (value === "zh-CN" || value === "en") return [value]
  console.error(`无效的 --lang 值: ${value}（允许 zh-CN、en、both）`)
  process.exit(2)
}

const isDictionary = (value: unknown): boolean => {
  if (value === null || typeof value !== "object") return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === Array.prototype
}

const flatten = (
  dict: Record<string, unknown>,
  prefix = "",
  flat: Record<string, unknown> = {},
): Record<string, unknown> => {
  for (const [name, value] of Object.entries(dict)) {
    const key = prefix ? `${prefix}.${name}` : name
    flat[key] = value
    if (isDictionary(value)) {
      flatten(value as Record<string, unknown>, key, flat)
    }
  }
  return flat
}

const loadDictionary = async (lang: Lang): Promise<Record<string, unknown>> => {
  const entry = resolve(ROOT, "src/lang", lang, "entry.ts")
  const module = (await import(pathToFileURL(entry).href)) as {
    default?: unknown
  }
  if (!isDictionary(module.default)) {
    throw new Error(`无法加载词典: ${entry}`)
  }
  return flatten(module.default as Record<string, unknown>)
}

const walkSourceFiles = (dir: string, files: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      walkSourceFiles(path, files)
    } else if (SOURCE_EXTS.has(extname(entry.name))) {
      files.push(path)
    }
  }
  return files
}

// 保留源码字符位置与换行，只清空注释，避免注释中的 t("...") 被误判。
const stripComments = (source: string): string => {
  let result = ""
  let quote: '"' | "'" | "`" | undefined
  for (let i = 0; i < source.length; ) {
    const char = source[i]
    if (quote) {
      result += char
      if (char === "\\") {
        result += source[i + 1] ?? ""
        i += 2
      } else {
        if (char === quote) quote = undefined
        i++
      }
      continue
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char
      result += char
      i++
      continue
    }
    if (char === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") {
        result += " "
        i++
      }
      continue
    }
    if (char === "/" && source[i + 1] === "*") {
      result += "  "
      i += 2
      while (
        i < source.length &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        result += source[i] === "\n" ? "\n" : " "
        i++
      }
      if (i < source.length) {
        result += "  "
        i += 2
      }
      continue
    }
    result += char
    i++
  }
  return result
}

const normalizeKey = (raw: string): string | undefined => {
  if (raw.includes("${")) return undefined
  const key = raw.replace(/\\(["'`\\])/g, "$1")
  if (!key.includes(".")) return undefined
  if (key.startsWith(".") || key.endsWith(".")) return undefined
  if (/[\/\\\s]/.test(key)) return undefined
  return key
}

const collectFindings = (): Finding[] => {
  const findings: Finding[] = []
  const seen = new Set<string>()

  for (const dir of SCAN_DIRS) {
    for (const path of walkSourceFiles(resolve(ROOT, dir))) {
      const source = stripComments(readFileSync(path, "utf8"))
      for (const match of source.matchAll(CALL_RE)) {
        const key = normalizeKey(match[1] ?? match[2] ?? "")
        if (!key) continue
        const line = source.slice(0, match.index).split("\n").length
        const file = relative(ROOT, path).split(sep).join("/")
        const id = `${file}:${line}:${key}`
        if (seen.has(id)) continue
        seen.add(id)
        findings.push({ file, line, key })
      }
    }
  }

  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.key.localeCompare(b.key),
  )
}

const isTranslated = (dict: Record<string, unknown>, key: string): boolean => {
  const value = dict[key]
  return typeof value === "string" && value.trim().length > 0
}

const main = async (): Promise<void> => {
  const langs = parseLangs(process.argv.slice(2))
  const findings = collectFindings()
  const dictionaries = new Map<Lang, Record<string, unknown>>()

  for (const lang of langs) {
    dictionaries.set(lang, await loadDictionary(lang))
  }

  let total = 0
  const summary: string[] = []

  for (const lang of langs) {
    const dict = dictionaries.get(lang)!
    const missing = findings.filter((item) => !isTranslated(dict, item.key))
    const uniqueKeys = new Set(missing.map((item) => item.key)).size
    total += missing.length
    summary.push(`${lang} ${missing.length} 处/${uniqueKeys} key`)

    console.log(`\n[${lang}] 缺失 ${missing.length} 处（${uniqueKeys} 个 key）`)
    for (const item of missing) {
      console.log(`${item.file}:${item.line} t("${item.key}")`)
    }
  }

  console.log(`\n总计: ${summary.join("；")}`)
  if (total > 0) {
    process.exitCode = 1
  } else {
    console.log("所有静态 i18n key 均已覆盖")
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(2)
})
