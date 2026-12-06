/**
 * Cloudflare R2 —— 绑定式驱动（与 FileCodeBox-worker 同一种用法）。
 *
 * 与 S3 驱动的区别：
 *   - 不使用 AccessKey / endpoint，不走公网；直接读 `env.<binding>`（R2 binding）；
 *   - 下载不是 302 到预签名 URL，而是由 Worker 把 R2ObjectBody 直接吐给客户端
 *     （`getStream`），因此不需要 R2 的 S3 API 凭据。
 *
 * addition:
 *   binding  绑定的变量名（wrangler.toml 里 `[[r2_buckets]] binding = "..."`）
 *   prefix   可选：桶内前缀目录
 */
import { calcFileType, type FileItem, type StorageDriver } from "../../internal/driver/base"
import { getEnvCtx } from "../../internal/model/db"

const MARKER = ".r2keep"

function joinKey(prefix: string, physical: string): string {
  const parts = [prefix, physical]
    .map((p) => String(p || "").replace(/\\/g, "/"))
    .flatMap((p) => p.split("/"))
    .filter((p) => p && p !== ".")
  return parts.join("/")
}

function parseRange(
  header: string | undefined,
  size: number,
): { offset: number; length: number } | null {
  if (!header) return null
  const m = /^bytes=(\d+)-(\d*)$/.exec(header.trim())
  if (!m) return null
  const start = Number(m[1])
  const end = m[2] ? Number(m[2]) : size - 1
  if (!Number.isFinite(start) || start >= size) return null
  return { offset: start, length: Math.min(end, size - 1) - start + 1 }
}

export class R2BindingDriver implements StorageDriver {
  private addition: any

  constructor(addition: any) {
    this.addition = addition || {}
  }

  private bucket(): any {
    const name = String(this.addition.binding || "").trim()
    if (!name) throw new Error("R2 binding name is required")
    const env: any = getEnvCtx() || {}
    const bucket = env[name]
    if (!bucket || typeof bucket.get !== "function") {
      throw new Error(`R2 binding "${name}" is not configured on this Worker`)
    }
    return bucket
  }

  private key(physicalPath: string): string {
    return joinKey(String(this.addition.prefix || ""), physicalPath)
  }

  private prefixOf(physicalPath: string): string {
    const key = this.key(physicalPath)
    if (!key) return ""
    return key.endsWith("/") ? key : `${key}/`
  }

  private toItem(name: string, size: number, uploaded?: Date): FileItem {
    const modified =
      uploaded instanceof Date && !Number.isNaN(uploaded.getTime())
        ? uploaded.toISOString()
        : new Date(0).toISOString()
    return {
      name,
      size,
      is_dir: false,
      modified,
      sign: "",
      type: calcFileType(name, false),
    }
  }

  async list(_virtualPath: string, physicalPath: string): Promise<FileItem[]> {
    const bucket = this.bucket()
    const prefix = this.prefixOf(physicalPath)
    const items: FileItem[] = []
    let cursor: string | undefined
    do {
      const result = await bucket.list({ prefix, delimiter: "/", cursor })
      for (const dir of result.delimitedPrefixes || []) {
        const name = String(dir).slice(prefix.length).replace(/\/$/, "")
        if (!name) continue
        items.push({
          name,
          size: 0,
          is_dir: true,
          modified: new Date(0).toISOString(),
          sign: "",
          type: 1,
        })
      }
      for (const obj of result.objects || []) {
        const name = String(obj.key).slice(prefix.length)
        if (!name || name === MARKER || name.endsWith(`/${MARKER}`)) continue
        items.push(this.toItem(name, obj.size || 0, obj.uploaded))
      }
      cursor = result.truncated ? result.cursor : undefined
    } while (cursor)
    return items
  }

  async get(_virtualPath: string, physicalPath: string): Promise<FileItem> {
    const bucket = this.bucket()
    const key = this.key(physicalPath)
    // 空 key（桶根）不能 head，直接按目录返回
    if (!key) {
      return {
        name: "/",
        size: 0,
        is_dir: true,
        modified: new Date(0).toISOString(),
        sign: "",
        type: calcFileType("/", true),
      }
    }
    const head = await bucket.head(key)
    if (head) {
      const name = key.split("/").pop() || key
      return this.toItem(name, head.size || 0, head.uploaded)
    }
    // R2 没有真实目录：对象不存在但前缀下有内容时，它就是一个目录。
    // 之前这里直接抛 "object not found"，导致刷新目录页（前端会重新 /fs/get）报错。
    const prefix = key ? `${key}/` : ""
    const listed = await bucket.list({ prefix, limit: 1 })
    if ((listed.objects || []).length > 0 || (listed.delimitedPrefixes || []).length > 0) {
      return {
        name: key.split("/").pop() || "/",
        size: 0,
        is_dir: true,
        modified: new Date(0).toISOString(),
        sign: "",
        type: 1,
      }
    }
    throw Error("object not found")
  }

  /** 直接回给客户端（raw.ts 会原样返回该 Response），支持 Range */
  async getStream(
    _virtualPath: string,
    physicalPath: string,
    rangeHeader?: string,
  ): Promise<Response | null> {
    const bucket = this.bucket()
    const key = this.key(physicalPath)
    const head = await bucket.head(key)
    if (!head) return null
    const size = Number(head.size) || 0
    const range = parseRange(rangeHeader, size)
    const obj = await bucket.get(key, range ? { range } : undefined)
    if (!obj || !obj.body) return null

    const headers = new Headers({
      "Content-Type":
        head.httpMetadata?.contentType || "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(
        key.split("/").pop() || key,
      )}`,
    })
    if (head.httpMetadata?.contentLanguage)
      headers.set("Content-Language", head.httpMetadata.contentLanguage)
    if (range && obj.range) {
      const offset = Number(obj.range.offset ?? range.offset)
      const length = Number(obj.range.length ?? range.length)
      headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${size}`)
      headers.set("Content-Length", String(length))
      return new Response(obj.body, { status: 206, headers })
    }
    headers.set("Content-Length", String(size))
    return new Response(obj.body, { status: 200, headers })
  }

  async mkdir(_virtualPath: string, physicalPath: string): Promise<void> {
    const bucket = this.bucket()
    await bucket.put(`${this.key(physicalPath)}/${MARKER}`, new Uint8Array(0))
  }

  async put(
    _virtualPath: string,
    physicalPath: string,
    content: Buffer,
  ): Promise<void> {
    const bucket = this.bucket()
    await bucket.put(this.key(physicalPath), content)
  }

  private isDirectoryPath(items: FileItem[], name: string): boolean {
    return items.some((i) => i.is_dir && i.name === name)
  }

  private async removeKey(bucket: any, key: string): Promise<void> {
    let cursor: string | undefined
    const keys: string[] = []
    do {
      const listed = await bucket.list({ prefix: `${key}/`, cursor })
      for (const obj of listed.objects || []) keys.push(obj.key)
      cursor = listed.truncated ? listed.cursor : undefined
    } while (cursor)
    keys.push(key)
    for (let i = 0; i < keys.length; i += 100) {
      await bucket.delete(keys.slice(i, i + 100))
    }
  }

  async remove(
    _virtualPath: string,
    physicalPath: string,
    names: string[],
  ): Promise<void> {
    const bucket = this.bucket()
    const existing = await this.list(_virtualPath, physicalPath)
    for (const name of names) {
      const key = this.key(`${physicalPath}/${name}`)
      if (this.isDirectoryPath(existing, name)) {
        await this.removeKey(bucket, key)
      } else {
        await bucket.delete(key)
      }
    }
  }

  private async copyKey(bucket: any, src: string, dst: string): Promise<void> {
    const obj = await bucket.get(src)
    if (!obj || !obj.body) throw Error(`source object missing: ${src}`)
    await bucket.put(dst, obj.body, {
      httpMetadata: obj.httpMetadata,
      customMetadata: obj.customMetadata,
    })
  }

  private async copyTree(bucket: any, srcKey: string, dstKey: string): Promise<void> {
    await this.copyKey(bucket, srcKey, dstKey)
    let cursor: string | undefined
    do {
      const listed = await bucket.list({ prefix: `${srcKey}/`, cursor })
      for (const obj of listed.objects || []) {
        await this.copyKey(
          bucket,
          String(obj.key),
          dstKey + String(obj.key).slice(srcKey.length),
        )
      }
      cursor = listed.truncated ? listed.cursor : undefined
    } while (cursor)
  }

  async rename(
    _virtualPath: string,
    physicalPath: string,
    newName: string,
  ): Promise<void> {
    const bucket = this.bucket()
    const src = this.key(physicalPath)
    const dst = this.key(`${physicalPath}/${newName}`)
    const existing = await bucket.head(src)
    if (existing) {
      await this.copyKey(bucket, src, dst)
      await bucket.delete(src)
      return
    }
    await this.copyTree(bucket, src, dst)
    await this.removeKey(bucket, src)
  }

  async move(
    srcDir: string,
    dstDir: string,
    names: string[],
    srcPhysical: string,
    dstPhysical: string,
  ): Promise<void> {
    const bucket = this.bucket()
    const existing = await this.list(srcDir, srcPhysical)
    for (const name of names) {
      const src = this.key(`${srcPhysical}/${name}`)
      const dst = this.key(`${dstPhysical}/${name}`)
      if (this.isDirectoryPath(existing, name)) {
        await this.copyTree(bucket, src, dst)
        await this.removeKey(bucket, src)
      } else {
        await this.copyKey(bucket, src, dst)
        await bucket.delete(src)
      }
    }
  }

  async copy(
    srcDir: string,
    _dstDir: string,
    names: string[],
    srcPhysical: string,
    dstPhysical: string,
  ): Promise<void> {
    const bucket = this.bucket()
    const existing = await this.list(srcDir, srcPhysical)
    for (const name of names) {
      const src = this.key(`${srcPhysical}/${name}`)
      const dst = this.key(`${dstPhysical}/${name}`)
      if (this.isDirectoryPath(existing, name)) {
        await this.copyTree(bucket, src, dst)
      } else {
        await this.copyKey(bucket, src, dst)
      }
    }
  }
}
