import test from "node:test"
import assert from "node:assert/strict"
import {
  createKvBackend,
  KV_LEGACY_REV,
} from "../src/backend/internal/model/store/kv"
import { createD1Backend } from "../src/backend/internal/model/store/d1"
import {
  detectD1Binding,
  splitSnapshot,
} from "../src/backend/internal/model/store"
import {
  getDb,
  saveDb,
  getKvStatus,
  resetDbState,
  setEnvCtx,
} from "../src/backend/internal/model/db"

// ── 测试替身 ────────────────────────────────────────────────────────────────

class FakeKV {
  map = new Map<string, string>()
  puts: string[] = []
  deletes: string[] = []
  async get(key: string, _type?: any) {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  async put(key: string, value: string) {
    this.puts.push(key)
    this.map.set(key, value)
  }
  async delete(key: string) {
    this.deletes.push(key)
    this.map.delete(key)
  }
  reset() {
    this.map.clear()
    this.puts = []
    this.deletes = []
  }
}

class NodeD1 {
  sql: any
  log: string[] = []
  constructor(db: any) {
    this.sql = db
  }
  private stmt(sql: string, args: any[]) {
    const db = this.sql
    return {
      run: () => {
        this.log.push(sql)
        return db.prepare(sql).run(...args)
      },
      all: () => ({ results: db.prepare(sql).all(...args) }),
      first: () => db.prepare(sql).all(...args)[0] ?? null,
    }
  }
  prepare(sql: string) {
    return {
      bind: (...args: any[]) => this.stmt(sql, args),
      ...this.stmt(sql, []),
    }
  }
  async exec(sql: string) {
    this.sql.exec(sql)
  }
  async batch(statements: any[]) {
    this.sql.exec("BEGIN")
    try {
      const out = statements.map((s) => s.run())
      this.sql.exec("COMMIT")
      return out
    } catch (err) {
      this.sql.exec("ROLLBACK")
      throw err
    }
  }
}

const sampleDb = () => ({
  settings: [
    { key: "site_title", value: "NextList", type: "string", group: 1 },
    { key: "version", value: "test", type: "string", group: 1 },
  ],
  users: [{ id: 1, username: "admin", role: 2, permission: 0 }],
  storages: [
    {
      id: 1,
      mount_path: "/a",
      driver: "S3",
      disabled: false,
      addition: '{"bucket":"x"}',
    },
    {
      id: 2,
      mount_path: "/b",
      driver: "WebDAV",
      disabled: false,
      addition: "{}",
    },
  ],
  metas: [],
  shares: [],
  plugins: [],
  install_completed: false,
})

const kvInfo = (kv: FakeKV) => ({
  binding: kv as any,
  platform: "Fake KV",
  mode: "binding" as const,
})

const { DatabaseSync } = (await import("node:sqlite" as any)) as any

const newD1 = () => new NodeD1(new DatabaseSync(":memory:"))

// ── KV 后端 ────────────────────────────────────────────────────────────────

test("kv: 首次写入拆成行级键，不再写整库单键", async () => {
  const kv = new FakeKV()
  const backend = createKvBackend(kvInfo(kv))
  const rev = await backend.write(null, sampleDb() as any)

  assert.equal(rev, "kv:1")
  assert.ok(kv.map.has("nl:meta"))
  assert.ok(kv.map.has("nl:idx:storages"))
  assert.ok(kv.map.has("nl:r:storages:1"))
  assert.ok(kv.map.has("nl:r:settings:site_title"))
  assert.equal(
    kv.map.get("nl:r:storages:1")!.includes('"mount_path":"/a"'),
    true,
  )
  assert.equal(kv.map.has("nextlist_config"), false)
  assert.deepEqual(JSON.parse(kv.map.get("nl:idx:storages")!), ["1", "2"])
})

test("kv: 单实体修改只重写该实体行，索引不动", async () => {
  const kv = new FakeKV()
  const backend = createKvBackend(kvInfo(kv))
  const db = sampleDb()
  await backend.write(null, db as any)

  kv.puts = []
  const next = JSON.parse(JSON.stringify(db))
  next.storages[1].mount_path = "/b2"
  const rev = await backend.write(db as any, next as any)

  assert.equal(rev, "kv:2")
  assert.deepEqual(kv.puts, ["nl:r:storages:2", "nl:meta"])

  const read = await backend.read()
  assert.equal(read!.db.storages[1].mount_path, "/b2")
  assert.equal(read!.rev, "kv:2")
})

test("kv: 删除实体与新增实体同步索引", async () => {
  const kv = new FakeKV()
  const backend = createKvBackend(kvInfo(kv))
  const db = sampleDb()
  await backend.write(null, db as any)

  const next = JSON.parse(JSON.stringify(db))
  next.storages = next.storages.filter((s: any) => s.id !== 1)
  next.storages.push({ id: 3, mount_path: "/c", driver: "S3", addition: "{}" })
  await backend.write(db as any, next as any)

  const read = await backend.read()
  assert.deepEqual(
    read!.db.storages.map((s: any) => s.id),
    [2, 3],
  )
  assert.equal(kv.deletes.includes("nl:r:storages:1"), true)
  assert.equal(kv.map.has("nl:r:storages:1"), false)
})

test("kv: no-op 写入不递增 revision、不产生写", async () => {
  const kv = new FakeKV()
  const backend = createKvBackend(kvInfo(kv))
  const db = sampleDb()
  await backend.write(null, db as any)

  kv.puts = []
  const rev = await backend.write(
    db as any,
    JSON.parse(JSON.stringify(db)) as any,
  )
  assert.equal(rev, "kv:1")
  assert.deepEqual(kv.puts, [])
})

test("kv: 旧整对象 nextlist_config 可读并转换", async () => {
  const kv = new FakeKV()
  const legacy = sampleDb()
  kv.map.set("nextlist_config", JSON.stringify(legacy))
  const backend = createKvBackend(kvInfo(kv))

  const snapshot = await backend.read()
  assert.equal(snapshot!.rev, KV_LEGACY_REV)
  assert.equal(snapshot!.db.storages.length, 2)

  const rev = await backend.write(null, snapshot!.db)
  assert.equal(rev, "kv:1")
  const reread = await backend.read()
  assert.equal(reread!.rev, "kv:1")
  assert.equal(reread!.db.users[0].username, "admin")
})

// ── D1 后端 ────────────────────────────────────────────────────────────────

test("d1: 首次写入建表并按行落盘", async () => {
  const d1 = newD1()
  const backend = createD1Backend(d1)
  const rev = await backend.write(null, sampleDb() as any)
  assert.equal(rev, "d1:1")

  const read = await backend.read()
  assert.equal(read!.rev, "d1:1")
  assert.equal(read!.db.storages.length, 2)
  assert.equal(read!.db.storages[0].mount_path, "/a")
  assert.equal(read!.db.settings[0].key, "site_title")
  assert.equal(read!.db.install_completed, false)
})

test("d1: 差量写只操作变更行，no-op 不涨 rev", async () => {
  const d1 = newD1()
  const backend = createD1Backend(d1)
  const db = sampleDb()
  await backend.write(null, db as any)

  d1.log = []
  const next = JSON.parse(JSON.stringify(db))
  next.storages[0].disabled = true
  const rev = await backend.write(db as any, next as any)
  assert.equal(rev, "d1:2")
  const storageWrites = d1.log.filter(
    (sql) => sql.includes("nl_storages") && sql.startsWith("INSERT"),
  )
  assert.equal(storageWrites.length, 1)
  assert.equal(d1.log.filter((sql) => sql.includes("nl_users")).length, 0)

  d1.log = []
  const rev2 = await backend.write(
    next as any,
    JSON.parse(JSON.stringify(next)) as any,
  )
  assert.equal(rev2, "d1:2")
  assert.deepEqual(d1.log, [])
})

test("d1: 顺序变化与删除保持一致", async () => {
  const d1 = newD1()
  const backend = createD1Backend(d1)
  const db = sampleDb()
  await backend.write(null, db as any)

  const next = JSON.parse(JSON.stringify(db))
  next.storages = [next.storages[1], next.storages[0]]
  await backend.write(db as any, next as any)

  const read = await backend.read()
  assert.deepEqual(
    read!.db.storages.map((s: any) => s.id),
    [2, 1],
  )
})

// ── 绑定探测 ───────────────────────────────────────────────────────────────

test("detectD1Binding: 识别 D1，忽略普通对象", () => {
  const d1 = newD1()
  assert.equal(detectD1Binding({ DB: d1 }), d1)
  assert.equal(detectD1Binding({ NEXTLIST_DB: d1 }), d1)
  assert.equal(detectD1Binding({ DB: {} }), null)
  assert.equal(detectD1Binding({}), null)
})

test("splitSnapshot: 未知顶层字段进 extras", () => {
  const parts = splitSnapshot({
    settings: [],
    users: [],
    install_completed: true,
  } as any)
  assert.equal(parts.extras.install_completed, true)
  assert.deepEqual(parts.tables.storages, [])
})

// ── db.ts 集成 ─────────────────────────────────────────────────────────────

test("db: KV 默认低模式：单键整对象，读写次数最小", async () => {
  const kv = new FakeKV()
  const env = { NEXTLIST_KV: kv }
  resetDbState()
  setEnvCtx(env)

  const db = await getDb(env)
  assert.equal(
    db.users.some((u: any) => u.username === "admin"),
    true,
  )

  const status1 = await getKvStatus(env)
  assert.equal(status1.backend, "kv")
  assert.equal(status1.layout, "blob")

  // 同一实例内再取两次：不再读 KV
  const readsAfterFirst = status1.ops.reads
  await getDb(env)
  await getDb(env)
  const status2 = await getKvStatus(env)
  assert.equal(status2.ops.reads, readsAfterFirst)

  db.storages.push({
    id: 99,
    mount_path: "/kv-test",
    driver: "S3",
    disabled: false,
    addition: "{}",
  })
  assert.equal((await saveDb(db, env)).ok, true)
  const writesAfterSave = (await getKvStatus(env)).ops.writes

  // 内容未变：不写
  assert.equal((await saveDb(db, env)).ok, true)
  assert.equal((await getKvStatus(env)).ops.writes, writesAfterSave)

  // 只有一个整对象键，没有行级键
  assert.equal(kv.map.has("nextlist_config"), true)
  assert.equal(
    [...kv.map.keys()].some((k) => k.startsWith("nl:r:")),
    false,
  )

  resetDbState()
  const reread = await getDb(env)
  assert.equal(
    reread.storages.some((s: any) => s.mount_path === "/kv-test"),
    true,
  )
})

test("db: DB_LAYOUT=row 才用行级键（写少读多）", async () => {
  const kv = new FakeKV()
  const env = { NEXTLIST_KV: kv, DB_LAYOUT: "row" }
  resetDbState()
  const db = await getDb(env)
  db.storages.push({
    id: 5,
    mount_path: "/row-test",
    driver: "S3",
    disabled: false,
    addition: "{}",
  })
  assert.equal((await saveDb(db, env)).ok, true)

  const status = await getKvStatus(env)
  assert.equal(status.layout, "row")
  assert.equal(kv.map.has("nextlist_config"), false)
  assert.equal(kv.map.has("nl:r:storages:5"), true)
  resetDbState()
})

test("db: 从行级键反向迁移回单键低模式", async () => {
  const kv = new FakeKV()
  const rowEnv = { NEXTLIST_KV: kv, DB_LAYOUT: "row" }
  resetDbState()
  const db = await getDb(rowEnv)
  db.storages.push({
    id: 3,
    mount_path: "/reverse",
    driver: "WebDAV",
    disabled: false,
    addition: "{}",
  })
  await saveDb(db, rowEnv)
  assert.equal(kv.map.has("nextlist_config"), false)

  resetDbState()
  const blobEnv = { NEXTLIST_KV: kv }
  const migrated = await getDb(blobEnv)
  assert.equal(
    migrated.storages.some((s: any) => s.mount_path === "/reverse"),
    true,
  )
  assert.equal(kv.map.has("nextlist_config"), true)
  assert.equal((await getKvStatus(blobEnv)).layout, "blob")
  resetDbState()
})

test("db: 接入 D1 后从 KV 自动导入一次", async () => {
  const kv = new FakeKV()
  const kvEnv = { NEXTLIST_KV: kv }
  resetDbState()
  setEnvCtx(kvEnv)
  const seeded = await getDb(kvEnv)
  seeded.storages.push({
    id: 7,
    mount_path: "/from-kv",
    driver: "WebDAV",
    disabled: false,
    addition: "{}",
  })
  await saveDb(seeded, kvEnv)

  const d1 = newD1()
  const env = { DB: d1, NEXTLIST_KV: kv }
  resetDbState()
  setEnvCtx(env)
  const imported = await getDb(env)
  assert.equal(
    imported.storages.some((s: any) => s.mount_path === "/from-kv"),
    true,
  )

  const status = await getKvStatus(env)
  assert.equal(status.backend, "d1")
  assert.equal(status.layout, "table")
  assert.equal(status.counts.storages >= 1, true)

  imported.storages.push({
    id: 8,
    mount_path: "/d1-only",
    driver: "S3",
    disabled: false,
    addition: "{}",
  })
  const saved = await saveDb(imported, env)
  assert.equal(saved.ok, true)

  resetDbState()
  const reread = await getDb(env)
  assert.equal(
    reread.storages.some((s: any) => s.mount_path === "/d1-only"),
    true,
  )
})
