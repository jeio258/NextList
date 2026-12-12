import { resolvePath } from "../model/db"
import { flushPendingDriverState, getDriver, getItem } from "../op/storage"
import type { StorageDriver } from "../driver/base"

export const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024
export const MAX_CHUNK_SIZE = 25 * 1024 * 1024
export const MAX_FILE_SIZE = 1024 * 1024 * 1024 * 1024
/** 退化模式把分片暂存在 Worker 进程内存里，受 Worker 内存上限约束。 */
export const MAX_STAGED_BYTES = 256 * 1024 * 1024
const MAX_STAGED_BYTES_TOTAL = 2 * MAX_STAGED_BYTES
const MAX_SESSIONS = 200
const MAX_PARTS = 10000
const SESSION_TTL_MS = 6 * 60 * 60 * 1000

export class MultipartError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = "MultipartError"
    this.status = status
  }
}

/**
 * 原生分片直传驱动契约（当前仅 R2Binding 族驱动可能实现）：
 *   createMultipartUpload(virtualPath, physicalPath, { size, chunkSize, fileName }) -> uploadId | { uploadId }
 *   uploadPart(virtualPath, physicalPath, { uploadId, partNumber, index, size, data }) -> etag | { etag }
 *   completeUploadSession(virtualPath, physicalPath, { uploadId, size, parts }) -> void
 * 三个方法缺一不可；缺任一个则整条会话退化为内存暂存 + 合并后 driver.put。
 */
type NativeMultipartDriver = StorageDriver & {
  createMultipartUpload: (...args: any[]) => Promise<any>
  uploadPart: (...args: any[]) => Promise<any>
  completeUploadSession: (...args: any[]) => Promise<any>
}

type MultipartMode = "native" | "staged"

interface MultipartSession {
  id: string
  userId: string
  path: string
  cleanPath: string
  physical: string
  storage: any
  driver: StorageDriver
  size: number
  chunkSize: number
  fileName: string
  overwrite: boolean
  mode: MultipartMode
  nativeUploadId: string | null
  received: Map<number, number>
  parts: Map<number, string>
  staged: Map<number, Uint8Array>
  created_at: number
  updated_at: number
}

export interface MultipartUser {
  id?: number | string
  username?: string
}

export interface MultipartInitOptions {
  user: MultipartUser | null
  path: string
  size: number
  chunkSize?: number
  fileName?: string
  overwrite?: boolean
}

export interface MultipartChunkOptions {
  user: MultipartUser | null
  uploadId: string
  index: number
  data: Uint8Array
  pathHint?: string
}

export interface MultipartStatusOptions {
  user: MultipartUser | null
  uploadId: string
}

export interface MultipartSessionView {
  upload_id: string
  path: string
  file_name: string
  size: number
  chunk_size: number
  chunk_count: number
  received: number[]
  received_bytes: number
  mode: MultipartMode
}

// 会话只存在于当前 Worker 实例内：多实例/重启后无法续传，前端需从 init 重新开始。
const sessions = new Map<string, MultipartSession>()
let stagedBytes = 0

export function multipartUserKey(user: MultipartUser | null | undefined): string {
  if (!user) return "anonymous"
  if (user.id !== undefined && user.id !== null && user.id !== "")
    return `id:${user.id}`
  return `name:${user.username || "anonymous"}`
}

function dropSession(session: MultipartSession): void {
  for (const chunk of session.staged.values())
    stagedBytes = Math.max(0, stagedBytes - chunk.byteLength)
  session.staged.clear()
  sessions.delete(session.id)
}

function sweepSessions(now = Date.now()): void {
  for (const session of [...sessions.values()]) {
    if (now - session.updated_at > SESSION_TTL_MS) dropSession(session)
  }
}

function newUploadId(): string {
  const g = globalThis as any
  if (g.crypto && typeof g.crypto.randomUUID === "function")
    return g.crypto.randomUUID()
  return Array.from({ length: 4 }, () =>
    Math.random().toString(16).slice(2, 10),
  ).join("")
}

function normalizeChunkSize(chunkSize: number | undefined): number {
  if (chunkSize === undefined || chunkSize === null) return DEFAULT_CHUNK_SIZE
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0)
    throw new MultipartError("chunk_size must be a positive integer")
  if (chunkSize > MAX_CHUNK_SIZE)
    throw new MultipartError(`chunk_size exceeds limit (${MAX_CHUNK_SIZE})`)
  return chunkSize
}

function normalizeSize(size: number): number {
  if (!Number.isSafeInteger(size) || size <= 0)
    throw new MultipartError("size must be a positive integer")
  if (size > MAX_FILE_SIZE)
    throw new MultipartError(`file size exceeds limit (${MAX_FILE_SIZE})`)
  return size
}

function chunkCountOf(size: number, chunkSize: number): number {
  return Math.max(1, Math.ceil(size / chunkSize))
}

function expectedChunkLength(
  session: MultipartSession,
  index: number,
): number {
  const start = index * session.chunkSize
  return Math.min(session.chunkSize, session.size - start)
}

function isNative(driver: StorageDriver): driver is NativeMultipartDriver {
  const d = driver as any
  return (
    typeof d.createMultipartUpload === "function" &&
    typeof d.uploadPart === "function" &&
    typeof d.completeUploadSession === "function"
  )
}

function pickUploadId(res: any): string {
  const id =
    typeof res === "string"
      ? res
      : res?.uploadId ?? res?.upload_id ?? res?.id ?? ""
  if (!id) throw new MultipartError("driver did not return a multipart upload id", 500)
  return String(id)
}

function pickEtag(res: any): string {
  if (typeof res === "string") return res
  const etag = res?.etag ?? res?.ETag ?? res?.e_tag ?? ""
  return etag ? String(etag) : ""
}

function toView(session: MultipartSession): MultipartSessionView {
  const received = [...session.received.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index]) => index)
  let receivedBytes = 0
  for (const size of session.received.values()) receivedBytes += size
  return {
    upload_id: session.id,
    path: session.path,
    file_name: session.fileName,
    size: session.size,
    chunk_size: session.chunkSize,
    chunk_count: chunkCountOf(session.size, session.chunkSize),
    received,
    received_bytes: receivedBytes,
    mode: session.mode,
  }
}

function getSession(
  uploadId: string,
  user: MultipartUser | null,
): MultipartSession {
  sweepSessions()
  const session = sessions.get(String(uploadId || ""))
  if (!session)
    throw new MultipartError("upload session not found or expired", 404)
  if (session.userId !== multipartUserKey(user))
    throw new MultipartError("upload session belongs to another user", 403)
  return session
}

async function ensureTargetWritable(
  path: string,
  overwrite: boolean,
): Promise<void> {
  if (overwrite) return
  try {
    await getItem(path)
  } catch {
    return
  }
  throw new MultipartError(`file already exists: ${path}`, 409)
}

function findReusableSession(
  userId: string,
  cleanPath: string,
  size: number,
  chunkSize: number,
): MultipartSession | null {
  sweepSessions()
  for (const session of sessions.values()) {
    if (
      session.userId === userId &&
      session.cleanPath === cleanPath &&
      session.size === size &&
      session.chunkSize === chunkSize
    ) {
      return session
    }
  }
  return null
}

export async function initMultipartUpload(
  opts: MultipartInitOptions,
): Promise<MultipartSessionView> {
  const reqPath = String(opts.path || "")
  if (!reqPath) throw new MultipartError("path is required")
  const size = normalizeSize(Number(opts.size))
  const chunkSize = normalizeChunkSize(
    opts.chunkSize === undefined ? undefined : Number(opts.chunkSize),
  )
  if (size > chunkSize * MAX_PARTS)
    throw new MultipartError(
      `file needs more than ${MAX_PARTS} chunks; use a larger chunk_size`,
    )

  let resolved: Awaited<ReturnType<typeof resolvePath>>
  try {
    resolved = await resolvePath(reqPath)
  } catch (e: any) {
    throw new MultipartError(e?.message || "invalid upload path", 404)
  }
  if (resolved.isVirtual)
    throw new MultipartError("failed get storage: storage not found", 404)
  const driver = await getDriver(resolved.storage!.driver, resolved.storage)
  const native = isNative(driver)
  if (!native && size > MAX_STAGED_BYTES)
    throw new MultipartError(
      `driver "${resolved.storage!.driver}" has no native multipart support; files over ${MAX_STAGED_BYTES} bytes cannot be staged in memory`,
      413,
    )

  const userId = multipartUserKey(opts.user)
  const overwrite = opts.overwrite !== false
  const reusable = findReusableSession(
    userId,
    resolved.cleanPath,
    size,
    chunkSize,
  )
  if (reusable) {
    reusable.updated_at = Date.now()
    return toView(reusable)
  }
  if (sessions.size >= MAX_SESSIONS)
    throw new MultipartError(
      `too many concurrent upload sessions (${MAX_SESSIONS})`,
      429,
    )

  await ensureTargetWritable(reqPath, overwrite)

  const id = newUploadId()
  const session: MultipartSession = {
    id,
    userId,
    path: reqPath,
    cleanPath: resolved.cleanPath,
    physical: resolved.physical!,
    storage: resolved.storage,
    driver,
    size,
    chunkSize,
    fileName: String(opts.fileName || reqPath.split("/").filter(Boolean).pop() || ""),
    overwrite,
    mode: native ? "native" : "staged",
    nativeUploadId: null,
    received: new Map(),
    parts: new Map(),
    staged: new Map(),
    created_at: Date.now(),
    updated_at: Date.now(),
  }

  if (native) {
    const uploadId = pickUploadId(
      await (driver as NativeMultipartDriver).createMultipartUpload(
        reqPath,
        resolved.physical!,
        { size, chunkSize, fileName: session.fileName, overwrite },
      ),
    )
    session.nativeUploadId = uploadId
  }

  sessions.set(id, session)
  return toView(session)
}

export async function putMultipartChunk(
  opts: MultipartChunkOptions,
): Promise<MultipartSessionView> {
  const session = getSession(opts.uploadId, opts.user)
  const index = Number(opts.index)
  const chunkCount = chunkCountOf(session.size, session.chunkSize)
  if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount)
    throw new MultipartError(`index out of range (0..${chunkCount - 1})`)
  if (opts.pathHint) {
    let hint: Awaited<ReturnType<typeof resolvePath>>
    try {
      hint = await resolvePath(String(opts.pathHint))
    } catch {
      throw new MultipartError("chunk path does not match upload session", 403)
    }
    if (hint.isVirtual || hint.cleanPath !== session.cleanPath)
      throw new MultipartError("chunk path does not match upload session", 403)
  }

  const data = opts.data
  if (!data || typeof data.byteLength !== "number" || data.byteLength === 0)
    throw new MultipartError("empty chunk body")
  const expected = expectedChunkLength(session, index)
  if (data.byteLength !== expected)
    throw new MultipartError(
      `chunk ${index} size mismatch: expected ${expected}, got ${data.byteLength}`,
    )

  if (session.mode === "native") {
    const res = await (session.driver as NativeMultipartDriver).uploadPart(
      session.path,
      session.physical,
      {
        uploadId: session.nativeUploadId,
        partNumber: index + 1,
        index,
        size: data.byteLength,
        data,
      },
    )
    const etag = pickEtag(res)
    if (etag) session.parts.set(index, etag)
  } else {
    const previous = session.staged.get(index)
    if (previous)
      stagedBytes = Math.max(0, stagedBytes - previous.byteLength)
    if (stagedBytes + data.byteLength > MAX_STAGED_BYTES_TOTAL)
      throw new MultipartError(
        "multipart staging memory limit reached; try again later",
        413,
      )
    session.staged.set(index, data)
    stagedBytes += data.byteLength
  }

  session.received.set(index, data.byteLength)
  session.updated_at = Date.now()
  return toView(session)
}

export async function completeMultipartUpload(
  opts: MultipartStatusOptions,
): Promise<MultipartSessionView> {
  const session = getSession(opts.uploadId, opts.user)
  const chunkCount = chunkCountOf(session.size, session.chunkSize)
  if (session.received.size !== chunkCount) {
    const missing: number[] = []
    for (let i = 0; i < chunkCount; i++)
      if (!session.received.has(i)) missing.push(i)
    throw new MultipartError(
      `missing chunks: ${missing.slice(0, 20).join(",")}${missing.length > 20 ? ",..." : ""}`,
      409,
    )
  }

  try {
    if (session.mode === "native") {
      const parts = [...session.received.keys()]
        .sort((a, b) => a - b)
        .map((index) => ({
          partNumber: index + 1,
          etag: session.parts.get(index) || "",
        }))
      await (session.driver as NativeMultipartDriver).completeUploadSession(
        session.path,
        session.physical,
        {
          uploadId: session.nativeUploadId,
          size: session.size,
          parts,
        },
      )
    } else {
      const merged = new Uint8Array(session.size)
      let offset = 0
      for (let i = 0; i < chunkCount; i++) {
        const chunk = session.staged.get(i)
        if (!chunk)
          throw new MultipartError(`missing chunk data at index ${i}`, 409)
        merged.set(chunk, offset)
        offset += chunk.byteLength
      }
      if (offset !== session.size)
        throw new MultipartError(
          `staged chunks total ${offset} bytes, expected ${session.size}`,
          409,
        )
      await session.driver.put(
        session.path,
        session.physical,
        Buffer.from(merged) as any,
      )
    }
  } finally {
    await flushPendingDriverState(
      session.storage.driver,
      session.storage,
      session.driver,
    ).catch((e) => {
      console.warn("[storage] 驱动状态落盘失败:", e)
      return undefined
    })
  }

  const view = toView(session)
  dropSession(session)
  return view
}

export async function getMultipartStatus(
  opts: MultipartStatusOptions,
): Promise<MultipartSessionView> {
  return toView(getSession(opts.uploadId, opts.user))
}

export function resetMultipartSessions(): void {
  sessions.clear()
  stagedBytes = 0
}
