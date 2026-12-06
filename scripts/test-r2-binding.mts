import test from "node:test"
import assert from "node:assert/strict"
const { R2BindingDriver } = await import("../src/backend/drivers/r2_binding/driver")
const { setEnvCtx } = await import("../src/backend/internal/model/db")

class FakeBucket {
  objects = new Map<string, { body: Uint8Array; uploaded: Date; httpMetadata?: any }>()
  async put(key: string, body: any, opts?: any) {
    this.objects.set(key, {
      body: typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body as any),
      uploaded: new Date(),
      httpMetadata: opts?.httpMetadata,
    })
  }
  async get(key: string, opts?: any) {
    const obj = this.objects.get(key)
    if (!obj) return null
    let body = obj.body
    let range: any = null
    if (opts?.range) {
      const { offset, length } = opts.range
      body = obj.body.slice(offset, offset + length)
      range = { offset, length }
    }
    return { body: new Response(body as any).body, size: obj.body.length, range, httpMetadata: obj.httpMetadata }
  }
  async head(key: string) {
    const obj = this.objects.get(key)
    return obj ? { size: obj.body.length, uploaded: obj.uploaded, httpMetadata: obj.httpMetadata } : null
  }
  async list(opts: any) {
    const prefix = opts.prefix || ""
    const objects: any[] = []
    const prefixes = new Set<string>()
    for (const [key, obj] of this.objects) {
      if (!key.startsWith(prefix)) continue
      const rest = key.slice(prefix.length)
      if (opts.delimiter === "/" && rest.includes("/")) {
        prefixes.add(prefix + rest.split("/")[0] + "/")
        continue
      }
      objects.push({ key, size: obj.body.length, uploaded: obj.uploaded })
    }
    return { objects, delimitedPrefixes: [...prefixes], truncated: false, cursor: undefined }
  }
  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key)
  }
}

test("R2 binding：put/list/get/getStream(Range)/mkdir/remove", async () => {
  const bucket = new FakeBucket()
  setEnvCtx({ FILE_STORE: bucket })
  const d = new R2BindingDriver({ binding: "FILE_STORE", prefix: "root" })

  await d.mkdir("/", "/docs")
  await d.put("/", "/docs/a.txt", Buffer.from("hello r2") as any)

  const list = await d.list("/", "/docs")
  assert.deepEqual(list.map((i) => i.name).sort(), ["a.txt"])

  const root = await d.list("/", "/")
  assert.equal(root.some((i) => i.is_dir && i.name === "docs"), true)

  const item = await d.get("/", "/docs/a.txt")
  assert.equal(item.size, 8)

  const full = await d.getStream("/", "/docs/a.txt")
  assert.equal(full!.status, 200)
  assert.equal(await (await full!.text()), "hello r2")

  const part = await d.getStream("/", "/docs/a.txt", "bytes=0-4")
  assert.equal(part!.status, 206)
  assert.equal(part!.headers.get("Content-Range"), "bytes 0-4/8")
  assert.equal(await (await part!.text()), "hello")

  await d.remove("/", "/docs", ["a.txt"])
  assert.equal(bucket.objects.has("root/docs/a.txt"), false)
  assert.equal(bucket.objects.has("root/docs/.r2keep"), true)

  await d.remove("/", "/", ["docs"])
  assert.equal(bucket.objects.has("root/docs/.r2keep"), false)
})
