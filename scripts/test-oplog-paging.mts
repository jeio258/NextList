import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"

const { logOp, queryOpLogs, getOpLogStats } = await import(
  "../src/backend/internal/model/oplog"
)

function makeD1() {
  const sql = new DatabaseSync(":memory:")
  sql.exec(
    "CREATE TABLE IF NOT EXISTS nl_oplogs (id TEXT PRIMARY KEY, ts TEXT NOT NULL, doc TEXT NOT NULL)",
  )
  const stmt = (q: string, args: any[] = []) => ({
    run: () => sql.prepare(q).run(...args),
    all: () => ({ results: sql.prepare(q).all(...args) }),
    first: () => sql.prepare(q).all(...args)[0] ?? null,
  })
  return {
    sql,
    prepare(q: string) {
      return { bind: (...a: any[]) => stmt(q, a), ...stmt(q) }
    },
    async batch(list: any[]) {
      sql.exec("BEGIN")
      try {
        const out = list.map((s) => s.run())
        sql.exec("COMMIT")
        return out
      } catch (err) {
        sql.exec("ROLLBACK")
        throw err
      }
    },
    async exec(q: string) {
      sql.exec(q)
    },
  }
}

function todayAt(minutes: number): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return new Date(d.getTime() + minutes * 60_000).toISOString()
}

const OLD = "2000-01-01T00:00:00.000Z"
const T1 = todayAt(60)
const T2 = todayAt(61)
const T3 = todayAt(62)
const T4 = todayAt(63)

test("oplog: D1 SQL 分页、筛选、统计与响应结构", async () => {
  const d1 = makeD1()
  const env = { DB: d1 }

  const entries = [
    {
      timestamp: OLD,
      username: "alice",
      action: "upload",
      paths: ["/docs/report.pdf"],
      success: true,
    },
    {
      timestamp: T1,
      username: "alice",
      action: "upload",
      paths: ["/docs/a.pdf"],
      success: true,
    },
    {
      timestamp: T2,
      username: "bob",
      action: "remove",
      paths: ["/docs/old.txt"],
      success: false,
      error: "object not found",
    },
    {
      timestamp: T3,
      username: "alice",
      action: "mkdir",
      paths: ["/new/目录"],
      success: true,
    },
    {
      timestamp: T4,
      username: "carol",
      action: "copy",
      paths: ["/docs/copy.pdf"],
      success: true,
    },
  ]
  for (const entry of entries) await logOp(entry, env)

  const stored = d1.sql.prepare("SELECT COUNT(*) AS n FROM nl_oplogs").all() as any[]
  assert.equal(Number(stored[0].n), 5)

  const page1 = await queryOpLogs({ page: 1, per_page: 2 }, env)
  const page2 = await queryOpLogs({ page: 2, per_page: 2 }, env)
  const page3 = await queryOpLogs({ page: 3, per_page: 2 }, env)

  assert.equal(page1.total, 5)
  assert.equal(page2.total, 5)
  assert.equal(page3.total, 5)
  assert.deepEqual(
    page1.content.map((l) => l.username),
    ["carol", "alice"],
  )
  assert.deepEqual(
    page2.content.map((l) => l.username),
    ["bob", "alice"],
  )
  assert.deepEqual(
    page3.content.map((l) => l.username),
    ["alice"],
  )
  assert.deepEqual(
    page1.content.map((l) => l.timestamp),
    [T4, T3],
  )
  const ids = [...page1.content, ...page2.content, ...page3.content].map(
    (l) => l.id,
  )
  assert.equal(new Set(ids).size, 5)

  const byUsername = await queryOpLogs({ username: "ALICE" }, env)
  assert.equal(byUsername.total, 3)
  assert.ok(byUsername.content.every((l) => l.username === "alice"))

  const byAction = await queryOpLogs({ action: "REMOVE" }, env)
  assert.equal(byAction.total, 1)
  assert.equal(byAction.content[0].username, "bob")

  const byPath = await queryOpLogs({ keyword: "REPORT.PDF" }, env)
  assert.equal(byPath.total, 1)
  assert.equal(byPath.content[0].timestamp, OLD)

  const byUnicodePath = await queryOpLogs({ keyword: "目录" }, env)
  assert.equal(byUnicodePath.total, 1)
  assert.equal(byUnicodePath.content[0].action, "mkdir")

  const byError = await queryOpLogs({ keyword: "object not found" }, env)
  assert.equal(byError.total, 1)
  assert.equal(byError.content[0].username, "bob")

  const bySuccess = await queryOpLogs({ success: false }, env)
  assert.equal(bySuccess.total, 1)
  assert.equal(bySuccess.content[0].action, "remove")

  const byStart = await queryOpLogs({ start_time: "2001-01-01T00:00:00.000Z" }, env)
  assert.equal(byStart.total, 4)

  const byEnd = await queryOpLogs({ end_time: "2001-01-01T00:00:00.000Z" }, env)
  assert.equal(byEnd.total, 1)
  assert.equal(byEnd.content[0].timestamp, OLD)

  const byRange = await queryOpLogs({ start_time: OLD, end_time: OLD }, env)
  assert.equal(byRange.total, 1)

  const combined = await queryOpLogs(
    { username: "alice", action: "upload", success: true },
    env,
  )
  assert.equal(combined.total, 2)

  const beyond = await queryOpLogs({ page: 9, per_page: 2 }, env)
  assert.equal(beyond.total, 5)
  assert.equal(beyond.content.length, 0)

  const all = await queryOpLogs({}, env)
  assert.deepEqual(Object.keys(all).sort(), ["content", "total"])
  assert.equal(all.total, 5)
  assert.equal(all.content.length, 5)
  assert.deepEqual(
    (all.content[0] as any).paths,
    ["/docs/copy.pdf"],
  )

  const stats = await getOpLogStats(env)
  assert.deepEqual(Object.keys(stats).sort(), [
    "failed",
    "today",
    "total",
    "unique_users",
  ])
  assert.deepEqual(stats, {
    total: 5,
    today: 4,
    failed: 1,
    unique_users: 3,
  })

  assert.equal("KV" in env, false)
})

test("oplog: /admin 路由在纯 D1 下保持响应结构", async () => {
  const { Hono } = await import("hono")
  const { sign } = await import("hono/jwt")
  const { adminRouter } = await import("../src/backend/server/admin")

  const d1 = makeD1()
  const secret = "oplog-paging-test-secret-0123456789abcdef"
  const env = { DB: d1, JWT_SECRET: secret }
  for (const [i, username] of ["u1", "u2", "u3"].entries()) {
    await logOp(
      {
        timestamp: todayAt(100 + i),
        username,
        action: i === 1 ? "remove" : "upload",
        paths: [`/http/${i}.txt`],
        success: i !== 1,
      },
      env,
    )
  }

  const now = Math.floor(Date.now() / 1000)
  const token = await sign(
    { id: 1, username: "admin", role: 2, iat: now, exp: now + 600 },
    secret,
    "HS256",
  )
  const app = new Hono()
  app.route("/", adminRouter)
  const headers = { Authorization: `Bearer ${token}` }

  const listRes = await app.request(
    "/oplog/list?page=1&per_page=2&action=upload",
    { headers },
    env,
  )
  const listBody: any = await listRes.json()
  assert.equal(listBody.code, 200)
  assert.deepEqual(Object.keys(listBody.data).sort(), ["content", "total"])
  assert.equal(listBody.data.total, 2)
  assert.equal(listBody.data.content.length, 2)

  const statsRes = await app.request("/oplog/stats", { headers }, env)
  const statsBody: any = await statsRes.json()
  assert.equal(statsBody.code, 200)
  assert.deepEqual(Object.keys(statsBody.data).sort(), [
    "failed",
    "today",
    "total",
    "unique_users",
  ])
  assert.deepEqual(statsBody.data, {
    total: 3,
    today: 3,
    failed: 1,
    unique_users: 3,
  })
})
