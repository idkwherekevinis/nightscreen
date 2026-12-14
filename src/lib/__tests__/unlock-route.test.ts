import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const cwd = process.cwd()
let dir = ""

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-unlock-"))
  process.chdir(dir)
  vi.resetModules()
})

afterEach(() => {
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://tv.local:3847/api/unlock", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: "tv.local:3847", Origin: "http://tv.local:3847", ...headers },
    body: JSON.stringify(body),
  })
}

describe("POST /api/unlock", () => {
  it("sets the access cookie for the right PIN", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "2468")
    const { POST } = await import("@/app/api/unlock/route")
    const { accessCookieValue } = await import("@/lib/access")
    const res = await POST(post({ pin: "2468" }))
    expect(res.status).toBe(200)
    const cookie = res.headers.get("set-cookie") ?? ""
    expect(cookie).toContain(`ns_access=${accessCookieValue("2468")}`)
    expect(cookie).toContain("HttpOnly")
    expect(cookie).toContain("SameSite=Strict")
  })

  it("refuses a wrong PIN, then slows down", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "2468")
    const { POST } = await import("@/app/api/unlock/route")
    for (let i = 0; i < 5; i++) {
      const res = await POST(post({ pin: "0000" }))
      expect(res.status).toBe(401)
      expect(res.headers.get("set-cookie")).toBeNull()
    }
    const locked = await POST(post({ pin: "2468" }))
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0)
  })

  it("refuses a request from another site", async () => {
    vi.stubEnv("NIGHTSCREEN_PIN", "2468")
    const { POST } = await import("@/app/api/unlock/route")
    const res = await POST(post({ pin: "2468" }, { Origin: "https://evil.example" }))
    expect(res.status).toBe(403)
  })
})
