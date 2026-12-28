import fs from "fs"
import os from "os"
import path from "path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

// A phone on the Wi-Fi: not loopback, no internal token. Requests go through
// the proxy first, as they do in the running server, then the route.

const cwd = process.cwd()
let dir = ""

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-lan-"))
  process.chdir(dir)
  vi.resetModules()
  vi.doMock("@/lib/lan", async (importOriginal) => {
    const real = await importOriginal<typeof import("@/lib/lan")>()
    return { ...real, isAllowedHost: () => true, lanAddresses: () => ["192.168.1.20"] }
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
  vi.doUnmock("@/lib/lan")
})

const HOST = "192.168.1.20:3847"

function request(
  pathname: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; host?: string } = {},
) {
  const host = init.host ?? HOST
  return new NextRequest(`http://${host}${pathname}`, {
    method: init.method ?? "GET",
    headers: {
      host,
      ...(init.body === undefined ? {} : { "content-type": "application/json", origin: `http://${host}` }),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
}

async function load() {
  const { proxy } = await import("@/proxy")
  const access = await import("@/lib/access")
  const unlock = await import("@/app/api/unlock/route")
  const accessRoute = await import("@/app/api/access/route")
  return { proxy, access, unlock, accessRoute }
}

/** True when the proxy lets the request through to its route. */
const passes = (res: Response) => res.headers.get("x-middleware-next") === "1"

describe("Wi-Fi access on, PIN set", () => {
  beforeEach(() => {
    // Restarted: the process is actually listening on the wide bind.
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
  })

  it("refuses an unauthenticated phone on protected routes, and lets it in after the right PIN", async () => {
    const { proxy, access, unlock } = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("246810") })

    const addFolder = (headers?: Record<string, string>) =>
      request("/api/sources", { method: "POST", body: { path: "/tmp" }, headers })
    const control = (headers?: Record<string, string>) =>
      request("/api/tv", { method: "POST", body: { action: "stop" }, headers })
    for (const make of [
      addFolder,
      control,
      () => request("/api/status"),
      // Host is not the remote address. Bound wide, this still needs the PIN.
      () => request("/api/status", { host: "127.0.0.1:3847" }),
      // Setup trusts a loopback Host, which a phone can fake. The PIN still applies.
      () => request("/api/setup/token", { host: "localhost:3847" }),
      () => request("/api/setup/update", { method: "POST", body: {}, host: "127.0.0.1:3847" }),
    ]) {
      const res = proxy(make())
      expect(passes(res)).toBe(false)
      expect(res.status).toBe(401)
    }

    const wrong = await unlock.POST(request("/api/unlock", { method: "POST", body: { pin: "000000" } }))
    expect(wrong.status).toBe(401)
    expect(wrong.headers.get("set-cookie")).toBeNull()

    const right = await unlock.POST(request("/api/unlock", { method: "POST", body: { pin: "246810" } }))
    expect(right.status).toBe(200)
    const cookie = (right.headers.get("set-cookie") ?? "").split(";")[0]!
    for (const make of [addFolder, control]) {
      expect(passes(proxy(make({ cookie })))).toBe(true)
    }
  })

  it("stops accepting an old unlock after the PIN changes", async () => {
    const { proxy, access, unlock } = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("246810") })
    const right = await unlock.POST(request("/api/unlock", { method: "POST", body: { pin: "246810" } }))
    const cookie = (right.headers.get("set-cookie") ?? "").split(";")[0]!
    access.writeAccess({ lan: true, pin: access.hashPin("135790") })
    expect(passes(proxy(request("/api/status", { headers: { cookie } })))).toBe(false)
  })

  it("lets a phone that knows the PIN use the panel but not change Wi-Fi access or the PIN", async () => {
    const { proxy, access, unlock, accessRoute } = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("246810") })
    const right = await unlock.POST(request("/api/unlock", { method: "POST", body: { pin: "246810" } }))
    const headers = { cookie: (right.headers.get("set-cookie") ?? "").split(";")[0]! }

    for (const body of [{ lan: false }, { pin: "111111" }]) {
      const put = request("/api/access", { method: "PUT", body, headers })
      expect(passes(proxy(put))).toBe(true)
      expect((await accessRoute.PUT(put)).status).toBe(403)
    }
    expect(access.readAccess().lan).toBe(true)
    expect(access.pinMatches("246810", access.readAccess().pin!)).toBe(true)
    expect((await (await accessRoute.GET(request("/api/access", { headers }))).json()).canChange).toBe(false)
  })

  it("lets the desktop window (internal token) change both", async () => {
    const { access, accessRoute } = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("246810") })
    const headers = { "x-nightscreen-token": access.internalToken() }
    const res = await accessRoute.PUT(request("/api/access", { method: "PUT", body: { pin: "135790" }, headers }))
    expect(res.status).toBe(200)
    expect(access.pinMatches("135790", access.readAccess().pin!)).toBe(true)
    const off = await accessRoute.PUT(request("/api/access", { method: "PUT", body: { lan: false }, headers }))
    expect(off.status).toBe(200)
    expect(access.readAccess().lan).toBe(false)
  })
})

describe("/api/access", () => {
  it("starts closed and refuses to open without a PIN", async () => {
    const { access, accessRoute } = await load()
    expect(access.readAccess()).toEqual({ lan: false, pin: null })
    const res = await accessRoute.PUT(request("/api/access", { method: "PUT", body: { lan: true } }))
    expect(res.status).toBe(400)
    expect(access.readAccess().lan).toBe(false)
  })

  it("rejects a PIN that is too short", async () => {
    const { access, accessRoute } = await load()
    const res = await accessRoute.PUT(request("/api/access", { method: "PUT", body: { pin: "12", lan: true } }))
    expect(res.status).toBe(400)
    expect(access.readAccess()).toEqual({ lan: false, pin: null })
  })

  it("turns Wi-Fi access on with a PIN, and never returns or logs the PIN or its hash", async () => {
    const { access, accessRoute } = await load()
    const spies = (["log", "info", "warn", "error"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    const put = await accessRoute.PUT(request("/api/access", { method: "PUT", body: { pin: "246810", lan: true } }))
    const get = await accessRoute.GET(request("/api/access", { headers: { "x-nightscreen-token": access.internalToken() } }))
    const stored = access.readAccess().pin!
    for (const res of [put, get]) {
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).not.toContain("246810")
      expect(text).not.toContain(stored.hash)
      expect(text).not.toContain(stored.salt)
      expect(JSON.parse(text)).toMatchObject({ lan: true, pinSet: true })
    }
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain("246810")
    vi.restoreAllMocks()
  })
})

describe("Wi-Fi access off", () => {
  it("answers the desktop window and loopback with no PIN", async () => {
    const { proxy } = await load()
    expect(passes(proxy(request("/api/status")))).toBe(true)
    expect(passes(proxy(request("/api/sources", { method: "POST", body: {} })))).toBe(true)
  })

  it("listens on loopback only, and turning it on needs a PIN first", async () => {
    const { access } = await load()
    const { bindHost } = await import("../../../scripts/bind-host.cjs")
    const data = path.join(dir, "data")
    expect(bindHost(data)).toBe("127.0.0.1")
    access.writeAccess({ lan: true, pin: access.hashPin("246810") })
    expect(bindHost(data)).toBe("0.0.0.0")
    access.writeAccess({ lan: false, pin: access.readAccess().pin })
    expect(bindHost(data)).toBe("127.0.0.1")
  })
})

describe("Wi-Fi access turned off while the server is still bound wide", () => {
  const unauthenticated = () => [
    request("/api/sources", { method: "POST", body: { path: "/tmp" } }),
    request("/api/tv", { method: "POST", body: { action: "stop" } }),
  ]

  for (const kept of [true, false]) {
    it(`refuses an unauthenticated phone and PUT /api/access (${kept ? "PIN kept" : "no PIN stored"})`, async () => {
      vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
      const { proxy, access, accessRoute } = await load()
      access.writeAccess({ lan: false, pin: kept ? access.hashPin("246810") : null })

      for (const req of unauthenticated()) {
        const res = proxy(req)
        expect(passes(res)).toBe(false)
        expect(res.status).toBe(401)
      }
      const put = request("/api/access", { method: "PUT", body: { pin: "111111", lan: true } })
      expect((await accessRoute.PUT(put)).status).toBe(403)
      expect(access.readAccess().lan).toBe(false)
      expect(access.readAccess().pin !== null).toBe(kept)
    })
  }

  it("still lets in the internal token, and a phone with the kept PIN's cookie", async () => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
    const { proxy, access, unlock } = await load()
    access.writeAccess({ lan: false, pin: access.hashPin("246810") })
    const token = { "x-nightscreen-token": access.internalToken() }
    expect(passes(proxy(request("/api/sources", { method: "POST", body: {}, headers: token })))).toBe(true)
    const right = await unlock.POST(request("/api/unlock", { method: "POST", body: { pin: "246810" } }))
    const cookie = (right.headers.get("set-cookie") ?? "").split(";")[0]!
    expect(passes(proxy(request("/api/status", { headers: { cookie } })))).toBe(true)
  })
})

describe("Wi-Fi access turned on while the server is still bound to loopback", () => {
  it("lets this computer through with no PIN", async () => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "127.0.0.1")
    const { proxy, access } = await load()
    access.writeAccess({ lan: true, pin: access.hashPin("246810") })

    for (const req of [
      request("/api/status", { host: "127.0.0.1:3847" }),
      request("/", { host: "127.0.0.1:3847" }),
      request("/api/sources", { method: "POST", body: { path: "/tmp" }, host: "127.0.0.1:3847" }),
      request("/api/tv", { method: "POST", body: { action: "stop" }, host: "127.0.0.1:3847" }),
    ]) {
      const res = proxy(req)
      expect(passes(res)).toBe(true)
      expect(res.status).not.toBe(401)
    }
  })
})

describe("loopback-bound with Wi-Fi access off", () => {
  it("works with no PIN and lets the setting change", async () => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "127.0.0.1")
    const { proxy, accessRoute } = await load()
    for (const req of [
      request("/api/sources", { method: "POST", body: { path: "/tmp" } }),
      request("/api/tv", { method: "POST", body: { action: "stop" } }),
    ]) {
      expect(passes(proxy(req))).toBe(true)
    }
    const put = request("/api/access", { method: "PUT", body: { pin: "246810", lan: true } })
    expect((await accessRoute.PUT(put)).status).toBe(200)
  })
})
