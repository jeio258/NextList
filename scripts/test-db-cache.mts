// 验证 db 缓存的根因优化：
//   1. 一次请求内多次 getDb 只探测一次 backend revision（请求级记忆）
//   2. rev 未变时（跨请求）只付出一次廉价探测，不重新装配
//   3. 无请求作用域（后台脚本/定时任务）自动退化为每次探测
//   4. HTML 注入缓存按 (rev + 模板) 命中时不再触发 getDb 装配
// 用 node:sqlite 做 D1 shim 并统计 SQL，KV 有 TTL 缓存会掩盖「每次调用都探测」，
// D1 的 readRevision 每次都是一条 SELECT，最适合计数。
import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import {
  D1Store,
  createD1Backend,
} from "../src/backend/internal/model/store/d1"
import {
  defaultDb,
  getDb,
  resetDbState,
  runInDbRequestScope,
  saveDb,
  setEnvCtx,
} from "../src/backend/internal/model/db"
import { composeIndexHtml, resetCustomHtmlCache } from "../src/backend/index"

// readRevision 调用计数：跨请求缓存是模块级的，直接数 backend 探测次数最准确
let revProbeCount = 0
const originalReadRevision = D1Store.prototype.readRevision
D1Store.prototype.readRevision = function (this: any) {
  revProbeCount += 1
  return originalReadRevision.call(this)
}

// ── D1 shim（记录每条 SQL） ───────────────────────────────────────────────

class CountingD1 {
  log: string[] = []

  constructor(private readonly sql: DatabaseSync) {}

  private stmt(text: string, args: any[]) {
    const db = this.sql
    return {
      run: () => {
        this.log.push(text)
        return db.prepare(text).run(...args)
      },
      all: () => {
        this.log.push(text)
        return { results: db.prepare(text).all(...args) }
      },
      first: () => {
        this.log.push(text)
        return db.prepare(text).all(...args)[0] ?? null
      },
    }
  }

  prepare(text: string) {
    return {
      bind: (...args: any[]) => this.stmt(text, args),
      ...this.stmt(text, []),
    }
  }

  async exec(text: string) {
    this.log.push(`DDL ${text.split("\n")[0]}`)
    this.sql.exec(text)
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

  reset() {
    this.log = []
    revProbeCount = 0
  }

  revProbes() {
    return revProbeCount
  }

  /** 整库装配读次数（命中快照时应为 0） */
  tableReads() {
    return this.log.filter((s) => /^SELECT doc FROM nl_/.test(s)).length
  }

  ddl() {
    return this.log.filter((s) => s.startsWith("DDL ")).length
  }
}

const seedDb = () => {
  const db = JSON.parse(JSON.stringify(defaultDb))
  db.storages = []
  db.metas = []
  db.shares = []
  db.plugins = []
  return db
}

/** 已建好表、已落盘的 D1（模拟线上 migrations 已 apply 的实例） */
async function preparedD1() {
  const sql = new DatabaseSync(":memory:")
  const d1 = new CountingD1(sql)
  await createD1Backend(d1).write(null, seedDb())
  d1.reset()
  return d1
}

const envOf = (d1: CountingD1) => ({ DB: d1 as any })

// ── 请求级 revision 记忆 ──────────────────────────────────────────────────

test("db: 一次请求内多次 getDb 只探测一次 revision", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  setEnvCtx(env)

  const db = await runInDbRequestScope(async () => {
    const first = await getDb(env)
    const readsAfterAssembly = d1.tableReads()
    await getDb(env)
    await getDb(env)
    // 后续调用命中快照，不再整库装配
    assert.equal(d1.tableReads(), readsAfterAssembly)
    return first
  })

  assert.equal(d1.revProbes(), 1)
  assert.ok(db.settings.some((s: any) => s.key === "site_title"))
})

test("db: 冷启动表已存在时不跑 DDL（先读失败才建表）", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  setEnvCtx(env)

  await runInDbRequestScope(async () => {
    await getDb(env)
    await getDb(env)
  })

  assert.equal(d1.ddl(), 0)
  assert.equal(d1.revProbes(), 1)
})

test("db: 表不存在时先读失败再建表（DDL 只执行一次）", async () => {
  const d1 = new CountingD1(new DatabaseSync(":memory:"))
  const env = envOf(d1)
  resetDbState()
  d1.reset()
  setEnvCtx(env)

  await runInDbRequestScope(async () => {
    await getDb(env)
    await getDb(env)
  })

  assert.equal(d1.ddl(), 1)
  // 空库：首次装配后 rev 记忆生效，仍只探测一次
  assert.equal(d1.revProbes(), 1)
})

test("db: 跨请求 rev 未变只有一次廉价探测，不重新装配", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  setEnvCtx(env)

  await runInDbRequestScope(() => getDb(env))
  const readsAfterAssembly = d1.tableReads()
  assert.ok(readsAfterAssembly > 0)

  d1.reset()
  // 第二个请求：两个 getDb
  await runInDbRequestScope(async () => {
    await getDb(env)
    await getDb(env)
  })
  assert.equal(d1.revProbes(), 1)
  assert.equal(d1.tableReads(), 0)

  // 第三个请求：依然只探测
  d1.reset()
  await runInDbRequestScope(() => getDb(env))
  assert.equal(d1.revProbes(), 1)
  assert.equal(d1.tableReads(), 0)
})

test("db: 无请求作用域（后台/定时）退化为每次探测、仍走模块级缓存", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  setEnvCtx(env)

  await getDb(env)
  const readsAfterAssembly = d1.tableReads()
  assert.ok(readsAfterAssembly > 0)

  d1.reset()
  await getDb(env)
  await getDb(env)
  assert.equal(d1.revProbes(), 2)
  assert.equal(d1.tableReads(), 0)
})

test("db: 并发请求各自独立探测 revision（作用域不串台）", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  setEnvCtx(env)
  await runInDbRequestScope(() => getDb(env))

  d1.reset()
  await Promise.all([
    runInDbRequestScope(async () => {
      await getDb(env)
      await getDb(env)
    }),
    runInDbRequestScope(async () => {
      await getDb(env)
      await getDb(env)
    }),
  ])
  assert.equal(d1.revProbes(), 2)
  assert.equal(d1.tableReads(), 0)
})

test("db: rev 变化才重新装配并补齐缺失默认项", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  setEnvCtx(env)

  const db = await runInDbRequestScope(() => getDb(env))
  db.settings = db.settings.filter((s: any) => s.key !== "site_title")
  assert.equal((await saveDb(db, env)).ok, true)

  // 同一实例 rev 命中快照：不重跑补齐（补齐只在首次装配 / rev 变化时）
  d1.reset()
  const reloaded = await runInDbRequestScope(() => getDb(env))
  assert.equal(d1.revProbes(), 1)
  assert.equal(
    reloaded.settings.some((s: any) => s.key === "site_title"),
    false,
  )

  // 新实例（冷启动视角）：rev 与内存快照不一致 → 重新装配并补齐
  resetDbState()
  const fresh = await runInDbRequestScope(() => getDb(envOf(d1)))
  assert.ok(fresh.settings.some((s: any) => s.key === "site_title"))
  assert.ok(d1.tableReads() > 0)
})

// ── HTML 注入缓存 ────────────────────────────────────────────────────────

const TEMPLATE = "<html><head><title>t</title></head><body>app</body></html>"

test("index: 注入缓存命中不触发 getDb 装配", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  resetCustomHtmlCache()
  setEnvCtx(env)

  const db = await runInDbRequestScope(() => getDb(env))
  const head = db.settings.find((s: any) => s.key === "customize_head")
  const body = db.settings.find((s: any) => s.key === "customize_body")
  head.value = "<meta name='x' content='1'>"
  body.value = "<script>window.__x=1</script>"
  assert.equal((await saveDb(db, env)).ok, true)

  d1.reset()
  const html1 = await runInDbRequestScope(() => composeIndexHtml(TEMPLATE))
  assert.ok(html1.includes(head.value))
  assert.ok(html1.includes(body.value))
  // 只探测一次 revision，不装配整库
  assert.equal(d1.revProbes(), 1)
  assert.equal(d1.tableReads(), 0)

  // 第二个请求：rev 未变 → 注入缓存命中，不重新 getDb
  d1.reset()
  const html2 = await runInDbRequestScope(() => composeIndexHtml(TEMPLATE))
  assert.equal(html2, html1)
  assert.equal(d1.revProbes(), 1)
  assert.equal(d1.tableReads(), 0)

  // 同一请求内连打两次：rev 探测被请求级记忆短路
  d1.reset()
  await runInDbRequestScope(async () => {
    await composeIndexHtml(TEMPLATE)
    await composeIndexHtml(TEMPLATE)
  })
  assert.equal(d1.revProbes(), 1)
  assert.equal(d1.tableReads(), 0)

  // rev 变化 → 缓存失效并重新拼装
  head.value = "<meta name='x' content='2'>"
  assert.equal((await saveDb(db, env)).ok, true)
  d1.reset()
  const html3 = await runInDbRequestScope(() => composeIndexHtml(TEMPLATE))
  assert.notEqual(html3, html1)
  assert.ok(html3.includes("content='2'"))
  assert.equal(d1.tableReads(), 0)
})

test("index: 模板变化按 (rev + 模板) 重新拼装", async () => {
  const d1 = await preparedD1()
  const env = envOf(d1)
  resetDbState()
  resetCustomHtmlCache()
  setEnvCtx(env)

  const db = await runInDbRequestScope(() => getDb(env))
  db.settings.find((s: any) => s.key === "customize_body").value =
    "<script>window.__y=2</script>"
  assert.equal((await saveDb(db, env)).ok, true)

  const html1 = await runInDbRequestScope(() => composeIndexHtml(TEMPLATE))
  const other = "<html><head></head><body>shell</body></html>"
  const html2 = await runInDbRequestScope(() => composeIndexHtml(other))
  assert.notEqual(html1, html2)
  assert.ok(!html2.includes("app<"))
  assert.ok(html2.includes("window.__y=2"))
})
