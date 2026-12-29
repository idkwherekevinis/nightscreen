import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-setup-"))
  process.env.NIGHTSCREEN_DATA_DIR = dir
})

afterEach(() => {
  delete process.env.NIGHTSCREEN_DATA_DIR
  fs.rmSync(dir, { recursive: true, force: true })
})

const { GET: status } = await import("@/app/api/setup/status/route")
const { GET: commands } = await import("@/app/api/setup/commands/route")
const { GET: token } = await import("@/app/api/setup/token/route")
const { PUT: autostart } = await import("@/app/api/setup/autostart/route")
const { OPTIONS: preflight } = await import("@/app/api/setup/status/route")
const { pairingToken } = await import("@/lib/setup")

function req(url: string, init: RequestInit & { host?: string } = {}) {
  const headers = new Headers(init.headers)
  headers.set("host", init.host ?? "localhost:3847")
  return new Request(url, { ...init, headers })
}

describe("setup API", () => {
  it("returns the one-liners", async () => {
    const res = await commands(req("http://localhost:3847/api/setup/commands"))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.macos.oneLiner).toBe("curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash")
    expect(body.linux.oneLiner).toBe("curl -fsSL https://nightscreen.wherekevin.is/setup.sh | bash")
    expect(body.windows.oneLiner).toBe("irm https://nightscreen.wherekevin.is/setup.ps1 | iex")
  })

  it("refuses a non-localhost host", async () => {
    const res = await status(req("http://192.168.1.5:3847/api/setup/status", { host: "192.168.1.5:3847" }))
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      error: { code: "localhost_only", message: expect.any(String) },
    })
  })

  it("allows the hosted origin and answers private network preflight", async () => {
    const res = await preflight(
      req("http://localhost:3847/api/setup/status", {
        method: "OPTIONS",
        headers: {
          origin: "https://nightscreen.wherekevin.is",
          "access-control-request-private-network": "true",
        },
      }),
    )
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-origin")).toBe("https://nightscreen.wherekevin.is")
    expect(res.headers.get("access-control-allow-private-network")).toBe("true")
  })

  it("does not allow another origin", async () => {
    const res = await preflight(
      req("http://localhost:3847/api/setup/status", {
        method: "OPTIONS",
        headers: { origin: "https://evil.example", "access-control-request-private-network": "true" },
      }),
    )
    expect(res.status).toBe(403)
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
    expect(res.headers.get("access-control-allow-private-network")).toBeNull()
  })

  it("requires the pairing token to change autostart", async () => {
    const res = await autostart(
      req("http://localhost:3847/api/setup/autostart", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      }),
    )
    expect(res.status).toBe(401)
    expect((await res.json()).error.code).toBe("pairing_required")
  })

  it("lets the local page read the token but not the hosted page", async () => {
    const local = await token(req("http://localhost:3847/api/setup/token", { headers: { origin: "http://localhost:3847" } }))
    expect(local.status).toBe(200)
    expect((await local.json()).token).toBe(pairingToken())

    const hosted = await token(
      req("http://localhost:3847/api/setup/token", { headers: { origin: "https://nightscreen.wherekevin.is" } }),
    )
    expect(hosted.status).toBe(403)
  })
})
