import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const cwd = process.cwd()
let dir = ""

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-startup-"))
  process.chdir(dir)
  vi.stubEnv("NEXT_RUNTIME", "nodejs")
  vi.resetModules()
})

afterEach(() => {
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe("server start", () => {
  it("writes the internal token before any request, so a fresh desktop window isn't locked out after Wi-Fi is turned on", async () => {
    const tokenFile = path.join(dir, "data", ".internal-token")
    expect(fs.existsSync(tokenFile)).toBe(false)

    // What the desktop app does before loading its window: wait for the server to start.
    const { register } = await import("@/instrumentation")
    await register()

    // The window reads the token file once, the first time it sends a request.
    expect(fs.existsSync(tokenFile)).toBe(true)
    const windowToken = fs.readFileSync(tokenFile, "utf8").trim()

    // Wi-Fi is turned on from the window, and the server restarts bound wide.
    const access = await import("@/lib/access")
    access.writeAccess({ lan: true, pin: access.hashPin("test-pin") })
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
    expect(access.pinRequired()).toBe(true)

    expect(access.hasAccess({ token: windowToken })).toBe(true)
    // Without the token, the window would get the PIN page.
    expect(access.hasAccess({})).toBe(false)
  })
})
