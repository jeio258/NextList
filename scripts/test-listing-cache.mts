// 目录列表服务端缓存（listItems 层）的单元测试。
//
// 覆盖：
//  1. 同目录二次调用只打一次 driver.list
//  2. 写操作（mkdir / put / rename / remove）成功后立即失效
//  3. cache_expiration=0 / 负数 时从不缓存
//  4. 不同排序参数不串缓存
//  5. 超过条目上限按 LRU 淘汰
// 另外覆盖 TTL 过期、按路径前缀失效的边界、键归一化、按存储整体清空。
//
// 驱动用 LocalDriver（临时目录），_只_ 对 driver.list 计数，
// 这样「缓存是否命中」是真实调用的观测结果，而不是内部状态的假设。

import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import {
  invalidateListingForVirtualPath,
  invalidateStorageListing,
  listItems,
  makeDirectory,
  putItem,
  removeItems,
  renameItem,
} from "../src/backend/internal/op/storage"
import {
  LISTING_CACHE_MAX_ENTRIES,
  buildListingCacheKey,
  clearListingCache,
  getListingCacheSize,
  invalidateListingPaths,
  normalizeListingPath,
  readListingCache,
  resolveCacheExpirationMs,
  writeListingCache,
} from "../src/backend/internal/op/listing_cache"
import { getDb, resetDbState } from "../src/backend/internal/model/db"
import { LocalDriver } from "../src/backend/drivers/local"

// ── driver.list 计数 ────────────────────────────────────────────────────────

const originalList = LocalDriver.prototype.list
let listCalls = 0

;(LocalDriver.prototype as any).list = async function (
  this: any,
  virtualPath: string,
  physicalPath: string,
) {
  listCalls++
  return originalList.call(this, virtualPath, physicalPath)
}

test.after(async () => {
  ;(LocalDriver.prototype as any).list = originalList
  for (const root of tempRoots) {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
})

// ── 测试夹具 ────────────────────────────────────────────────────────────────

const STORAGE_ID = 9001
const MOUNT = "/lstcache"
const tempRoots: string[] = []

/**
 * 装配单存储（Local，挂到 MOUNT）+ 一个 sub 子目录。
 * 每例都重置 db 状态，避免用例之间互相影响。
 */
async function setupStorage(
  overrides: Record<string, any> = {},
): Promise<{ db: any; storage: any; root: string }> {
  resetDbState()
  const db = await getDb()
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nl-listcache-"))
  tempRoots.push(root)
  await fs.mkdir(path.join(root, "sub"), { recursive: true })
  const storage = {
    id: STORAGE_ID,
    mount_path: MOUNT,
    driver: "Local",
    disabled: false,
    cache_expiration: 30,
    modified: "2024-01-01T00:00:00.000Z",
    addition: JSON.stringify({ root_folder_path: root }),
    ...overrides,
  }
  db.storages.push(storage)
  clearListingCache()
  listCalls = 0
  return { db, storage, root }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const fileItem = (name: string) => ({
  name,
  size: 0,
  is_dir: false,
  modified: "2024-01-01T00:00:00.000Z",
  sign: "",
  type: 0,
})

const namesOf = (result: { content: any[] }) =>
  result.content.map((item) => item.name).sort()

// ── 1. 同目录二次调用只打一次 driver.list ───────────────────────────────────

test("listItems: 同目录二次调用只打一次 driver.list", async () => {
  const { db, root } = await setupStorage()
  await fs.writeFile(path.join(root, "sub", "a.txt"), "a")

  const first = await listItems(`${MOUNT}/sub`)
  const second = await listItems(`${MOUNT}/sub`)

  assert.equal(listCalls, 1)
  assert.deepEqual(namesOf(first), ["a.txt"])
  assert.deepEqual(second.content, first.content)
  assert.equal(first.content[0].type > 0, true)

  // 返回值是副本：调用方改动不会污染缓存
  first.content.pop()
  const third = await listItems(`${MOUNT}/sub`)
  assert.equal(listCalls, 1)
  assert.deepEqual(namesOf(third), ["a.txt"])

  // 挂载点合并不进缓存：新增挂载后立刻可见，且不需要重新 list
  db.storages.push({
    id: 9002,
    mount_path: `${MOUNT}/sub/m2`,
    driver: "Local",
    disabled: false,
    addition: JSON.stringify({ root_folder_path: root }),
  })
  const withMount = await listItems(`${MOUNT}/sub`)
  assert.equal(listCalls, 1)
  assert.deepEqual(namesOf(withMount), ["a.txt", "m2"])
})

// ── 2. 写操作成功后立即失效 ─────────────────────────────────────────────────

test("写操作成功后立即失效（mkdir / put / rename / remove）", async () => {
  const {} = await setupStorage()
  const dir = `${MOUNT}/sub`

  const empty = await listItems(dir)
  assert.deepEqual(empty.content, [])
  assert.equal(listCalls, 1)

  await makeDirectory(`${dir}/newdir`)
  const afterMkdir = await listItems(dir)
  assert.equal(listCalls, 2)
  assert.deepEqual(namesOf(afterMkdir), ["newdir"])

  await putItem(`${dir}/file.txt`, Buffer.from("hello"))
  const afterPut = await listItems(dir)
  assert.equal(listCalls, 3)
  assert.deepEqual(namesOf(afterPut), ["file.txt", "newdir"])

  await renameItem(`${dir}/file.txt`, "renamed.txt")
  const afterRename = await listItems(dir)
  assert.equal(listCalls, 4)
  assert.deepEqual(namesOf(afterRename), ["newdir", "renamed.txt"])

  await removeItems(dir, ["renamed.txt"])
  const afterRemove = await listItems(dir)
  assert.equal(listCalls, 5)
  assert.deepEqual(namesOf(afterRemove), ["newdir"])
})

test("删除目录后同路径重建不读到旧子树缓存", async () => {
  const {} = await setupStorage()
  const dir = `${MOUNT}/sub`

  await makeDirectory(`${dir}/tree`)
  await putItem(`${dir}/tree/x.txt`, Buffer.from("x"))
  const cachedTree = await listItems(`${dir}/tree`)
  assert.deepEqual(namesOf(cachedTree), ["x.txt"])
  const callsAfterTree = listCalls

  // 删掉整棵子树：父目录列表 + 子树缓存都必须失效
  await removeItems(dir, ["tree"])
  const afterRemove = await listItems(dir)
  assert.equal(listCalls, callsAfterTree + 1)
  assert.deepEqual(afterRemove.content, [])

  // 同路径重建：listItems(`${dir}/tree`) 不能命中旧内容
  await makeDirectory(`${dir}/tree`)
  const recreated = await listItems(`${dir}/tree`)
  assert.deepEqual(recreated.content, [])
})

test("分片上传等绕过写操作层的入库由 invalidateListingForVirtualPath 失效", async () => {
  const { root } = await setupStorage()
  const dir = `${MOUNT}/sub`

  await listItems(dir)
  assert.equal(listCalls, 1)

  // 模拟 upload 层直接落盘（不经过 storage 写操作）
  await fs.writeFile(path.join(root, "sub", "direct.bin"), "bin")
  await invalidateListingForVirtualPath(`${dir}/direct.bin`)

  const after = await listItems(dir)
  assert.equal(listCalls, 2)
  assert.deepEqual(namesOf(after), ["direct.bin"])
})

// ── 3. cache_expiration = 0 / 负数 → 从不缓存 ───────────────────────────────

test("cache_expiration=0 时从不缓存", async () => {
  const { db, storage } = await setupStorage({ cache_expiration: 0 })
  const dir = `${MOUNT}/sub`

  await listItems(dir)
  await listItems(dir)
  await listItems(dir)
  assert.equal(listCalls, 3)
  assert.equal(getListingCacheSize(), 0)

  // 负数同义
  storage.cache_expiration = -5
  listCalls = 0
  await listItems(dir)
  await listItems(dir)
  assert.equal(listCalls, 2)
  assert.equal(getListingCacheSize(), 0)

  // addition 里的 cache_expiration 同样生效（历史配置兼容）
  db.storages[0].cache_expiration = undefined
  db.storages[0].addition = JSON.stringify({
    root_folder_path: (JSON.parse(db.storages[0].addition) as any)
      .root_folder_path,
    cache_expiration: 0,
  })
  listCalls = 0
  await listItems(dir)
  await listItems(dir)
  assert.equal(listCalls, 2)
  assert.equal(getListingCacheSize(), 0)
})

test("cache_expiration 控制 TTL：过期后重新回源", async () => {
  await setupStorage({ cache_expiration: 0.05 })
  const dir = `${MOUNT}/sub`

  await listItems(dir)
  await listItems(dir)
  assert.equal(listCalls, 1)

  await sleep(80)
  await listItems(dir)
  assert.equal(listCalls, 2)
})

// ── 4. 不同排序参数不串缓存 ─────────────────────────────────────────────────

test("不同排序参数不串缓存（存储行与 addition 两处）", async () => {
  const { db, storage, root } = await setupStorage()
  const dir = `${MOUNT}/sub`

  await listItems(dir)
  assert.equal(listCalls, 1)

  // 存储行排序参数变化 → 键变化 → 必须回源
  storage.order_by = "size"
  storage.order_direction = "DESC"
  await listItems(dir)
  assert.equal(listCalls, 2)

  // 回到原参数（未配置）→ 命中第一次的缓存
  storage.order_by = ""
  storage.order_direction = ""
  await listItems(dir)
  assert.equal(listCalls, 2)

  // addition 里的排序参数同样参与键
  db.storages[0].addition = JSON.stringify({
    root_folder_path: root,
    order_by: "modified",
  })
  await listItems(dir)
  assert.equal(listCalls, 3)

  // 再回到原参数仍各自命中，互不覆盖
  db.storages[0].addition = JSON.stringify({ root_folder_path: root })
  await listItems(dir)
  assert.equal(listCalls, 3)

  // 键构造本身可验证
  const base = {
    storageId: STORAGE_ID,
    physicalPath: `${root}/sub`,
  }
  assert.notEqual(
    buildListingCacheKey({ ...base, orderBy: "name", orderDirection: "asc" }),
    buildListingCacheKey({ ...base, orderBy: "size", orderDirection: "asc" }),
  )
  assert.notEqual(
    buildListingCacheKey({ ...base, orderBy: "name", orderDirection: "asc" }),
    buildListingCacheKey({ ...base, orderBy: "name", orderDirection: "desc" }),
  )
  assert.notEqual(
    buildListingCacheKey({ ...base, configVersion: "v1" }),
    buildListingCacheKey({ ...base, configVersion: "v2" }),
  )
})

test("存储配置（modified）变更后旧缓存不再命中", async () => {
  const { storage } = await setupStorage()
  const dir = `${MOUNT}/sub`

  await listItems(dir)
  await listItems(dir)
  assert.equal(listCalls, 1)

  // admin 编辑存储会重置 modified（本任务写集不含 admin 接线，用代际作品键）
  storage.modified = "2025-01-01T00:00:00.000Z"
  await listItems(dir)
  assert.equal(listCalls, 2)

  // 新代际的条目正常复用
  await listItems(dir)
  assert.equal(listCalls, 2)
})

test("rename 到子目录（newName 带路径）中间目录缓存也失效", async () => {
  await setupStorage()
  const dir = `${MOUNT}/sub`

  await makeDirectory(`${dir}/a`)
  await putItem(`${dir}/x.txt`, Buffer.from("x"))
  const beforeInner = await listItems(`${dir}/a`)
  assert.deepEqual(beforeInner.content, [])
  const beforeOuter = await listItems(dir)
  assert.deepEqual(namesOf(beforeOuter), ["a", "x.txt"])
  const callsBefore = listCalls

  await renameItem(`${dir}/x.txt`, "a/x.txt")

  const inner = await listItems(`${dir}/a`)
  assert.equal(listCalls, callsBefore + 1)
  assert.deepEqual(namesOf(inner), ["x.txt"])
  const outer = await listItems(dir)
  assert.deepEqual(namesOf(outer), ["a"])
})

// ── 5. 上限 + LRU 淘汰 ─────────────────────────────────────────────────────

test("超过上限按 LRU 淘汰最久未使用的条目", () => {
  clearListingCache()
  const ttl = 60_000
  const now = Date.now()

  for (let i = 0; i < LISTING_CACHE_MAX_ENTRIES; i++) {
    writeListingCache(
      { storageId: 1, physicalPath: `/d${i}` },
      [fileItem(`f${i}`)],
      now,
    )
  }
  assert.equal(getListingCacheSize(), LISTING_CACHE_MAX_ENTRIES)

  // 命中 /d0，把它挪到队尾（最近使用）
  assert.ok(
    readListingCache({ storageId: 1, physicalPath: "/d0" }, ttl, now + 1),
  )

  // 再写一条，超出上限 → 淘汰此刻最久未使用的 /d1
  writeListingCache(
    { storageId: 1, physicalPath: "/extra" },
    [fileItem("extra")],
    now + 2,
  )
  assert.equal(getListingCacheSize(), LISTING_CACHE_MAX_ENTRIES)
  assert.equal(
    readListingCache({ storageId: 1, physicalPath: "/d1" }, ttl, now + 3),
    null,
  )
  assert.ok(
    readListingCache({ storageId: 1, physicalPath: "/d0" }, ttl, now + 3),
  )
  assert.ok(
    readListingCache({ storageId: 1, physicalPath: "/extra" }, ttl, now + 3),
  )
  clearListingCache()
})

// ── 6. 失效接口：按存储、按前缀边界 ─────────────────────────────────────────

test("invalidateStorageListing 只清目标存储", () => {
  clearListingCache()
  const now = Date.now()
  writeListingCache({ storageId: 1, physicalPath: "/a" }, [fileItem("a")], now)
  writeListingCache(
    { storageId: 1, physicalPath: "/a/b" },
    [fileItem("b")],
    now,
  )
  writeListingCache({ storageId: 2, physicalPath: "/a" }, [fileItem("c")], now)

  assert.equal(invalidateStorageListing(1), 2)
  assert.equal(getListingCacheSize(), 1)
  assert.ok(readListingCache({ storageId: 2, physicalPath: "/a" }, 60_000))
  clearListingCache()
})

test("按路径前缀失效有边界：/a 不误伤 /ab", () => {
  clearListingCache()
  const now = Date.now()
  writeListingCache({ storageId: 1, physicalPath: "/a" }, [fileItem("a")], now)
  writeListingCache(
    { storageId: 1, physicalPath: "/a/b" },
    [fileItem("b")],
    now,
  )
  writeListingCache({ storageId: 1, physicalPath: "/ab" }, [fileItem("c")], now)

  // 精确命中只清 /a
  const exact = invalidateListingPaths(1, [{ path: "/a" }])
  assert.equal(exact, 1)
  assert.ok(readListingCache({ storageId: 1, physicalPath: "/a/b" }, 60_000))

  // 子树失效清 /a/b，但 /ab 不属于 /a 子树
  const subtree = invalidateListingPaths(1, [
    { path: "/a", includeDescendants: true },
  ])
  assert.equal(subtree, 1)
  assert.ok(readListingCache({ storageId: 1, physicalPath: "/ab" }, 60_000))
  clearListingCache()
})

// ── 7. 键与 TTL 归一化 ─────────────────────────────────────────────────────

test("缓存键：物理路径归一化、排序参数大小写不敏感", () => {
  assert.equal(normalizeListingPath("/a//b/"), "/a/b")
  assert.equal(normalizeListingPath("\\a\\b\\"), "/a/b")
  assert.equal(normalizeListingPath("C:\\data\\sub"), "C:/data/sub")
  assert.equal(normalizeListingPath(""), "/")
  assert.equal(normalizeListingPath("/"), "/")

  const a = buildListingCacheKey({
    storageId: 1,
    physicalPath: "/a/b",
    orderBy: "name",
    orderDirection: "asc",
  })
  const b = buildListingCacheKey({
    storageId: "1",
    physicalPath: "//a/b/",
    orderBy: "Name ",
    orderDirection: "ASC",
  })
  const otherSort = buildListingCacheKey({
    storageId: 1,
    physicalPath: "/a/b",
    orderBy: "size",
    orderDirection: "asc",
  })
  const otherStorage = buildListingCacheKey({
    storageId: 2,
    physicalPath: "/a/b",
    orderBy: "name",
    orderDirection: "asc",
  })
  assert.equal(a, b)
  assert.notEqual(a, otherSort)
  assert.notEqual(a, otherStorage)
})

test("cache_expiration 解析：缺省 30 秒，0 / 负数不缓存", () => {
  assert.equal(resolveCacheExpirationMs(undefined), 30_000)
  assert.equal(resolveCacheExpirationMs(null), 30_000)
  assert.equal(resolveCacheExpirationMs(""), 30_000)
  assert.equal(resolveCacheExpirationMs("abc"), 30_000)
  assert.equal(resolveCacheExpirationMs("30"), 30_000)
  assert.equal(resolveCacheExpirationMs(60), 60_000)
  assert.equal(resolveCacheExpirationMs(0), 0)
  assert.equal(resolveCacheExpirationMs(-5), 0)
})
