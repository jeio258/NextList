/**
 * NextList i18n 统一检查器（唯一入口）
 *
 * 一次运行完成四类检查：
 *   1. key 缺失         — 源码 t() / 键载体引用的 key 在 zh-CN / en 词典中缺失或为空
 *   2. 中文残留英文      — zh-CN 界面文案值里残留未白名单的英文单词
 *   3. 硬编码可见英文    — JSX 文本/属性、notify/toast、Error/alert 等未走 t()
 *   4. 死键/孤儿键/动态键 — 词典叶子 key 的引用状况（全 TypeScript AST 数据流，不做命名空间粗筛）
 *
 * 用法（仓库根目录）：
 *   npx tsx scripts/i18n-check.mts [选项]
 *
 * 选项：
 *   --no-keys        跳过「key 缺失」检查
 *   --no-hardcoded   跳过「中文残留英文」与「硬编码可见英文」检查
 *   --no-dead        跳过「死键 / 孤儿键 / 动态键」检查
 *   --lang=zh-CN|en|both   指定 key 缺失与中文残留检查的语言（默认 both）
 *   --strict         严格模式：未引用顶层命名空间、仅由非 t() 载体兜底命中的 key
 *                    也计为失败（默认只提示，不计失败）
 *   -h, --help       显示帮助
 *
 * 退出码：任一启用检查失败 → 1；全部通过 → 0；参数错误 → 2。
 * 无论结果如何，最后统一打印一张汇总表（各类计数）与每类前 10 条明细。
 *
 * 死键判定口径（精确）：
 *   - 引用来源全部走 TypeScript AST：t(...) 实参、useManageTitle(...)、
 *     JSX/对象字面量的 title/label/placeholder 等键载体、任意位置精确等于词典 key 的字面量兜底
 *   - 完整 key 精确相等；模板字面量展开为 ^静态段(变量=[^.]+)静态段…$，首个静态段必须含 "."
 *   - 死键 = 词典叶子 key 未被任何一条命中；动态键 = 只被模板前缀命中；
 *     孤儿键 = zh-CN 有 en 无 / en 有 zh-CN 无
 *   - 单段 key（index.json 的 lang）是语言元数据，不参与死键统计
 */

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import ts from "typescript"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const LANGS = ["zh-CN", "en"] as const
type Lang = (typeof LANGS)[number]
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx"])
/** 词典自身不参与源码扫描 */
const LANG_DIR = "src/lang"
/** 中文残留英文 / 硬编码英文的检查范围（可直接写入 i18n 的前端界面目录） */
const UI_DIRS = ["src/pages", "src/components"]
const UI_EXCLUDES = ["src/pages/manage/settings", "src/pages/manage/storages"]
const DETAIL_LIMIT = 10
const MAX_DEPTH = 10
const MAX_SHAPES = 64

/** 运行时把实参当 i18n key 用的包装函数 */
const KEY_CARRIER_CALLS = new Set(["useManageTitle"])
/** 运行时把字面量/模板当 i18n key 用的 JSX 属性与对象属性 */
const KEY_CARRIER_PROPS = new Set([
  "title",
  "label",
  "placeholder",
  "tooltip",
  "description",
  "helperText",
  "header",
  "subtitle",
  "caption",
  "emptyText",
])
/** 动态 / 静态混用的命名空间，不允许出现死键 */
const SELF_CHECK_PREFIXES = [
  "drivers.fields",
  "drivers.drivers",
  "drivers.config",
  "settings",
  "home.obj",
  "global",
  "metas",
]

/** 承载可见文案的 JSX 属性 */
const TEXT_ATTRS = new Set([
  "label",
  "placeholder",
  "title",
  "alt",
  "tooltip",
  "description",
  "caption",
  "helperText",
  "emptyText",
  "header",
  "subtitle",
  "text",
  "message",
  "aria-label",
  "aria-placeholder",
  "aria-description",
  "aria-roledescription",
  "aria-valuetext",
])
/** 面向用户的提示通道（notify/toast 等），参数文案同样必须走 t() */
const NOTIFY_OBJECTS = new Set([
  "notify",
  "toast",
  "message",
  "notificationService",
])
const NOTIFY_METHODS = new Set([
  "error",
  "success",
  "warning",
  "info",
  "show",
  "confirm",
  "render",
])
/** 面向用户的错误文案（上传失败等会直接展示在界面上） */
const ERROR_CALLEES = new Set(["Error", "alert", "confirm", "prompt"])

/**
 * 专有名词白名单：产品名、协议名、格式名、缩写、键盘按键、配置项语法。
 * 命中白名单的单词既不算「硬编码英文」，也不会在 zh-CN 文案检查中报错。
 */
const PROPER_NOUNS = new Set<string>([
  // 产品 / 平台 / 厂商
  "NextList",
  "NextListWeb",
  "OpenList",
  "AList",
  "Aliyun",
  "Aliyundrive",
  "GitHub",
  "GitLab",
  "GitHubRaw",
  "Google",
  "GoogleDrive",
  "OneDrive",
  "Dropbox",
  "Azure",
  "Cloudflare",
  "Workers",
  "Cloudreve",
  "Degoo",
  "MediaFire",
  "PikPak",
  "Teambition",
  "Terabox",
  "Yandex",
  "ProtonDrive",
  "Seafile",
  "KodBox",
  "Emby",
  "Bunny",
  "Lanzou",
  "Thunder",
  "Quark",
  "Baidu",
  "BaiduNetdisk",
  "Teldrive",
  "HalalCloud",
  "Hugging",
  "HuggingFace",
  "Telegram",
  "Discord",
  "Slack",
  "Notion",
  "YouTube",
  "Bilibili",
  "Chrome",
  "Firefox",
  "Safari",
  "iOS",
  "iPadOS",
  "macOS",
  "Windows",
  "Linux",
  "Android",
  "Docker",
  "Nginx",
  "Vite",
  "Solid",
  "SolidJS",
  "TypeScript",
  "JavaScript",
  "Node",
  "Deno",
  "pnpm",
  "npm",
  "Yarn",
  "jsDelivr",
  "unpkg",
  "TrollStore",
  "Plist",
  "Monaco",
  "KaTeX",
  "Mermaid",
  "Ruffle",
  "SWF",
  "Flash",
  "Asciinema",
  "Artplayer",
  "jQuery",
  "HLS",
  "DASH",
  "Aria2",
  "qBittorrent",
  "Transmission",
  "Meilisearch",
  "Bleve",
  "Casdoor",
  "Misskey",
  "SharePoint",
  "WPS",
  "Office",
  "Excel",
  "streamsaver",
  "StreamSaver",
  // 视频播放器 / 客户端名称
  "IINA",
  "PotPlayer",
  "VLC",
  "nPlayer",
  "OmniPlayer",
  "Fig",
  "Player",
  "Infuse",
  "Fileball",
  "MX",
  "iPlay",
  "mpv",
  // 协议 / 技术缩写
  "WebDAV",
  "MCP",
  "OpenAPI",
  "OAuth",
  "OIDC",
  "SSO",
  "LDAP",
  "OTP",
  "FA",
  "MFA",
  "JWT",
  "DPoP",
  "CORS",
  "CDN",
  "DNS",
  "API",
  "APIs",
  "URL",
  "URLs",
  "URI",
  "ID",
  "IDs",
  "IP",
  "IPv4",
  "IPv6",
  "UA",
  "PID",
  "UID",
  "TLS",
  "SSL",
  "SSH",
  "SFTP",
  "FTP",
  "HTTP",
  "HTTPS",
  "S3",
  "R2",
  "KV",
  "D1",
  "CAS",
  "CF",
  "AWS",
  "GCP",
  "ECS",
  "NAS",
  "SMB",
  "NFS",
  "RPC",
  "REST",
  "SDK",
  "CPU",
  "GPU",
  "RAM",
  "UI",
  "UX",
  "DOM",
  "HTML",
  "CSS",
  "JS",
  "JSON",
  "YAML",
  "XML",
  "CSV",
  "SVG",
  "PNG",
  "JPEG",
  "JPG",
  "GIF",
  "WEBP",
  "HEIC",
  "HEIF",
  "AVIF",
  "MP3",
  "MP4",
  "MKV",
  "AVI",
  "MOV",
  "WAV",
  "FLAC",
  "TXT",
  "MD",
  "Markdown",
  "ZIP",
  "RAR",
  "TAR",
  "GZ",
  "WASM",
  "MIME",
  "UUID",
  "Base64",
  "Base32",
  "Base32768",
  "UTF",
  "Unicode",
  "Regex",
  "Regexp",
  "SHA",
  "SHA256",
  "MD5",
  "AES",
  "RSA",
  "GPG",
  "HMAC",
  "SAS",
  "OCR",
  "QR",
  "QRCode",
  "BBS",
  "FAQ",
  "README",
  "LICENSE",
  "AGPL",
  "GNU",
  "IPTV",
  "APK",
  "IPA",
  "DOC",
  "DOCX",
  "XLS",
  "XLSX",
  "PPT",
  "PPTX",
  "RTMP",
  "RTSP",
  "HDR",
  "ASCII",
  // 键盘按键
  "Cmd",
  "Ctrl",
  "Shift",
  // 直接展示的技术标识符 / 角色名
  "Root",
  "ui",
  // 单位 / 尺寸
  "px",
  "em",
  "rem",
  "vh",
  "vw",
  "ms",
  "bit",
  "bps",
])

/**
 * zh-CN 文案里允许保留的配置项 / 变量语法片段（字段名、域名、格式说明），
 * 只用于 zh-CN 英文残留检查，不参与硬编码可见英文判定。
 */
const ZH_TECH_NOUNS = new Set<string>([
  "admin",
  "token",
  "access_token",
  "refresh_token",
  "user",
  "path",
  "Path",
  "key",
  "Key",
  "Root",
  "manifest",
  "Manifest",
  "plugin",
  "json",
  "yml",
  "yaml",
  "public",
  "Public",
  "db",
  "data",
  "txt",
  "ini",
  "org",
  "com",
  "net",
  "https",
  "http",
  "strm",
  "tar",
  "gz",
  "limit",
  "account",
  "algorithms",
  "refresh",
  "info",
  "folder",
  "logo",
  "rate",
  "link",
  "Privileges",
  "Admin",
  "Raw",
  "ui",
])

const HARDCODED_SKIP_RE = [
  /^\s*$/, // 空白
  /^&\w+;$/, // HTML 实体
  /^(?:https?:)?\/\//, // URL
  /^[./#@]/, // 路径 / 锚点 / 邮件
  /^[\w.+-]+@[\w.-]+$/, // 邮箱
  /^[\d\s.,:;!?%+\-=*/([\]{}<>|\\^~`"'&@#$]+$/, // 纯数字与符号
  /^[a-z][a-z0-9]*(?:\.[a-z0-9_-]+)+$/i, // i18n key
  /^[A-Za-z_$][\w$]*\(/, // 函数调用片段
  /^[[{]/, // 结构化数据（JSON 示例、配置片段）
]

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

const pad = (text: string, width: number): string => {
  // 中文字符按 2 个显示宽度估算
  let w = 0
  for (const char of text) w += /[\u2e80-\u9fff\uff00-\uffef]/.test(char) ? 2 : 1
  return w >= width ? text : text + " ".repeat(width - w)
}

const relativePath = (path: string): string =>
  relative(ROOT, path).split(sep).join("/")

const isUiFile = (file: string): boolean =>
  UI_DIRS.some((dir) => file.startsWith(`${dir}/`)) &&
  !UI_EXCLUDES.some((dir) => file.startsWith(`${dir}/`))

const walkSourceFiles = (dir: string, files: string[] = []): string[] => {
  if (!existsSync(dir)) return files
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (relativePath(path) === LANG_DIR) continue
      walkSourceFiles(path, files)
    } else if (SOURCE_EXTS.has(extname(entry.name))) {
      files.push(path)
    }
  }
  return files
}

const isFunctionNode = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node)

const propertyName = (name: ts.PropertyName): string | undefined => {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text
  }
  return undefined
}

const escapeRegex = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const exprText = (node: ts.Node): string => {
  const text = node.getText().replace(/\s+/g, " ")
  return text.length > 96 ? `${text.slice(0, 93)}...` : text
}

// ---------------------------------------------------------------------------
// 词典加载
// ---------------------------------------------------------------------------

interface Dict {
  /** 叶子 key → 文案 */
  leaves: Map<string, string>
  /** 顶层命名空间 → 叶子 key 数 */
  roots: Map<string, number>
}

const loadDictionary = async (lang: Lang): Promise<Dict> => {
  const entry = resolve(ROOT, "src/lang", lang, "entry.ts")
  if (!existsSync(entry)) throw new Error(`词典入口不存在: ${entry}`)
  const module = (await import(pathToFileURL(entry).href)) as {
    default?: unknown
  }
  if (!isRecord(module.default)) throw new Error(`无法加载词典: ${entry}`)

  const dict: Dict = { leaves: new Map(), roots: new Map() }
  for (const [root, value] of Object.entries(module.default)) {
    let count = 0
    const walk = (prefix: string, node: unknown): void => {
      if (isRecord(node)) {
        for (const [name, child] of Object.entries(node)) {
          walk(prefix ? `${prefix}.${name}` : name, child)
        }
        return
      }
      if (Array.isArray(node)) {
        node.forEach((child, index) => walk(`${prefix}.${index}`, child))
        return
      }
      dict.leaves.set(prefix, String(node))
      count++
    }
    walk(root, value)
    dict.roots.set(root, count)
  }
  return dict
}

const isTranslated = (dict: Dict, key: string): boolean => {
  const value = dict.leaves.get(key)
  return typeof value === "string" && value.trim().length > 0
}

// ---------------------------------------------------------------------------
// AST 数据流：实参 → key 形态
// ---------------------------------------------------------------------------

interface Piece {
  text: string
  variable: boolean
}

type Shape = Piece[]

interface RefSite {
  file: string
  line: number
  expr: string
  origin: string
}

interface StaticRef extends RefSite {
  key: string
  /** 实参本身就是字符串字面量（未经常量/拼接/函数展开） */
  direct: boolean
}

interface PatternRef extends RefSite {
  source: string
  /** 首个静态段（严格前缀） */
  prefix: string
  regex: RegExp
  anchored: boolean
  hits: number
}

interface LiteralSite extends RefSite {
  key: string
}

interface FileCtx {
  rel: string
  sf: ts.SourceFile
  vars: Map<string, ts.VariableDeclaration[]>
  funcs: Map<string, ts.FunctionLikeDeclaration[]>
  /** 本文件里指向 i18n t 的标识符（含 `import { t as translate }` 别名） */
  tNames: Set<string>
}

interface RefCollector {
  staticRefs: StaticRef[]
  patterns: PatternRef[]
  unbounded: PatternRef[]
  unresolved: RefSite[]
  nonKeyStatics: RefSite[]
}

const varShape = (node: ts.Node): Shape => [
  { text: exprText(node), variable: true },
]

const templateShape = (node: ts.TemplateExpression): Shape => {
  const pieces: Shape = [{ text: node.head.text, variable: false }]
  for (const span of node.templateSpans) {
    pieces.push({ text: exprText(span.expression), variable: true })
    pieces.push({ text: span.literal.text, variable: false })
  }
  return pieces
}

const mergeShapes = (left: Shape, right: Shape): Shape => {
  const merged: Shape = left.map((piece) => ({ ...piece }))
  for (const piece of right) {
    const last = merged[merged.length - 1]
    if (last && !last.variable && !piece.variable) {
      last.text += piece.text
    } else {
      merged.push({ ...piece })
    }
  }
  return merged
}

const crossShapes = (left: Shape[], right: Shape[]): Shape[] => {
  if (left.length * right.length > MAX_SHAPES) return []
  const out: Shape[] = []
  for (const a of left) for (const b of right) out.push(mergeShapes(a, b))
  return out
}

const returnExpressions = (fn: ts.FunctionLikeDeclaration): ts.Expression[] => {
  const body = fn.body
  if (!body) return []
  if (!ts.isBlock(body)) return [body]
  const out: ts.Expression[] = []
  const walk = (node: ts.Node): void => {
    if (node !== body && isFunctionNode(node)) return // 跳过嵌套函数
    if (ts.isReturnStatement(node) && node.expression) out.push(node.expression)
    ts.forEachChild(node, walk)
  }
  walk(body)
  return out
}

const resolveArrayElements = (
  ctx: FileCtx,
  node: ts.Expression,
  seen: Set<string>,
): ts.Expression[] | undefined => {
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.filter((element): element is ts.Expression =>
      ts.isExpression(element),
    )
  }
  if (ts.isIdentifier(node)) {
    const key = `var:${node.text}`
    if (seen.has(key)) return undefined
    const out: ts.Expression[] = []
    for (const decl of ctx.vars.get(node.text) ?? []) {
      const init = decl.initializer
      if (init && ts.isArrayLiteralExpression(init)) {
        out.push(
          ...init.elements.filter((e): e is ts.Expression => ts.isExpression(e)),
        )
      }
    }
    if (out.length > 0) return out
  }
  return undefined
}

function resolveExpr(
  ctx: FileCtx,
  node: ts.Expression,
  seen: Set<string>,
  depth: number,
): Shape[] {
  if (depth > MAX_DEPTH) return [varShape(node)]

  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return resolveExpr(ctx, node.expression, seen, depth + 1)
  }

  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return [[{ text: node.text, variable: false }]]
  }

  if (ts.isTemplateExpression(node)) {
    return [templateShape(node)]
  }

  if (ts.isBinaryExpression(node)) {
    switch (node.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken: {
        const left = resolveExpr(ctx, node.left, seen, depth + 1)
        const right = resolveExpr(ctx, node.right, seen, depth + 1)
        const merged = crossShapes(left, right)
        return merged.length > 0 ? merged : [varShape(node)]
      }
      case ts.SyntaxKind.QuestionQuestionToken:
      case ts.SyntaxKind.BarBarToken:
      case ts.SyntaxKind.AmpersandAmpersandToken: {
        const left = resolveExpr(ctx, node.left, seen, depth + 1)
        const right = resolveExpr(ctx, node.right, seen, depth + 1)
        const out = [...left, ...right]
        return out.length > 0 ? out : [varShape(node)]
      }
      default:
        return [varShape(node)]
    }
  }

  if (ts.isConditionalExpression(node)) {
    const out = [
      ...resolveExpr(ctx, node.whenTrue, seen, depth + 1),
      ...resolveExpr(ctx, node.whenFalse, seen, depth + 1),
    ]
    return out.length > 0 ? out : [varShape(node)]
  }

  if (ts.isIdentifier(node)) {
    const key = `var:${node.text}`
    if (seen.has(key)) return [varShape(node)]
    const decls = ctx.vars.get(node.text)
    if (!decls || decls.length === 0) return [varShape(node)]
    const nextSeen = new Set(seen).add(key)
    const out: Shape[] = []
    for (const decl of decls) {
      if (decl.initializer) {
        out.push(...resolveExpr(ctx, decl.initializer, nextSeen, depth + 1))
      }
    }
    return out.length > 0 ? out : [varShape(node)]
  }

  if (ts.isCallExpression(node)) {
    const callee = node.expression
    const name = ts.isIdentifier(callee) ? callee.text : undefined
    const fns = name ? (ctx.funcs.get(name) ?? []) : []
    if (!name || fns.length === 0 || seen.has(`fn:${name}`)) {
      return [varShape(node)]
    }
    const nextSeen = new Set(seen).add(`fn:${name}`)
    const out: Shape[] = []
    for (const fn of fns) {
      for (const returned of returnExpressions(fn)) {
        out.push(...resolveExpr(ctx, returned, nextSeen, depth + 1))
      }
    }
    return out.length > 0 ? out : [varShape(node)]
  }

  if (ts.isElementAccessExpression(node)) {
    const elements = resolveArrayElements(ctx, node.expression, seen)
    if (!elements || elements.length === 0) return [varShape(node)]
    const index = node.argumentExpression
    if (ts.isNumericLiteral(index)) {
      const element = elements[Number(index.text)]
      return element
        ? resolveExpr(ctx, element, seen, depth + 1)
        : [varShape(node)]
    }
    const out: Shape[] = []
    for (const element of elements) {
      out.push(...resolveExpr(ctx, element, seen, depth + 1))
    }
    return out.length > 0 ? out : [varShape(node)]
  }

  if (ts.isPropertyAccessExpression(node)) {
    // 只解析一层：局部常量 → 对象字面量属性
    if (ts.isIdentifier(node.expression)) {
      const prop = node.name.text
      const out: Shape[] = []
      for (const decl of ctx.vars.get(node.expression.text) ?? []) {
        const init = decl.initializer
        if (!init || !ts.isObjectLiteralExpression(init)) continue
        for (const member of init.properties) {
          if (ts.isPropertyAssignment(member) && propertyName(member.name) === prop) {
            out.push(...resolveExpr(ctx, member.initializer, seen, depth + 1))
          }
        }
      }
      if (out.length > 0) return out
    }
    return [varShape(node)]
  }

  return [varShape(node)]
}

// ---------------------------------------------------------------------------
// 形态 → 引用
// ---------------------------------------------------------------------------

const isKeyLike = (key: string): boolean =>
  key.includes(".") && !/[\s/\\$]/.test(key)

/** 实参是否本身就是字符串字面量（用于「明确写出的界面 key」判定） */
const isDirectLiteral = (node: ts.Expression): boolean => {
  let current: ts.Expression = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression
  }
  return (
    ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)
  )
}

const buildPattern = (
  shape: Shape,
  site: Omit<PatternRef, "source" | "prefix" | "regex" | "anchored" | "hits">,
): PatternRef => {
  const first = shape[0]
  const prefix = first && !first.variable ? first.text : ""
  const source = shape
    .map((piece) => (piece.variable ? `\${${piece.text}}` : piece.text))
    .join("")
  const body = shape
    .map((piece) => (piece.variable ? "[^.]+" : escapeRegex(piece.text)))
    .join("")
  return {
    ...site,
    source,
    prefix,
    regex: new RegExp(`^${body}$`),
    anchored: prefix.includes("."),
    hits: 0,
  }
}

const recordExpression = (
  ctx: FileCtx,
  node: ts.Expression,
  origin: string,
  out: RefCollector,
  direct = false,
): void => {
  const shapes = resolveExpr(ctx, node, new Set<string>(), 0)
  const line = ctx.sf.getLineAndCharacterOfPosition(node.getStart(ctx.sf)).line + 1
  const expr = exprText(node)
  const seenShapes = new Set<string>()

  for (const shape of shapes) {
    const variables = shape.filter((piece) => piece.variable).length
    const source = shape
      .map((piece) => (piece.variable ? `\${${piece.text}}` : piece.text))
      .join("")
    if (seenShapes.has(source)) continue
    seenShapes.add(source)

    if (variables === 0) {
      const key = shape.map((piece) => piece.text).join("")
      if (!isKeyLike(key)) {
        if (origin === "t-arg") {
          out.nonKeyStatics.push({ file: ctx.rel, line, expr, origin })
        }
        continue
      }
      out.staticRefs.push({ file: ctx.rel, line, expr, origin, key, direct })
      continue
    }

    const pattern = buildPattern(shape, { file: ctx.rel, line, expr, origin })
    if (pattern.anchored) out.patterns.push(pattern)
    else out.unbounded.push(pattern)
  }

  // 完全无法静态解析：整体只有一个变量、没有静态段（典型：t(props.title)）
  if (
    origin === "t-arg" &&
    shapes.length === 1 &&
    shapes[0].length === 1 &&
    shapes[0][0].variable
  ) {
    out.unresolved.push({ file: ctx.rel, line, expr, origin })
  }
}

// ---------------------------------------------------------------------------
// 单文件扫描：声明 + 键引用
// ---------------------------------------------------------------------------

const collectDeclarations = (ctx: FileCtx): void => {
  // i18n 函数别名：import { t } / import { t as translate } from "…/app/i18n"
  ctx.tNames.add("t")
  for (const statement of ctx.sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const specifier = statement.moduleSpecifier
    if (!ts.isStringLiteral(specifier) || !/(^|\/)i18n$/.test(specifier.text)) {
      continue
    }
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements) {
      const imported = element.propertyName?.text ?? element.name.text
      if (imported === "t") ctx.tNames.add(element.name.text)
    }
  }

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const list = ctx.vars.get(node.name.text) ?? []
      list.push(node)
      ctx.vars.set(node.name.text, list)
      if (
        ts.isArrowFunction(node.initializer) ||
        ts.isFunctionExpression(node.initializer)
      ) {
        const fns = ctx.funcs.get(node.name.text) ?? []
        fns.push(node.initializer)
        ctx.funcs.set(node.name.text, fns)
      }
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text
      const fns = ctx.funcs.get(name) ?? []
      fns.push(node)
      ctx.funcs.set(name, fns)
    }
    ts.forEachChild(node, visit)
  }
  visit(ctx.sf)
}

const scriptKindOf = (path: string): ts.ScriptKind =>
  path.endsWith(".tsx") || path.endsWith(".jsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS

const createSourceFile = (rel: string, path: string): ts.SourceFile =>
  ts.createSourceFile(
    rel,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    scriptKindOf(path),
  )

const scanKeyRefs = (path: string, out: RefCollector): void => {
  const rel = relativePath(path)
  const sf = createSourceFile(rel, path)
  const ctx: FileCtx = {
    rel,
    sf,
    vars: new Map(),
    funcs: new Map(),
    tNames: new Set(),
  }
  collectDeclarations(ctx)

  const calleeIdentifier = (expression: ts.Expression): string | undefined => {
    let node: ts.Expression = expression
    while (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      node = node.expression
    }
    return ts.isIdentifier(node) ? node.text : undefined
  }

  const visit = (node: ts.Node): void => {
    // A. t(...) 实参
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const name = calleeIdentifier(node.expression)
      if (name && ctx.tNames.has(name)) {
        const arg = node.arguments[0]
        recordExpression(ctx, arg, "t-arg", out, isDirectLiteral(arg))
      }
    }

    // B1. 包装函数实参（useManageTitle(...) 等）
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      KEY_CARRIER_CALLS.has(node.expression.text)
    ) {
      for (const arg of node.arguments) {
        recordExpression(ctx, arg, `call:${node.expression.text}`, out)
      }
    }

    // B2. JSX 属性（title="home.toolbar.upload" / label={...}）
    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = ts.isIdentifier(node.name)
        ? node.name.text
        : node.name.getText(sf)
      if (KEY_CARRIER_PROPS.has(name)) {
        const initializer = node.initializer
        if (ts.isStringLiteral(initializer)) {
          recordExpression(ctx, initializer, `jsx-attr:${name}`, out)
        } else if (ts.isJsxExpression(initializer) && initializer.expression) {
          recordExpression(ctx, initializer.expression, `jsx-attr:${name}`, out)
        }
      }
    }

    // B3. 对象字面量属性（side_menu_items 的 title: "manage.sidemenu.dashboard"）
    if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name)
      if (name && KEY_CARRIER_PROPS.has(name)) {
        recordExpression(ctx, node.initializer, `property:${name}`, out)
      }
    }

    ts.forEachChild(node, visit)
  }
  visit(sf)
}

/** 兜底字面量：任意位置精确等于词典 key 的字符串 */
const scanLiterals = (
  path: string,
  keys: Set<string>,
  out: Map<string, LiteralSite[]>,
): void => {
  const rel = relativePath(path)
  const sf = createSourceFile(rel, path)
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (keys.has(node.text) && !ts.isImportDeclaration(node.parent)) {
        const line =
          sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
        const list = out.get(node.text) ?? []
        const origin =
          ts.isJsxAttribute(node.parent) && ts.isIdentifier(node.parent.name)
            ? `jsx-attr:${node.parent.name.text}`
            : ts.isPropertyAssignment(node.parent)
              ? "property"
              : ts.isCallExpression(node.parent)
                ? "call-arg"
                : "literal"
        list.push({
          key: node.text,
          file: rel,
          line,
          expr: JSON.stringify(node.text),
          origin,
        })
        out.set(node.text, list)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

// ---------------------------------------------------------------------------
// 硬编码可见英文（AST）
// ---------------------------------------------------------------------------

interface HardcodedFinding {
  file: string
  line: number
  kind: string
  text: string
}

/** 提取英文单词（去掉白名单后仍可能残留的可见英文） */
const latinWords = (text: string): string[] =>
  text.match(/[A-Za-z][A-Za-z0-9'’._-]*/g) ?? []

// 日期 / 时长格式占位符（yyyy-MM-dd、HH:mm:ss、1w1d1H1m1s1ms）不是英文单词
const FORMAT_TOKEN_RE =
  /^(?:\d+)?[ymdHhMsSwW][ymdHhMsSwW0-9]*(?:[-:/][ymdHhMsSwW0-9]+)*$/

const isFormatToken = (word: string): boolean => FORMAT_TOKEN_RE.test(word)

const hasVisibleEnglish = (text: string): boolean => {
  if (HARDCODED_SKIP_RE.some((re) => re.test(text))) return false
  const words = latinWords(text)
  if (words.length === 0) return false
  return words.some((word) => !PROPER_NOUNS.has(word) && !isFormatToken(word))
}

const isHardcodedVisibleText = (text: string): boolean => {
  const value = text.replace(/\s+/g, " ").trim()
  if (!value) return false
  if (/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(value)) return false
  if (!/[A-Za-z]{2}/.test(value)) return false
  return hasVisibleEnglish(value)
}

/** 从 JSX / 提示通道 / 错误信息中收集未走 t() 的可见英文 */
const collectHardcodedFindings = (files: string[]): HardcodedFinding[] => {
  const findings: HardcodedFinding[] = []
  const seen = new Set<string>()
  const push = (file: string, line: number, kind: string, text: string) => {
    const id = `${file}:${line}:${kind}:${text}`
    if (seen.has(id)) return
    seen.add(id)
    findings.push({ file, line, kind, text })
  }

  for (const file of files) {
    const source = readFileSync(resolve(ROOT, file), "utf8")
    const sourceFile = ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      scriptKindOf(file),
    )
    const lineOf = (node: ts.Node) =>
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1
    const visitStringArg = (node: ts.Node | undefined, kind: string) => {
      if (!node) return
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        if (isHardcodedVisibleText(node.text)) {
          push(file, lineOf(node), kind, node.text.trim())
        }
      }
    }
    const rootIdentifier = (node: ts.Expression): string | undefined => {
      let current: ts.Expression = node
      while (ts.isPropertyAccessExpression(current)) {
        current = current.expression
      }
      return ts.isIdentifier(current) ? current.text : undefined
    }

    const visit = (node: ts.Node) => {
      // JSX 文本节点
      if (ts.isJsxText(node)) {
        if (isHardcodedVisibleText(node.text)) {
          push(file, lineOf(node), "text", node.text.replace(/\s+/g, " ").trim())
        }
      } else if (ts.isJsxAttribute(node) && node.initializer) {
        const name = node.name.getText(sourceFile)
        if (TEXT_ATTRS.has(name)) {
          const initializer = node.initializer
          const literal = ts.isStringLiteral(initializer)
            ? initializer
            : ts.isJsxExpression(initializer) &&
                initializer.expression &&
                ts.isStringLiteral(initializer.expression)
              ? initializer.expression
              : undefined
          if (literal && isHardcodedVisibleText(literal.text)) {
            push(file, lineOf(literal), `attr:${name}`, literal.text.trim())
          }
        }
      } else if (
        ts.isJsxExpression(node) &&
        node.expression &&
        (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
      ) {
        // JSX 子节点表达式中「会被渲染出来」的字面量（三元/逻辑表达式分支），
        // 不进入比较运算、函数体与模板插值（插值多为 i18n key）。
        const walkDisplay = (expr: ts.Node) => {
          if (
            ts.isStringLiteral(expr) ||
            ts.isNoSubstitutionTemplateLiteral(expr)
          ) {
            if (isHardcodedVisibleText(expr.text)) {
              push(file, lineOf(expr), "expr-text", expr.text.trim())
            }
          } else if (ts.isParenthesizedExpression(expr)) {
            walkDisplay(expr.expression)
          } else if (ts.isConditionalExpression(expr)) {
            walkDisplay(expr.whenTrue)
            walkDisplay(expr.whenFalse)
          } else if (
            ts.isBinaryExpression(expr) &&
            [
              ts.SyntaxKind.QuestionQuestionToken,
              ts.SyntaxKind.BarBarToken,
              ts.SyntaxKind.AmpersandAmpersandToken,
            ].includes(expr.operatorToken.kind)
          ) {
            walkDisplay(expr.left)
            walkDisplay(expr.right)
          }
        }
        walkDisplay(node.expression)
      } else if (ts.isNewExpression(node)) {
        if (
          node.expression &&
          ts.isIdentifier(node.expression) &&
          ERROR_CALLEES.has(node.expression.text)
        ) {
          visitStringArg(node.arguments?.[0], "error-message")
        }
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression
        if (ts.isPropertyAccessExpression(callee)) {
          const root = rootIdentifier(callee.expression)
          const method = callee.name.text
          if (root && NOTIFY_OBJECTS.has(root) && NOTIFY_METHODS.has(method)) {
            visitStringArg(node.arguments[0], "notify")
          }
        } else if (
          ts.isIdentifier(callee) &&
          ERROR_CALLEES.has(callee.text) &&
          callee.text !== "Error"
        ) {
          visitStringArg(node.arguments[0], "dialog")
        }
      } else if (ts.isThrowStatement(node)) {
        visitStringArg(node.expression, "error-message")
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  }

  return findings.sort(
    (a, b) =>
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.kind.localeCompare(b.kind) ||
      a.text.localeCompare(b.text),
  )
}

// ---------------------------------------------------------------------------
// zh-CN 文案残留英文
// ---------------------------------------------------------------------------

// 去掉 URL、占位符、文件名等不含自然语言的片段，再判断是否残留英文单词
const stripNonProse = (value: string): string =>
  value
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\{\{[^}]*\}\}/g, " ")
    .replace(/\{[a-zA-Z]+\}/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/[\w./-]*[./][\w./-]+/g, " ")
    .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, " ")

const zhEnglishWords = (value: string): string[] =>
  Array.from(new Set(latinWords(stripNonProse(value)))).filter(
    (word) =>
      word.length >= 2 &&
      !PROPER_NOUNS.has(word) &&
      !ZH_TECH_NOUNS.has(word) &&
      !isFormatToken(word),
  )

// ---------------------------------------------------------------------------
// 分析
// ---------------------------------------------------------------------------

interface NamespaceStat {
  root: string
  zhLeaves: number
  enLeaves: number
  staticHits: number
  dynamicHits: number
  fallbackHits: number
  deadZh: number
  deadEn: number
  orphans: number
}

interface Analysis {
  files: string[]
  dicts: Record<Lang, Dict>
  metadataKeys: string[]
  dynamicMap: Map<string, PatternRef[]>
  unbounded: PatternRef[]
  unresolved: RefSite[]
  nonKeyStatics: RefSite[]
  literalMap: Map<string, LiteralSite[]>
  missing: Map<Lang, StaticRef[]>
  dead: Map<Lang, string[]>
  dynamicKeys: Map<Lang, string[]>
  fallbackOnly: Map<Lang, string[]>
  orphans: { zhOnly: string[]; enOnly: string[] }
  unreferenced: NamespaceStat[]
  zhEnglish: string[]
  hardcoded: HardcodedFinding[]
}

const rootOf = (key: string): string => key.split(".")[0] ?? key

interface Options {
  keys: boolean
  hardcoded: boolean
  dead: boolean
  strict: boolean
  langs: Lang[]
}

async function analyze(options: Options): Promise<Analysis> {
  const files = walkSourceFiles(resolve(ROOT, "src"))
    .map((path) => relativePath(path))
    .sort()
  const dicts = {} as Record<Lang, Dict>
  for (const lang of LANGS) dicts[lang] = await loadDictionary(lang)
  const metadataKeys = [...dicts["zh-CN"].leaves.keys()]
    .filter((key) => !key.includes("."))
    .sort()

  const collector: RefCollector = {
    staticRefs: [],
    patterns: [],
    unbounded: [],
    unresolved: [],
    nonKeyStatics: [],
  }
  if (options.keys || options.hardcoded || options.dead) {
    for (const file of files) scanKeyRefs(resolve(ROOT, file), collector)
  }

  const unionKeys = new Set<string>()
  for (const lang of LANGS) {
    for (const key of dicts[lang].leaves.keys()) unionKeys.add(key)
  }

  // 键载体（包装函数 / JSX 属性 / 对象属性）只是「防误报」的补充来源：
  // 只保留能对上词典的形态，避免把后端 API 里的 { title: name } 之类误当 key 形态。
  const isCarrierOrigin = (origin: string): boolean =>
    origin.startsWith("call:") ||
    origin.startsWith("jsx-attr:") ||
    origin.startsWith("property:")
  const isKeyPrefix = (prefix: string): boolean => {
    for (const key of unionKeys) if (key.startsWith(prefix)) return true
    return false
  }
  const staticRefs = collector.staticRefs.filter(
    (ref) => !isCarrierOrigin(ref.origin) || unionKeys.has(ref.key),
  )
  const patterns = collector.patterns.filter(
    (pattern) => !isCarrierOrigin(pattern.origin) || isKeyPrefix(pattern.prefix),
  )
  const unbounded = collector.unbounded.filter(
    (pattern) => !isCarrierOrigin(pattern.origin),
  )

  const staticMap = new Map<string, StaticRef[]>()
  for (const ref of staticRefs) {
    const list = staticMap.get(ref.key) ?? []
    list.push(ref)
    staticMap.set(ref.key, list)
  }

  const dynamicMap = new Map<string, PatternRef[]>()
  for (const pattern of patterns) {
    for (const key of unionKeys) {
      if (!pattern.regex.test(key)) continue
      const list = dynamicMap.get(key) ?? []
      list.push(pattern)
      dynamicMap.set(key, list)
      pattern.hits++
    }
  }

  const literalMap = new Map<string, LiteralSite[]>()
  if (options.dead) {
    for (const file of files) {
      scanLiterals(resolve(ROOT, file), unionKeys, literalMap)
    }
  }

  const dead = new Map<Lang, string[]>()
  const dynamicKeys = new Map<Lang, string[]>()
  const fallbackOnly = new Map<Lang, string[]>()
  const missing = new Map<Lang, StaticRef[]>()

  for (const lang of LANGS) {
    const dict = dicts[lang]
    const deadKeys: string[] = []
    const dynamicList: string[] = []
    const fallbackList: string[] = []
    if (options.dead) {
      for (const key of [...dict.leaves.keys()].sort()) {
        // 单段 key（index.json 的 lang）是语言元数据，单独列出，不参与任何分类
        if (!key.includes(".")) continue
        if (literalMap.has(key)) {
          // 字面量精确命中：如果同时还被 t() 完整 key / 模板命中，就不算「仅兜底」
          if (!staticMap.has(key) && !dynamicMap.has(key)) fallbackList.push(key)
          continue
        }
        if (staticMap.has(key)) continue
        if (dynamicMap.has(key)) {
          dynamicList.push(key)
          continue
        }
        deadKeys.push(key)
      }
    }
    dead.set(lang, deadKeys)
    dynamicKeys.set(lang, dynamicList)
    fallbackOnly.set(lang, fallbackList)
    missing.set(
      lang,
      staticRefs
        .filter((ref) => ref.origin === "t-arg" && !isTranslated(dict, ref.key))
        .sort(
          (a, b) =>
            a.file.localeCompare(b.file) ||
            a.line - b.line ||
            a.key.localeCompare(b.key),
        ),
    )
  }

  const zhKeys = new Set(dicts["zh-CN"].leaves.keys())
  const enKeys = new Set(dicts["en"].leaves.keys())
  const orphans = {
    zhOnly: [...zhKeys].filter((key) => !enKeys.has(key)).sort(),
    enOnly: [...enKeys].filter((key) => !zhKeys.has(key)).sort(),
  }

  // 单段根（index.json 的 lang）是语言元数据，不是命名空间，排除出命名空间统计
  const metadataRoots = new Set<string>()
  for (const lang of LANGS) {
    for (const name of dicts[lang].roots.keys()) {
      if (!name.includes(".") && dicts[lang].leaves.has(name)) metadataRoots.add(name)
    }
  }
  const roots = new Set<string>(
    [...dicts["zh-CN"].roots.keys(), ...dicts["en"].roots.keys()].filter(
      (name) => !metadataRoots.has(name),
    ),
  )
  const deadZhSet = new Set(dead.get("zh-CN"))
  const deadEnSet = new Set(dead.get("en"))
  const orphanSet = new Set([...orphans.zhOnly, ...orphans.enOnly])
  const fallbackOnlySet = new Set<string>()
  for (const lang of LANGS) {
    for (const key of fallbackOnly.get(lang) ?? []) fallbackOnlySet.add(key)
  }
  const staticSet = new Set(staticMap.keys())
  const dynamicSet = new Set(dynamicMap.keys())

  const namespaceStats: NamespaceStat[] = [...roots].sort().map((name) => ({
    root: name,
    zhLeaves: dicts["zh-CN"].roots.get(name) ?? 0,
    enLeaves: dicts["en"].roots.get(name) ?? 0,
    staticHits: [...staticSet].filter((key) => rootOf(key) === name).length,
    dynamicHits: [...dynamicSet].filter((key) => rootOf(key) === name).length,
    fallbackHits: [...fallbackOnlySet].filter((key) => rootOf(key) === name)
      .length,
    deadZh: [...deadZhSet].filter((key) => rootOf(key) === name).length,
    deadEn: [...deadEnSet].filter((key) => rootOf(key) === name).length,
    orphans: [...orphanSet].filter((key) => rootOf(key) === name).length,
  }))

  const unreferenced = namespaceStats.filter(
    (stat) => stat.staticHits + stat.dynamicHits + stat.fallbackHits === 0,
  )

  // zh 残留英文：只看界面目录里「明确写出」的 key（动态前缀展开的 key 由死键检查覆盖）
  const zhEnglish: string[] = []
  if (options.hardcoded && options.langs.includes("zh-CN")) {
    const dict = dicts["zh-CN"]
    const uiKeys = new Set(
      staticRefs
        .filter(
          (ref) =>
            ref.origin === "t-arg" && ref.direct && isUiFile(ref.file),
        )
        .map((ref) => ref.key),
    )
    for (const key of [...uiKeys].sort()) {
      const value = dict.leaves.get(key)
      if (typeof value !== "string") continue
      const words = zhEnglishWords(value)
      if (words.length > 0) zhEnglish.push(`${key} → ${words.join(", ")}：${value}`)
    }
  }

  const hardcoded =
    options.hardcoded && options.langs.length > 0
      ? collectHardcodedFindings(files.filter(isUiFile))
      : []

  return {
    files,
    dicts,
    metadataKeys,
    dynamicMap,
    unbounded,
    unresolved: collector.unresolved,
    nonKeyStatics: collector.nonKeyStatics,
    literalMap,
    missing,
    dead,
    dynamicKeys,
    fallbackOnly,
    orphans,
    unreferenced,
    zhEnglish,
    hardcoded,
  }
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

interface CheckRow {
  label: string
  count: string
  status: "ok" | "FAIL" | "info" | "skip"
  note: string
}

const siteLine = (site: RefSite): string =>
  `${site.file}:${site.line}  ${site.origin}  ${site.expr}`

const printDetails = (title: string, items: string[]): void => {
  if (items.length === 0) {
    console.log(`\n${title}：0 条`)
    return
  }
  console.log(`\n${title}：${items.length} 条`)
  for (const item of items.slice(0, DETAIL_LIMIT)) console.log(`  ${item}`)
  if (items.length > DETAIL_LIMIT) {
    console.log(`  … 另有 ${items.length - DETAIL_LIMIT} 条未列出`)
  }
}

const buildRows = (analysis: Analysis, options: Options): CheckRow[] => {
  const rows: CheckRow[] = []

  if (options.keys) {
    for (const lang of options.langs) {
      const sites = analysis.missing.get(lang) ?? []
      const unique = new Set(sites.map((site) => site.key)).size
      rows.push({
        label: `key 缺失 (${lang})`,
        count: String(sites.length),
        status: sites.length > 0 ? "FAIL" : "ok",
        note: `${unique} 个 key / ${sites.length} 处引用`,
      })
    }
  } else {
    rows.push({
      label: "key 缺失",
      count: "-",
      status: "skip",
      note: "已跳过 (--no-keys)",
    })
  }

  if (options.hardcoded) {
    if (options.langs.includes("zh-CN")) {
      rows.push({
        label: "zh-CN 文案残留英文单词",
        count: String(analysis.zhEnglish.length),
        status: analysis.zhEnglish.length > 0 ? "FAIL" : "ok",
        note: "界面目录内明确写出的 key",
      })
    } else {
      rows.push({
        label: "zh-CN 文案残留英文单词",
        count: "-",
        status: "skip",
        note: `已跳过 (--lang=${options.langs.join(",")})`,
      })
    }
    rows.push({
      label: "JSX/属性硬编码可见英文",
      count: String(analysis.hardcoded.length),
      status: analysis.hardcoded.length > 0 ? "FAIL" : "ok",
      note: `扫描 ${UI_DIRS.join(" + ")}`,
    })
  } else {
    rows.push({
      label: "中文残留英文 / 硬编码可见英文",
      count: "-",
      status: "skip",
      note: "已跳过 (--no-hardcoded)",
    })
  }

  if (options.dead) {
    const deadZh = analysis.dead.get("zh-CN") ?? []
    const deadEn = analysis.dead.get("en") ?? []
    const deadTotal = new Set([...deadZh, ...deadEn]).size
    const dynZh = analysis.dynamicKeys.get("zh-CN") ?? []
    const dynEn = analysis.dynamicKeys.get("en") ?? []
    const orphanTotal = analysis.orphans.zhOnly.length + analysis.orphans.enOnly.length
    const fallbackTotal = new Set(
      [...(analysis.fallbackOnly.get("zh-CN") ?? []), ...(analysis.fallbackOnly.get("en") ?? [])],
    ).size
    rows.push({
      label: "死键 (zh-CN / en)",
      count: `${deadZh.length} / ${deadEn.length}`,
      status: deadTotal > 0 ? "FAIL" : "ok",
      note: `去重合计 ${deadTotal}`,
    })
    rows.push({
      label: "孤儿键 (zh-only / en-only)",
      count: `${analysis.orphans.zhOnly.length} / ${analysis.orphans.enOnly.length}`,
      status: orphanTotal > 0 ? "FAIL" : "ok",
      note: `合计 ${orphanTotal}`,
    })
    rows.push({
      label: "动态键 (zh-CN / en)",
      count: `${dynZh.length} / ${dynEn.length}`,
      status: "info",
      note: "仅模板前缀命中，仅统计不计失败",
    })
    if (options.strict) {
      rows.push({
        label: "未引用顶层命名空间 (--strict)",
        count: String(analysis.unreferenced.length),
        status: analysis.unreferenced.length > 0 ? "FAIL" : "ok",
        note: "严格模式计为失败",
      })
      rows.push({
        label: "仅兜底命中 key (--strict)",
        count: String(fallbackTotal),
        status: fallbackTotal > 0 ? "FAIL" : "ok",
        note: "严格模式计为失败",
      })
    } else {
      rows.push({
        label: "未引用命名空间 / 仅兜底命中 (--strict)",
        count: `${analysis.unreferenced.length} / ${fallbackTotal}`,
        status: "info",
        note: "默认仅提示，加 --strict 计为失败",
      })
    }
  } else {
    rows.push({
      label: "死键 / 孤儿键 / 动态键",
      count: "-",
      status: "skip",
      note: "已跳过 (--no-dead)",
    })
  }

  return rows
}

const printSummary = (rows: CheckRow[]): number => {
  console.log("\n== 汇总 ==")
  console.log(
    `${pad("检查项", 40)}${pad("计数", 14)}${pad("状态", 8)}说明`,
  )
  let failures = 0
  for (const row of rows) {
    if (row.status === "FAIL") failures++
    console.log(
      `${pad(row.label, 40)}${pad(row.count, 14)}${pad(row.status, 8)}${row.note}`,
    )
  }
  return failures
}

const printReference = (analysis: Analysis): void => {
  printDetails(
    "[参考] 元数据 key（单段，非界面文案，不计入死键）",
    analysis.metadataKeys,
  )
  printDetails(
    "[参考] 无法静态解析的 t() 实参（不参与失败判定）",
    analysis.unresolved.map((site) => siteLine(site)),
  )
  printDetails(
    "[参考] 无法锚定的模板（首个静态段为空，不参与命中判定）",
    analysis.unbounded.map(
      (pattern) => `${siteLine(pattern)}  → ${pattern.source}`,
    ),
  )
  if (analysis.nonKeyStatics.length > 0) {
    printDetails(
      "[参考] 静态但不是 key 形态的 t() 实参",
      analysis.nonKeyStatics.map((site) => siteLine(site)),
    )
  }
  printDetails(
    "[参考] 动态 / 静态混用命名空间自检（这些前缀下不允许死键）",
    SELF_CHECK_PREFIXES.map((prefix) => {
      const keys = new Set([
        ...analysis.dicts["zh-CN"].leaves.keys(),
        ...analysis.dicts["en"].leaves.keys(),
      ])
      const inScope = [...keys].filter(
        (key) => key === prefix || key.startsWith(`${prefix}.`),
      )
      const dead = inScope.filter((key) =>
        [
          ...(analysis.dead.get("zh-CN") ?? []),
          ...(analysis.dead.get("en") ?? []),
        ].includes(key),
      )
      return `[selfcheck] ${prefix}.* keys=${inScope.length} dead=${dead.length}${
        dead.length === 0 ? " ✓" : ` ✗ ${dead.join(", ")}`
      }`
    }),
  )
}

const printAllDetails = (analysis: Analysis, options: Options): void => {
  console.log(`\n== 明细（每类最多 ${DETAIL_LIMIT} 条）==`)
  if (options.keys) {
    for (const lang of options.langs) {
      printDetails(
        `[key 缺失][${lang}]`,
        (analysis.missing.get(lang) ?? []).map(
          (site) => `${site.file}:${site.line} t("${site.key}")`,
        ),
      )
    }
  }
  if (options.hardcoded) {
    printDetails("[zh-CN 文案残留英文]", analysis.zhEnglish)
    printDetails(
      "[硬编码可见英文]",
      analysis.hardcoded.map(
        (item) => `${item.file}:${item.line} [${item.kind}] "${item.text}"`,
      ),
    )
  }
  if (options.dead) {
    for (const lang of LANGS) {
      printDetails(
        `[死键][${lang}]`,
        (analysis.dead.get(lang) ?? []).map((key) => `key=${key}`),
      )
    }
    printDetails("[孤儿键][zh-CN 有 en 无]", analysis.orphans.zhOnly)
    printDetails("[孤儿键][en 有 zh-CN 无]", analysis.orphans.enOnly)
    for (const lang of LANGS) {
      printDetails(
        `[动态键][${lang}]`,
        (analysis.dynamicKeys.get(lang) ?? []).map((key) => {
          const hits = analysis.dynamicMap.get(key) ?? []
          return `${key}  ← ${hits.map((hit) => hit.source).join(" | ")}`
        }),
      )
    }
    if (options.strict) {
      printDetails(
        "[未引用顶层命名空间]",
        analysis.unreferenced.map(
          (stat) =>
            `${stat.root} (zh ${stat.zhLeaves} / en ${stat.enLeaves})`,
        ),
      )
      printDetails(
        "[仅兜底命中 key]",
        [...new Set([
          ...(analysis.fallbackOnly.get("zh-CN") ?? []),
          ...(analysis.fallbackOnly.get("en") ?? []),
        ])].sort().map((key) => {
          const site = analysis.literalMap.get(key)?.[0]
          return site ? `${key}  ← ${siteLine(site)}` : key
        }),
      )
    }
  }
  printReference(analysis)
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const usage = `用法: npx tsx scripts/i18n-check.mts [选项]

选项:
  --no-keys         跳过「key 缺失」检查（zh-CN / en）
  --no-hardcoded    跳过「中文残留英文」与「硬编码可见英文」检查
  --no-dead         跳过「死键 / 孤儿键 / 动态键」检查
  --lang=zh-CN|en|both  指定 key 缺失与中文残留检查的语言（默认 both）
  --strict          严格模式：未引用顶层命名空间 / 仅兜底命中 key 也计为失败
  -h, --help        显示帮助

退出码: 任一启用检查失败 → 1；全部通过 → 0；参数错误 → 2`

const parseArgs = (argv: string[]): Options => {
  const options: Options = {
    keys: true,
    hardcoded: true,
    dead: true,
    strict: false,
    langs: [...LANGS],
  }
  let langValue = "both"
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "-h" || arg === "--help") {
      console.log(usage)
      process.exit(0)
    } else if (arg === "--no-keys") {
      options.keys = false
    } else if (arg === "--no-hardcoded") {
      options.hardcoded = false
    } else if (arg === "--no-dead") {
      options.dead = false
    } else if (arg === "--strict") {
      options.strict = true
    } else if (arg.startsWith("--lang=")) {
      langValue = arg.slice("--lang=".length)
    } else if (arg === "--lang") {
      langValue = argv[++i] ?? ""
    } else {
      console.error(`未知参数: ${arg}\n\n${usage}`)
      process.exit(2)
    }
  }

  const langs: Lang[] =
    langValue === "both"
      ? [...LANGS]
      : langValue === "zh-CN" || langValue === "en"
        ? [langValue]
        : []
  if (langs.length === 0) {
    console.error(`无效的 --lang 值: ${langValue}（允许 zh-CN、en、both）`)
    process.exit(2)
  }
  options.langs = langs
  return options
}

const main = async (): Promise<void> => {
  const options = parseArgs(process.argv.slice(2))
  const analysis = await analyze(options)

  console.log("NextList i18n 统一检查")
  console.log(
    `  源码文件: ${analysis.files.length}  ` +
      `词典叶子: zh-CN ${analysis.dicts["zh-CN"].leaves.size} / en ${
        analysis.dicts["en"].leaves.size
      }`,
  )
  console.log(
    `  启用检查: ${[
      options.keys ? "keys" : "",
      options.hardcoded ? "hardcoded" : "",
      options.dead ? "dead" : "",
    ]
      .filter(Boolean)
      .join(" + ")}  语言: ${options.langs.join(",")}${
      options.strict ? "  模式: strict" : ""
    }`,
  )

  const rows = buildRows(analysis, options)
  printAllDetails(analysis, options)
  const failures = printSummary(rows)

  if (failures > 0) {
    console.log(`\n结果: FAIL（${failures} 项失败，退出码 1）`)
    process.exitCode = 1
  } else {
    console.log("\n结果: PASS（退出码 0）")
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(2)
})
