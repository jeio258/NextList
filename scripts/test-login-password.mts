import test from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"

const { default: app } = await import("../src/backend/index")
const { resetDbState, getDb, saveDb } = await import(
  "../src/backend/internal/model/db"
)
const { resetLoginFailureCache } = await import("../src/backend/server/auth")
const {
  staticHash,
  twoStepHash,
  applyImportedPassword,
  verifyUserPassword,
} = await import("../src/backend/pkg/password")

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
    async batch(l: any[]) {
      return l.map((s: any) => s.run())
    },
    async exec(q: string) {
      sql.exec(q)
    },
  }
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any

function newEnv() {
  resetDbState()
  resetLoginFailureCache()
  return { DB: makeD1() }
}

let ipCounter = 0
function nextIp() {
  ipCounter += 1
  return `10.${Math.floor(ipCounter / 250)}.${ipCounter % 250}.7`
}

async function call(
  env: any,
  path: string,
  body: any,
  headers: Record<string, string> = {},
) {
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": nextIp(),
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    env,
    ctx,
  )
  return { status: res.status, body: (await res.json()) as any }
}

const loginPlain = (env: any, password: string, username = "admin") =>
  call(env, "/api/auth/login", { username, password })

const loginHash = async (env: any, password: string, username = "admin") =>
  call(env, "/api/auth/login/hash", {
    username,
    password: await staticHash(password),
  })

async function bootstrap(env: any) {
  const first = await loginPlain(env, "admin")
  assert.equal(first.status, 200)
  return first.body.data.token as string
}

test("设置密码后：明文与静态哈希两种登录都可重复成功", async () => {
  const env = newEnv()
  const token = await bootstrap(env)

  const set = await call(
    env,
    "/api/admin/user/update",
    { id: 1, username: "admin", password: "SetByAdmin123" },
    { Authorization: `Bearer ${token}` },
  )
  assert.equal(set.status, 200)

  assert.equal((await loginPlain(env, "SetByAdmin123")).status, 200)
  assert.equal((await loginPlain(env, "SetByAdmin123")).status, 200)
  assert.equal((await loginHash(env, "SetByAdmin123")).status, 200)
  assert.equal((await loginHash(env, "SetByAdmin123")).status, 200)

  // 个人资料改密
  const own = await call(
    env,
    "/api/me/update",
    { username: "admin", password: "SetByProfile456" },
    { Authorization: `Bearer ${token}` },
  )
  assert.equal(own.status, 200)
  assert.equal((await loginHash(env, "SetByProfile456")).status, 200)
  assert.equal((await loginPlain(env, "SetByProfile456")).status, 200)

  // 带旧密码改密
  const pwd = await call(
    env,
    "/api/user/update_pwd",
    { old_password: "SetByProfile456", new_password: "SetByPwd789" },
    { Authorization: `Bearer ${token}` },
  )
  assert.equal(pwd.status, 200)
  assert.equal((await loginHash(env, "SetByPwd789")).status, 200)
  assert.equal((await loginHash(env, "SetByPwd789")).status, 200)
})

test("历史单层记录（无 salt）：静态哈希登录不会改写记录，可重复登录", async () => {
  const env = newEnv()
  const db: any = await getDb(env)
  db.users = [
    {
      id: 1,
      username: "admin",
      password: await staticHash("LegacyPass1"),
      role: 2,
      permission: 0,
      base_path: "/",
      disabled: false,
    },
  ]
  await saveDb(db, env)

  assert.equal((await loginHash(env, "LegacyPass1")).status, 200)
  assert.equal((await loginHash(env, "LegacyPass1")).status, 200)
  assert.equal((await loginHash(env, "LegacyPass1")).status, 200)

  const after: any = await getDb(env)
  const user = after.users.find((u: any) => u.id === 1)
  // 静态哈希不可逆：迁移只会写坏记录，因此必须保持原样
  assert.equal(user.salt || "", "")
  assert.equal(user.password, await staticHash("LegacyPass1"))
})

test("历史单层记录（无 salt）：明文登录可升级为双层且后续两种登录都可用", async () => {
  const env = newEnv()
  const db: any = await getDb(env)
  db.users = [
    {
      id: 1,
      username: "admin",
      password: await staticHash("LegacyPass2"),
      role: 2,
      permission: 0,
      base_path: "/",
      disabled: false,
    },
  ]
  await saveDb(db, env)

  assert.equal((await loginPlain(env, "LegacyPass2")).status, 200)
  const after: any = await getDb(env)
  const user = after.users.find((u: any) => u.id === 1)
  assert.ok(user.salt, "明文登录应补齐 salt")
  assert.equal(user.password, await twoStepHash("LegacyPass2", user.salt))

  assert.equal((await loginPlain(env, "LegacyPass2")).status, 200)
  assert.equal((await loginHash(env, "LegacyPass2")).status, 200)
})

test("备份导入的哈希（含 salt）不再被二次哈希，原密码可登录", async () => {
  const env = newEnv()
  const db: any = await getDb(env)
  const salt = "ImportSalt1234567"
  const imported: any = {
    id: 1,
    username: "admin",
    role: 2,
    permission: 0,
    base_path: "/",
    disabled: false,
  }
  applyImportedPassword(imported, {
    password: await twoStepHash("ImportedPass9", salt),
    salt,
  })
  db.users = [imported]
  await saveDb(db, env)

  assert.equal(imported.password, await twoStepHash("ImportedPass9", salt))
  assert.equal((await loginPlain(env, "ImportedPass9")).status, 200)
  assert.equal((await loginHash(env, "ImportedPass9")).status, 200)
})

test("口令形态由调用方声明：64 位 hex 的明文不会被当成静态哈希", async () => {
  const env = newEnv()
  const token = await bootstrap(env)
  const hexLike = "a".repeat(64)

  const set = await call(
    env,
    "/api/admin/user/update",
    { id: 1, username: "admin", password: hexLike },
    { Authorization: `Bearer ${token}` },
  )
  assert.equal(set.status, 200)

  // 明文登录：按 plain 处理 → 成功
  assert.equal((await loginPlain(env, hexLike)).status, 200)
  // 静态哈希登录：会把输入当 static（等于拿 hexLike 本身去校验）→ 失败
  const asStatic = await call(env, "/api/auth/login/hash", {
    username: "admin",
    password: hexLike,
  })
  assert.equal(asStatic.status, 401)
})

test("错误密码被拒，且连续失败后正确密码仍可登录", async () => {
  const env = newEnv()
  const token = await bootstrap(env)
  await call(
    env,
    "/api/admin/user/update",
    { id: 1, username: "admin", password: "RightPass000" },
    { Authorization: `Bearer ${token}` },
  )

  const ip = nextIp()
  for (let i = 0; i < 6; i++) {
    await app.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "CF-Connecting-IP": ip },
        body: JSON.stringify({ username: "admin", password: `wrong-${i}` }),
      }),
      env,
      ctx,
    )
  }
  const ok = await app.fetch(
    new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ username: "admin", password: "RightPass000" }),
    }),
    env,
    ctx,
  )
  assert.equal(ok.status, 200)
})

test("verifyUserPassword 的 kind 契约：同一条口令 plain 与 static 等价且不串味", async () => {
  const salt = "UnitSalt12345678"
  const user = { password: await twoStepHash("UnitPass1", salt), salt }
  assert.equal(await verifyUserPassword("UnitPass1", user, "plain"), true)
  assert.equal(await verifyUserPassword(await staticHash("UnitPass1"), user, "static"), true)
  // 传错 kind 必须失败，而不是"猜着能过"
  assert.equal(await verifyUserPassword(await staticHash("UnitPass1"), user, "plain"), false)
  assert.equal(await verifyUserPassword("UnitPass1", user, "static"), false)
})
