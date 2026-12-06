import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"

const { kvGetText, kvPutText, kvGetJson, kvPutJson, kvRemove, kvAvailable } =
  await import("../src/backend/internal/model/kv")

function makeD1() {
  const sql = new DatabaseSync(":memory:")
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
      const out = list.map((s) => s.run())
      return out
    },
    async exec(q: string) {
      sql.exec(q)
    },
  }
}

test("小键：纯 D1 环境下读写/JSON/删除/可用性", async () => {
  const d1 = makeD1()
  const env = { DB: d1 }

  assert.equal(await kvAvailable(env), true)
  assert.equal(await kvGetText("absent", env), null)

  assert.equal(await kvPutText("login_fail:1.2.3.4|admin", '{"n":1}', env), true)
  assert.equal(await kvGetText("login_fail:1.2.3.4|admin", env), '{"n":1}')

  assert.equal(await kvPutJson("nextlist_revoked_tokens", [{ jti: "x" }], env), true)
  assert.deepEqual(await kvGetJson("nextlist_revoked_tokens", env), [{ jti: "x" }])

  await kvRemove("login_fail:1.2.3.4|admin", env)
  assert.equal(await kvGetText("login_fail:1.2.3.4|admin", env), null)

  // 带 TTL 的键应写入 exp
  await kvPutText("ttl-key", "v", env, { expirationTtl: 60 })
  const row = d1.sql
    .prepare("SELECT exp FROM nl_kv WHERE k = ?")
    .all("ttl-key") as any[]
  assert.equal(Number(row[0].exp) > Math.floor(Date.now() / 1000), true)
})
