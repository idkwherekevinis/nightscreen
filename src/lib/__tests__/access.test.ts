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
  it("lets everything through when no PIN is set", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "")
    const access = await load()
    expect(access.accessPin()).toBeNull()
    expect(access.hasAccess({})).toBe(true)
    // No token file is made when nobody needs one.
    expect(fs.existsSync(path.join(dir, "data", ".internal-token"))).toBe(false)
  })

  it("needs the right cookie or the internal token when a PIN is set", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "4321")
    const access = await load()
    expect(access.hasAccess({})).toBe(false)
    expect(access.hasAccess({ cookie: "nope" })).toBe(false)
    expect(access.hasAccess({ cookie: access.accessCookieValue("1234") })).toBe(false)
    expect(access.hasAccess({ cookie: access.accessCookieValue("4321") })).toBe(true)
    expect(access.hasAccess({ token: "nope" })).toBe(false)
    expect(access.hasAccess({ token: access.internalToken() })).toBe(true)
    expect(access.pinMatches(" 4321 ", "4321")).toBe(true)
    expect(access.pinMatches("432", "4321")).toBe(false)
  })

  it("keeps the internal token private and stable across restarts", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "4321")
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

  it("warns once about a PIN shorter than six characters, and still uses it", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "2468")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const access = await load()
    expect(access.accessPin()).toBe("2468")
    access.accessPin()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
