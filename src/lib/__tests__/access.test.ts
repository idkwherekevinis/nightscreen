import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const cwd = process.cwd()
let dir = ""

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-access-"))
  process.chdir(dir)
  vi.resetModules()
})

afterEach(() => {
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

async function load() {
  return import("@/lib/access")
}

describe("access", () => {
  it("is locked down on a fresh install", async () => {
    const access = await load()
    expect(access.readAccess()).toEqual({ lan: false, pin: null })
    // Off, the server listens on loopback only, so every request is local.
    expect(access.hasAccess({})).toBe(true)
    const { bindHost } = await import("../../../scripts/bind-host.cjs")
    expect(bindHost(path.join(dir, "data"))).toBe("127.0.0.1")
  })

  it("never turns Wi-Fi access on without a PIN, even from a hand-edited file", async () => {
    const access = await load()
    fs.mkdirSync(path.join(dir, "data"), { recursive: true })
    fs.writeFileSync(path.join(dir, "data", "access.json"), JSON.stringify({ lan: true }))
    expect(access.readAccess().lan).toBe(false)
    const { bindHost } = await import("../../../scripts/bind-host.cjs")
    expect(bindHost(path.join(dir, "data"))).toBe("127.0.0.1")
  })

  it("listens on the Wi-Fi only when access is on", async () => {
    const access = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("4321") })
    const { bindHost } = await import("../../../scripts/bind-host.cjs")
    expect(bindHost(path.join(dir, "data"))).toBe("0.0.0.0")
  })

  it("needs the right cookie or the internal token when the server is bound wide", async () => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
    const access = await load()
    const pin = access.hashPin("4321")
    access.writeAccess({ lan: true, pin })
    expect(access.hasAccess({})).toBe(false)
    expect(access.hasAccess({ cookie: "nope" })).toBe(false)
    expect(access.hasAccess({ cookie: access.accessCookieValue(access.hashPin("4321")) })).toBe(false)
    expect(access.hasAccess({ cookie: access.accessCookieValue(pin) })).toBe(true)
    expect(access.hasAccess({ token: "nope" })).toBe(false)
    expect(access.hasAccess({ token: access.internalToken() })).toBe(true)
    expect(access.pinMatches(" 4321 ", pin)).toBe(true)
    expect(access.pinMatches("432", pin)).toBe(false)
  })

  it("stores the PIN only as a salted hash", async () => {
    const access = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("987654") })
    const file = path.join(dir, "data", "access.json")
    expect(fs.readFileSync(file, "utf8")).not.toContain("987654")
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(access.hashPin("987654").hash).not.toBe(access.hashPin("987654").hash)
  })

  it("keeps the internal token private and stable across restarts", async () => {
    const first = (await load()).internalToken()
    const file = path.join(dir, "data", ".internal-token")
    // Windows has no Unix file modes to check.
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    vi.resetModules()
    expect((await load()).internalToken()).toBe(first)
  })

  it("slows down after five wrong PINs in a minute", async () => {
    const access = await load()
    const now = 1_000_000
    for (let i = 0; i < 5; i++) {
      expect(access.retryAfterSeconds(now)).toBe(0)
      access.recordFailure(now)
    }
    expect(access.retryAfterSeconds(now + 1000)).toBe(59)
    expect(access.retryAfterSeconds(now + 60_000)).toBe(0)
    access.recordFailure(now)
    access.resetFailures()
    expect(access.retryAfterSeconds(now)).toBe(0)
  })

  it("doubles the wait for each wrong PIN after five, up to an hour", async () => {
    const access = await load()
    let now = 1_000_000
    for (let i = 0; i < 5; i++) expect(access.reserveAttempt(now)).toBe(0)
    expect(access.reserveAttempt(now)).toBe(60)
    now += 60_000
    expect(access.reserveAttempt(now)).toBe(0) // the 6th try, counted
    expect(access.retryAfterSeconds(now)).toBe(120)
    now += 120_000
    expect(access.reserveAttempt(now)).toBe(0)
    expect(access.retryAfterSeconds(now)).toBe(240)
    for (let i = 0; i < 10; i++) access.recordFailure(now)
    expect(access.retryAfterSeconds(now)).toBe(3600)
    // A quiet day forgets the streak.
    expect(access.retryAfterSeconds(now + 25 * 3600_000)).toBe(0)
    expect(access.reserveAttempt(now + 25 * 3600_000)).toBe(0)
    expect(access.retryAfterSeconds(now + 25 * 3600_000)).toBe(0)
  })
})
