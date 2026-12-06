import test from "node:test"
import assert from "node:assert/strict"
import { resetDbState } from "../src/backend/internal/model/db"
import { resetLoginFailureCache } from "../src/backend/server/auth"

const { default: app } = await import("../src/backend/index")

class FakeKV {
  map = new Map<string, string>()
  async get(key: string, _type?: any) {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  async put(key: string, value: string, _opts?: any) {
    this.map.set(key, value)
  }
  async delete(key: string) {
    this.map.delete(key)
  }
  failureKeys() {
    return [...this.map.keys()].filter((k) => k.startsWith("login_fail:"))
  }
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as any

function makeEnv() {
  const kv = new FakeKV()
  return { kv, env: { NEXTLIST_KV: kv } }
}

async function login(
  env: any,
  ip: string,
  password: string,
  username = "admin",
) {
  const res = await app.fetch(
    new Request("http://localhost/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "CF-Connecting-IP": ip,
      },
      body: JSON.stringify({ username, password }),
    }),
    env,
    ctx,
  )
  return { status: res.status, body: (await res.json()) as any }
}

test("同一 IP 连续失败 5 次后只挡错误口令：正确口令仍可登录", async () => {
  resetDbState()
  resetLoginFailureCache()
  const { env } = makeEnv()
  const ip = "10.0.0.1"

  for (let i = 0; i < 4; i++) {
    const res = await login(env, ip, `wrong-${i}`)
    assert.equal(res.status, 401)
  }
  // 第 5 次失败即触发锁定，本次响应码变为 429
  const locked = await login(env, ip, "wrong-5")
  assert.equal(locked.status, 429)
  assert.equal(
    locked.body.message,
    "Too many login attempts. Please try again later.",
  )

  // 锁只抬高错误口令的响应码；正确口令必须能进（否则可被锁死）
  const correct = await login(env, ip, "admin")
  assert.equal(correct.status, 200)
})

test("跨 IP 打满全局计数后，正确密码仍可登录（软锁）", async () => {
  resetDbState()
  resetLoginFailureCache()
  const { kv, env } = makeEnv()

  for (let i = 0; i < 19; i++) {
    const res = await login(env, `10.9.${i}.1`, "wrong")
    assert.equal(res.status, 401)
  }
  // 第 20 次失败触发全局软锁，本次请求即返回 429
  assert.equal((await login(env, "10.9.19.1", "wrong")).status, 429)
  assert.equal(
    kv.failureKeys().some((k) => k.includes("__global__")),
    true,
  )

  const wrongFresh = await login(env, "10.99.0.1", "wrong")
  assert.equal(wrongFresh.status, 429)

  const correctFresh = await login(env, "10.99.0.2", "admin")
  assert.equal(correctFresh.status, 200)
  assert.equal(Boolean(correctFresh.body?.data?.token), true)
  const keys = kv.failureKeys()
  assert.equal(
    keys.some((k) => k.includes("__global__")),
    false,
  )
  assert.equal(
    keys.some((k) => k.includes("10.99.0.2|admin")),
    false,
  )
})

test("登录成功后清空失败计数，后续错误密码回到 401", async () => {
  resetDbState()
  resetLoginFailureCache()
  const { kv, env } = makeEnv()
  const ip = "10.0.0.9"

  for (let i = 0; i < 4; i++) {
    assert.equal((await login(env, ip, "wrong")).status, 401)
  }
  assert.equal((await login(env, ip, "admin")).status, 200)
  const keys = kv.failureKeys()
  assert.equal(
    keys.some((k) => k.includes("__global__")),
    false,
  )
  assert.equal(
    keys.some((k) => k.includes("10.99.0.2|admin")),
    false,
  )

  assert.equal((await login(env, ip, "wrong-again")).status, 401)
})
