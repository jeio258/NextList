import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"

const { logOp, queryOpLogs, clearOpLogs, flushOpLogs, getOpLogStats } =
  await import("../src/backend/internal/model/oplog")
const { D1_DDL } = await import("../src/backend/internal/model/store/schema")

function makeD1() {
  const sql = new DatabaseSync(":memory:")
  sql.exec(D1_DDL)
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

test("oplog: 纯 D1 环境下写入、查询、统计、清空", async () => {
  const d1 = makeD1()
  const env = { DB: d1 }

  await logOp(
    {
      username: "admin",
      action: "mkdir",
      paths: ["/demo/新建目录"],
      ip: "1.2.3.4",
      success: true,
    },
    env,
  )
  await flushOpLogs(env)

  const rows = d1.sql.prepare("SELECT id, ts, doc FROM nl_oplogs").all() as any[]
  assert.equal(rows.length, 1)
  const doc = JSON.parse(rows[0].doc)
  assert.equal(doc.action, "mkdir")
  assert.equal(doc.success, true)

  const queried = await queryOpLogs({}, env)
  assert.equal(queried.total, 1)
  assert.equal(queried.content[0].paths[0], "/demo/新建目录")

  const stats = await getOpLogStats(env)
  assert.equal(stats.total, 1)
  assert.equal(stats.failed, 0)
  assert.equal(stats.unique_users, 1)

  await clearOpLogs(env)
  const after = d1.sql.prepare("SELECT COUNT(*) AS n FROM nl_oplogs").all() as any[]
  assert.equal(Number(after[0].n), 0)
})
