import { t } from "~/app/i18n"
import { r } from "~/utils"
import { SetUpload, Upload } from "./types"

const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024
const CONCURRENCY = 3

interface MultipartView {
  upload_id: string
  path: string
  size: number
  chunk_size: number
  chunk_count: number
  received: number[]
  received_bytes: number
  mode: "native" | "staged"
}

async function call<T>(p: Promise<unknown>): Promise<T> {
  const resp = (await p) as any
  if (!resp || resp.code !== 200)
    throw new Error(
      resp?.message || t("home.upload.error_multipart_init"),
    )
  return resp.data as T
}

export const ChunkedUpload: Upload = async (
  uploadPath: string,
  file: File,
  setUpload: SetUpload,
  _asTask = false,
  overwrite = false,
): Promise<undefined> => {
  setUpload("status", "uploading")

  const init = await call<MultipartView>(
    r.post("/fs/multipart/init", {
      path: uploadPath,
      size: file.size,
      chunk_size: DEFAULT_CHUNK_SIZE,
      file_name: file.name,
      overwrite,
    }),
  )

  // 先查状态再跳过已收分片，服务端 session 未过期时可断点续传。
  const status = await call<MultipartView>(
    r.get("/fs/multipart/status", {
      params: { upload_id: init.upload_id },
    }),
  )

  const chunkSize = status.chunk_size || init.chunk_size || DEFAULT_CHUNK_SIZE
  const chunkCount = status.chunk_count || Math.ceil(file.size / chunkSize)
  const received = new Set(status.received || [])
  const missing: number[] = []
  for (let i = 0; i < chunkCount; i++) if (!received.has(i)) missing.push(i)

  let baseBytes = status.received_bytes || 0
  const inflight = new Map<number, number>()
  let lastLoaded = baseBytes
  let lastTime = Date.now()

  const report = () => {
    let loaded = baseBytes
    for (const value of inflight.values()) loaded += value
    setUpload(
      "progress",
      Math.min(99, Math.floor((loaded / Math.max(1, file.size)) * 100)),
    )
    const now = Date.now()
    const duration = (now - lastTime) / 1000
    if (duration >= 0.5) {
      setUpload("speed", (loaded - lastLoaded) / duration)
      lastLoaded = loaded
      lastTime = now
    }
  }
  report()

  let failed = false
  let cursor = 0
  const uploadOne = async (index: number) => {
    const start = index * chunkSize
    const end = Math.min(file.size, start + chunkSize)
    const chunk = file.slice(start, end)
    const resp = (await r.put("/fs/multipart/chunk", chunk, {
      params: { upload_id: init.upload_id, index },
      headers: {
        "File-Path": encodeURIComponent(uploadPath),
        "Content-Type": "application/octet-stream",
      },
      onUploadProgress: (event: any) => {
        if (event.total) {
          inflight.set(index, event.loaded)
          report()
        }
      },
    } as any)) as any
    if (!resp || resp.code !== 200)
      throw new Error(
      resp?.message || t("home.upload.error_chunk_failed", { index }),
    )
    inflight.delete(index)
    baseBytes += end - start
    report()
  }

  const worker = async () => {
    while (!failed) {
      const next = cursor++
      if (next >= missing.length) return
      try {
        await uploadOne(missing[next])
      } catch (err) {
        failed = true
        throw err
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, missing.length) }, worker),
  )

  setUpload("status", "backending")
  await call(
    r.post("/fs/multipart/complete", { upload_id: init.upload_id }),
  )
  setUpload("progress", 100)
  return undefined
}
