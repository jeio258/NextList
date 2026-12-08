import test from "node:test"
import assert from "node:assert/strict"
import { Hono } from "hono"

import {
  DEFAULT_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  MAX_FILE_SIZE,
  MAX_STAGED_BYTES,
  MultipartError,
  completeMultipartUpload,
  getMultipartStatus,
  initMultipartUpload,
  putMultipartChunk,
  resetMultipartSessions,
} from "../src/backend/internal/upload/multipart"
import { fsRouter } from "../src/backend/server/fs"
import {
  getDb,
  resetDbState,
  saveDb,
  setEnvCtx,
} from "../src/backend/internal/model/db"
import { getDriver } from "../src/backend/internal/op/storage"

class FakeKV {
  map = new Map<string, string>()
  async get(key: string, _type?: any) {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  async put(key: string, value: string) {
    this.map.set(key, value)
  }
  async delete(key: string) {
    this.map.delete(key)
  }
}

class FakeBucket {
  objects = new Map<string, Uint8Array>()
  async put(key: string, body: any) {
    this.objects.set(
      key,
      typeof body === "string" ? new TextEncoder().encode(body) : new Uint8Array(body),
    )
  }
  async get(key: string) {
    const obj = this.objects.get(key)
    if (!obj) return null
    return { body: new Response(obj as any).body, size: obj.length }
  }
  async head(key: string) {
    const obj = this.objects.get(key)
    return obj ? { size: obj.length, uploaded: new Date() } : null
  }
  async list(opts: any) {
    const prefix = opts?.prefix || ""
    const objects = [...this.objects.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, size: value.length, uploaded: new Date() }))
    return { objects, delimitedPrefixes: [], truncated: false }
  }
  async delete(key: string | string[]) {
    for (const k of Array.isArray(key) ? key : [key]) this.objects.delete(k)
  }
}

const kv = new FakeKV()
const bucket = new FakeBucket()
const env: any = { NEXTLIST_KV: kv, FILE_STORE: bucket }

const app = new Hono()
app.route("/fs", fsRouter)

const JSON_HEADERS = { "Content-Type": "application/json" }
const url = (path: string) => `http://multipart.test${path}`
const req = (path: string, init?: RequestInit) => app.request(url(path), init, env)
const bodyOf = async (resp: Response) => (await resp.json()) as any

const content = Buffer.from("abcdefghij".repeat(100))
const CHUNK = 300
const TARGET = "/mnt/docs/big.bin"

test("multipart: 服务端 init/chunk/status/complete 全流程（内存驱动）", async () => {
  resetDbState()
  setEnvCtx(env)
  const db = await getDb(env)
  db.storages = [
    {
      id: 1,
      mount_path: "/mnt",
      driver: "R2Binding",
      disabled: false,
      addition: JSON.stringify({ binding: "FILE_STORE" }),
      modified: "t1",
    },
  ]
  await saveDb(db, env)
  resetMultipartSessions()

  const init = await bodyOf(
    await req("/fs/multipart/init", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        path: TARGET,
        size: content.length,
        chunk_size: CHUNK,
        file_name: "big.bin",
        overwrite: true,
      }),
    }),
  )
  assert.equal(init.code, 200)
  assert.equal(typeof init.data.upload_id, "string")
  assert.equal(init.data.chunk_count, 4)
  assert.deepEqual(init.data.received, [])
  assert.equal(init.data.mode, "staged")

  const uploadId = init.data.upload_id
  const status0 = await bodyOf(
    await req(`/fs/multipart/status?upload_id=${uploadId}`),
  )
  assert.equal(status0.code, 200)

  const chunkReq = (index: number, data: Uint8Array, pathHint = TARGET) =>
    req(`/fs/multipart/chunk?upload_id=${uploadId}&index=${index}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "File-Path": encodeURIComponent(pathHint),
      },
      body: data as any,
    })

  const sizeErr = await bodyOf(await chunkReq(0, new Uint8Array(CHUNK - 1)))
  assert.equal(sizeErr.code, 400)
  assert.equal(status0.data.received.length, 0)

  const mismatch = await bodyOf(
    await chunkReq(0, new Uint8Array(CHUNK), "/mnt/other.bin"),
  )
  assert.equal(mismatch.code, 403)

  const first = await bodyOf(await chunkReq(0, content.subarray(0, CHUNK)))
  assert.deepEqual(first.data.received, [0])
  assert.equal(first.data.received_bytes, CHUNK)

  const early = await bodyOf(
    await req("/fs/multipart/complete", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ upload_id: uploadId }),
    }),
  )
  assert.equal(early.code, 409)

  const status1 = await bodyOf(
    await req(`/fs/multipart/status?upload_id=${uploadId}`),
  )
  assert.deepEqual(status1.data.received, [0])

  for (let i = 1; i < 4; i++) {
    const sliced = content.subarray(i * CHUNK, Math.min(content.length, (i + 1) * CHUNK))
    const resp = await bodyOf(await chunkReq(i, sliced))
    assert.equal(resp.code, 200)
  }
  const statusAll = await bodyOf(
    await req(`/fs/multipart/status?upload_id=${uploadId}`),
  )
  assert.deepEqual(statusAll.data.received, [0, 1, 2, 3])
  assert.equal(statusAll.data.received_bytes, content.length)

  const done = await bodyOf(
    await req("/fs/multipart/complete", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ upload_id: uploadId }),
    }),
  )
  assert.equal(done.code, 200)
  assert.deepEqual(Buffer.from(bucket.objects.get("docs/big.bin")!), content)

  const after = await bodyOf(
    await req(`/fs/multipart/status?upload_id=${uploadId}`),
  )
  assert.equal(after.code, 404)
})

test("multipart: 重复 init 复用会话，断点续传跳过已收分片", async () => {
  resetMultipartSessions()
  const path = "/mnt/docs/resume.bin"
  const init1 = await bodyOf(
    await req("/fs/multipart/init", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ path, size: content.length, chunk_size: CHUNK }),
    }),
  )
  assert.equal(init1.code, 200)

  await req(
    `/fs/multipart/chunk?upload_id=${init1.data.upload_id}&index=2`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: content.subarray(2 * CHUNK, 3 * CHUNK) as any,
    },
  )

  const init2 = await bodyOf(
    await req("/fs/multipart/init", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ path, size: content.length, chunk_size: CHUNK }),
    }),
  )
  assert.equal(init2.code, 200)
  assert.equal(init2.data.upload_id, init1.data.upload_id)
  assert.deepEqual(init2.data.received, [2])
})

test("multipart: 参数与大小上限校验", async () => {
  resetMultipartSessions()
  const bad = async (payload: any) =>
    bodyOf(
      await req("/fs/multipart/init", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify(payload),
      }),
    )

  assert.equal((await bad({ path: TARGET, size: 0 })).code, 400)
  assert.equal((await bad({ path: TARGET, size: -1 })).code, 400)
  assert.equal((await bad({ path: TARGET, size: 1.5 })).code, 400)
  assert.equal(
    (await bad({ path: TARGET, size: 1, chunk_size: MAX_CHUNK_SIZE + 1 })).code,
    400,
  )
  assert.equal(
    (await bad({ path: TARGET, size: MAX_FILE_SIZE + 1 })).code,
    400,
  )
  assert.equal(
    (await bad({ path: TARGET, size: 1, chunk_size: 0 })).code,
    400,
  )
  assert.equal(
    (await bad({ path: "/etc/passwd", size: content.length })).code,
    404,
  )
  assert.equal(
    (await bad({ path: TARGET, size: MAX_STAGED_BYTES + 1 })).code,
    413,
  )
})

test("multipart: 会话绑定用户与目标路径，禁止跨用户", async () => {
  resetMultipartSessions()
  const owner = { id: 1, username: "alice" }
  const other = { id: 2, username: "bob" }
  const view = await initMultipartUpload({
    user: owner,
    path: "/mnt/docs/owned.bin",
    size: 10,
    chunkSize: 10,
  })
  await putMultipartChunk({
    user: owner,
    uploadId: view.upload_id,
    index: 0,
    data: new Uint8Array(10),
  })

  await assert.rejects(
    getMultipartStatus({ user: other, uploadId: view.upload_id }),
    (err: any) => err instanceof MultipartError && err.status === 403,
  )
  await assert.rejects(
    putMultipartChunk({
      user: other,
      uploadId: view.upload_id,
      index: 1,
      data: new Uint8Array(1),
    }),
    (err: any) => err instanceof MultipartError && err.status === 403,
  )
  await assert.rejects(
    completeMultipartUpload({ user: other, uploadId: view.upload_id }),
    (err: any) => err instanceof MultipartError && err.status === 403,
  )

  const resumed = await initMultipartUpload({
    user: owner,
    path: "/mnt/docs/owned.bin",
    size: 10,
    chunkSize: 10,
  })
  assert.deepEqual(resumed.received, [0])
  assert.equal(resumed.chunk_count, 1)
})

test("multipart: overwrite=false 时目标已存在则拒绝", async () => {
  resetMultipartSessions()
  bucket.objects.set("docs/existing.bin", new Uint8Array(10))
  const refused = await initMultipartUpload({
    user: { id: 3 },
    path: "/mnt/docs/existing.bin",
    size: 10,
    overwrite: false,
    chunkSize: 10,
  }).catch((err) => err)
  assert.equal(refused instanceof MultipartError, true)
  assert.equal(refused.status, 409)

  const allowed = await initMultipartUpload({
    user: { id: 3 },
    path: "/mnt/docs/existing.bin",
    size: 10,
    overwrite: true,
    chunkSize: 10,
  })
  assert.equal(allowed.upload_id.length > 0, true)
})

test("multipart: 原生 createMultipartUpload/uploadPart/completeUploadSession 分支", async () => {
  resetMultipartSessions()
  const storage = (await getDb(env)).storages[0]
  const driver: any = await getDriver("R2Binding", storage)
  const nativeParts = new Map<number, Uint8Array>()

  driver.createMultipartUpload = async () => ({ uploadId: "native-upload-1" })
  driver.uploadPart = async (_v: string, _p: string, part: any) => {
    nativeParts.set(part.partNumber, new Uint8Array(part.data))
    return { etag: `etag-${part.partNumber}` }
  }
  driver.completeUploadSession = async (
    _v: string,
    physical: string,
    session: any,
  ) => {
    const merged = session.parts.map((part: any) => {
      assert.equal(part.etag, `etag-${part.partNumber}`)
      return Buffer.from(nativeParts.get(part.partNumber)!)
    })
    await bucket.put(driver.key(physical), Buffer.concat(merged))
  }

  const path = "/mnt/docs/native.bin"
  const init = await initMultipartUpload({
    user: { id: 4 },
    path,
    size: content.length,
    chunkSize: CHUNK,
  })
  assert.equal(init.mode, "native")
  assert.equal(init.received.length, 0)

  for (let i = 0; i < 4; i++) {
    const sliced = content.subarray(i * CHUNK, Math.min(content.length, (i + 1) * CHUNK))
    const view = await putMultipartChunk({
      user: { id: 4 },
      uploadId: init.upload_id,
      index: i,
      data: new Uint8Array(sliced),
    })
    assert.deepEqual(view.received, [...Array(i + 1).keys()])
  }

  const done = await completeMultipartUpload({
    user: { id: 4 },
    uploadId: init.upload_id,
  })
  assert.equal(done.mode, "native")
  assert.deepEqual(Buffer.from(bucket.objects.get("docs/native.bin")!), content)
})

test("multipart: 默认分片大小在允许区间内", () => {
  assert.equal(DEFAULT_CHUNK_SIZE, 8 * 1024 * 1024)
  assert.equal(MAX_CHUNK_SIZE, 25 * 1024 * 1024)
  assert.equal(DEFAULT_CHUNK_SIZE <= MAX_CHUNK_SIZE, true)
})
