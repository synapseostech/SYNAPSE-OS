import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { hashPassword, verifyPassword } from "./password.ts"

describe("production password hashing", () => {
  it("hashes with bcrypt cost 12 and verifies through the normal path", async () => {
    const password = "E2eAccept!2345"
    const hash = await hashPassword(password)
    assert.match(hash, /^\$2[aby]\$12\$/)
    assert.equal(await verifyPassword(password, hash), true)
    assert.equal(await verifyPassword("wrong-password", hash), false)
  })
})

describe("breached-password check (HaveIBeenPwned range API)", async () => {
  const { createHash } = await import("node:crypto")
  const { isPasswordBreached, validateNewPassword, BREACHED_PASSWORD_ERROR, PWNED_RANGE_URL } = await import("./password.ts")
  const sha1 = (p: string) => createHash("sha1").update(p).digest("hex").toUpperCase()

  function rangeFetch(lines: string[], seen: string[] = []) {
    return (async (url: string) => {
      seen.push(url)
      return new Response(lines.join("\r\n"), { status: 200 })
    }) as unknown as typeof fetch
  }

  it("sends only the 5-character hash prefix and finds a listed suffix", async () => {
    const pw = "Password1!"
    const h = sha1(pw)
    const seen: string[] = []
    const hit = await isPasswordBreached(pw, { fetchImpl: rangeFetch([`${h.slice(5)}:42`], seen) })
    assert.equal(hit, true)
    assert.deepEqual(seen, [`${PWNED_RANGE_URL}${h.slice(0, 5)}`])
    assert.ok(!seen[0].includes(h.slice(5)), "suffix must never be sent")
  })

  it("ignores padding rows with a zero count", async () => {
    const pw = "Unlisted#2026x"
    assert.equal(await isPasswordBreached(pw, { fetchImpl: rangeFetch([`${sha1(pw).slice(5)}:0`]) }), false)
  })

  it("fails open when the service errors or times out", async () => {
    const failing = (async () => { throw new Error("offline") }) as unknown as typeof fetch
    assert.equal(await isPasswordBreached("Password1!", { fetchImpl: failing }), false)
    const hanging = ((_u: string, init: RequestInit) => new Promise((_r, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
    })) as unknown as typeof fetch
    assert.equal(await isPasswordBreached("Password1!", { fetchImpl: hanging, timeoutMs: 50 }), false)
  })

  it("validateNewPassword: strength first, then the breach check", async () => {
    let called = false
    const spy = (async () => { called = true; return new Response("", { status: 200 }) }) as unknown as typeof fetch
    const weak = await validateNewPassword("short", { fetchImpl: spy })
    assert.equal(weak.valid, false)
    assert.equal(called, false, "no network call for a password that already fails the rules")

    const pw = "Password1!"
    const breached = await validateNewPassword(pw, { fetchImpl: rangeFetch([`${sha1(pw).slice(5)}:9`]) })
    assert.deepEqual(breached, { valid: false, errors: [BREACHED_PASSWORD_ERROR] })

    const ok = await validateNewPassword("Kx9!unlisted-river", { fetchImpl: rangeFetch([]) })
    assert.deepEqual(ok, { valid: true, errors: [] })
  })
})
