import fs from "fs"
import os from "os"
import path from "path"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The PIN test makes an internal token; keep it out of the checkout.
const cwd = process.cwd()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightscreen-host-"))
process.chdir(dir)
afterAll(() => {
  process.chdir(cwd)
  fs.rmSync(dir, { recursive: true, force: true })
})

// A machine called "tv" with one LAN address and one IPv6 address.
vi.mock("os", async (importOriginal) => {
  const real = await importOriginal<typeof import("os")>()
  const fake = {
    ...real,
    hostname: () => "tv",
    networkInterfaces: () => ({
      lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
      eth0: [
        { address: "192.168.1.20", family: "IPv4", internal: false },
        { address: "fe80::1234", family: "IPv6", internal: false },
      ],
    }),
  }
  return { ...fake, default: fake }
})

const { hostnameFromHeader, isAllowedHost, lanAddresses, resetHostCache } = await import("@/lib/lan")
const { NextRequest } = await import("next/server")
const { proxy, config } = await import("@/proxy")
const { HOSTED_ENDPOINTS } = await import("@/lib/hosted-api")
const { hashPin, writeAccess } = await import("@/lib/access")
const { currentBrowserLaunch, recordBrowserLaunch, resetBrowserPlayback } = await import("@/lib/browser-playback")

beforeEach(() => resetHostCache())
afterEach(() => vi.unstubAllEnvs())

describe("hostnameFromHeader", () => {
  it("strips ports, brackets and a trailing dot", () => {
    expect(hostnameFromHeader("TV.local:3847")).toBe("tv.local")
    expect(hostnameFromHeader("[::1]:3847")).toBe("::1")
    expect(hostnameFromHeader("::1")).toBe("::1")
    expect(hostnameFromHeader("localhost.")).toBe("localhost")
    expect(hostnameFromHeader("")).toBeNull()
    expect(hostnameFromHeader(null)).toBeNull()
  })
})

describe("isAllowedHost", () => {
  it("accepts names this machine answers to", () => {
    for (const host of [
      "localhost:3847", "127.0.0.1:3847", "[::1]:3847", "192.168.1.20:3847",
      "[fe80::1234]:3847", "tv:3847", "tv.local:3847", "TV.LOCAL",
    ]) {
      expect(isAllowedHost(host), host).toBe(true)
    }
    expect(lanAddresses()).toEqual(["192.168.1.20"])
  })

  it("refuses other names, such as a rebinding attacker's domain", () => {
    for (const host of [
      "evil.example:3847", "127.0.0.1.nip.io:3847", "192.168.1.21:3847", "tv.evil.example",
      "localhost.evil.example", "", null,
    ]) {
      expect(isAllowedHost(host), String(host)).toBe(false)
    }
  })

  it("accepts names from NIGHTSCREEN_ALLOWED_HOSTS", () => {
    vi.stubEnv("NIGHTSCREEN_ALLOWED_HOSTS", " tv.tailnet.ts.net , https://nightscreen.example:8443/, *.home.arpa")
    expect(isAllowedHost("tv.tailnet.ts.net")).toBe(true)
    expect(isAllowedHost("nightscreen.example:443")).toBe(true)
    expect(isAllowedHost("den.home.arpa:3847")).toBe(true)
    expect(isAllowedHost("home.arpa.evil.example")).toBe(false)
    expect(isAllowedHost("other.ts.net")).toBe(false)
  })
})

describe("proxy", () => {
  function req(path: string, headers: Record<string, string>) {
    return new NextRequest(`http://${headers.host ?? "x"}${path}`, { headers })
  }

  it("covers pages, the API, the PIN page and static files", () => {
    const pattern = new RegExp(`^${config.matcher[0]}$`)
    for (const path of ["/", "/remote", "/api/status", "/api/unlock", "/unlock", "/_next/static/x.js"]) {
      expect(pattern.test(path), path).toBe(true)
    }
  })

  it("answers 421 to an unknown Host on every route, PIN or not", async () => {
    for (const path of ["/", "/api/tv", "/unlock", "/api/unlock", "/_next/static/chunks/a.js"]) {
      const res = proxy(req(path, { host: "evil.example:3847" }))
      expect(res.status, path).toBe(421)
      expect(res.headers.get("content-type")).toContain("text/plain")
    }
  })

  it("lets a known host through when Wi-Fi access is off", () => {
    writeAccess({ lan: false, pin: null })
    const res = proxy(req("/api/status", { host: "192.168.1.20:3847" }))
    expect(res.status).toBe(200)
    expect(res.headers.get("x-middleware-next")).toBe("1")
  })

  it("asks for the PIN on a ts.net Host even when the server is bound to loopback", () => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "127.0.0.1")
    vi.stubEnv("NIGHTSCREEN_ALLOWED_HOSTS", "*.ts.net")
    writeAccess({ lan: false, pin: hashPin("246810") })
    expect(proxy(req("/api/status", { host: "peak.tailnet.ts.net" })).status).toBe(401)
    const page = proxy(req("/remote", { host: "peak.tailnet.ts.net" }))
    expect(page.status).toBe(307)
    expect(page.headers.get("location")).toMatch(/\/unlock/)
    expect(proxy(req("/api/status", { host: "localhost:3847" })).headers.get("x-middleware-next")).toBe("1")
    expect(proxy(req("/api/status", { host: "127.0.0.1:3847" })).headers.get("x-middleware-next")).toBe("1")
    expect(proxy(req("/", { host: "[::1]:3847" })).headers.get("x-middleware-next")).toBe("1")
  })

  it("lets a local-file launch key skip the PIN only on a loopback Host", () => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "127.0.0.1")
    vi.stubEnv("NIGHTSCREEN_ALLOWED_HOSTS", "*.ts.net")
    writeAccess({ lan: false, pin: hashPin("246810") })
    resetBrowserPlayback()
    recordBrowserLaunch({ launchId: "launch-local", playUrl: "/tmp/ep.mp4", local: true })
    const key = currentBrowserLaunch()?.fileKey
    expect(key).toMatch(/^[a-f0-9]{32}$/)
    const path = `/api/stream/launch-local/file?k=${key}`
    expect(proxy(req(path, { host: "127.0.0.1:3847" })).headers.get("x-middleware-next")).toBe("1")
    expect(proxy(req(path, { host: "peak.tailnet.ts.net" })).status).toBe(401)
    resetBrowserPlayback()
  })

  it("still asks for the PIN on a known host when the server is bound wide, except on the PIN page", () => {
    // The restarted server is listening beyond loopback; the file flag alone isn't that.
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
    writeAccess({ lan: true, pin: hashPin("246810") })
    expect(proxy(req("/api/status", { host: "tv.local:3847" })).status).toBe(401)
    expect(proxy(req("/remote", { host: "tv.local:3847" })).status).toBe(307)
    expect(proxy(req("/unlock", { host: "tv.local:3847" })).headers.get("x-middleware-next")).toBe("1")
    expect(proxy(req("/api/unlock", { host: "tv.local:3847" })).headers.get("x-middleware-next")).toBe("1")
    // The PIN page's paper grain, in both themes.
    for (const file of ["/grain-light.png", "/grain-dark.png"]) {
      expect(proxy(req(file, { host: "tv.local:3847" })).headers.get("x-middleware-next")).toBe("1")
    }
  })
})

describe("proxy with the hosted site, bound wide", () => {
  const HOSTED = "https://nightscreen.wherekevin.is"

  function call(path: string, headers: Record<string, string>, method = "GET") {
    return proxy(new NextRequest(`http://localhost:3847${path}`, { method, headers: { host: "localhost:3847", ...headers } }))
  }

  beforeEach(() => {
    vi.stubEnv("NIGHTSCREEN_BIND_HOST", "0.0.0.0")
    writeAccess({ lan: true, pin: hashPin("246810") })
  })

  const passes = (res: Response) => res.headers.get("x-middleware-next") === "1"
  const concrete = (path: string) => path.replace(/:id|:showId/, "tt1").replace(":key", "abc").replace(":action", "start")
  const table = HOSTED_ENDPOINTS.map((endpoint) => {
    const [method, path] = endpoint.split(" ")
    return { method, path: concrete(path) }
  })
  // A tokenless setup status is the old landing page's read, so it carries the version here.
  const paired = { origin: HOSTED, "x-nightscreen-api-version": "1" }

  it("skips the PIN for every hosted endpoint, by method", () => {
    for (const { method, path } of table) {
      expect(passes(call(path, paired, method)), `${method} ${path}`).toBe(true)
      for (const other of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
        if (table.some((route) => route.path === path && route.method === other)) continue
        expect(call(path, paired, other).status, `${other} ${path}`).toBe(401)
      }
    }
  })

  it("keeps the PIN on everything else", () => {
    for (const path of [
      "/api/shows",
      "/api/channels",
      "/api/setup/token",
      "/api/setup/commands",
      "/api/setup/status",
      "/api/pairing/pending",
      "/api/setup/update",
    ]) {
      expect(call(path, { origin: HOSTED }).status, path).toBe(401)
    }
    // The PIN page's own endpoint is public to everyone, and gains no CORS approval.
    expect(call("/api/unlock", { origin: HOSTED }, "OPTIONS").headers.get("access-control-allow-origin")).toBeNull()
    expect(call("/api/version", {}).status).toBe(401)
    expect(call("/api/version", { origin: "http://localhost:3847" }).status).toBe(401)
    expect(call("/api/version", { origin: "https://evil.example" }).status).toBe(401)
    expect(call("/api/version", { origin: HOSTED, host: "tv.local:3847" }).status).toBe(401)
  })

  it("approves a preflight for every hosted endpoint", () => {
    for (const { method, path } of table) {
      const res = preflightFor(path, { origin: HOSTED, "access-control-request-method": method })
      expect(res.status, `${method} ${path}`).toBe(204)
      expect(res.headers.get("access-control-allow-origin")).toBe(HOSTED)
    }
  })

  it("preflights the development origins and refuses a non-loopback Host", () => {
    const headers = { "access-control-request-method": "PUT" }
    for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
      expect(preflightFor("/api/setup/autostart", { ...headers, origin }).status, origin).toBe(204)
    }
    const res = preflightFor("/api/setup/autostart", { ...headers, origin: HOSTED, host: "tv.local:3847" })
    expect(res.status).toBe(403)
  })

  const preflightFor = (path: string, headers: Record<string, string>) => call(path, headers, "OPTIONS")

  it("approves a preflight from the hosted site", () => {
    const res = preflightFor("/api/pairing/start", {
      origin: HOSTED,
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type,x-nightscreen-api-version",
      "access-control-request-private-network": "true",
    })
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-origin")).toBe(HOSTED)
    expect(res.headers.get("access-control-allow-private-network")).toBe("true")
    expect(res.headers.get("access-control-allow-methods")).toBe("GET, POST, PUT, PATCH, DELETE, OPTIONS")
    expect(res.headers.get("access-control-allow-headers")?.toLowerCase()).toBe(
      "content-type, x-nightscreen-setup-token, x-nightscreen-api-version, idempotency-key",
    )
    expect(res.headers.get("access-control-max-age")).toBe("600")
    expect(res.headers.get("access-control-allow-credentials")).toBeNull()
  })

  it("refuses other preflights", async () => {
    const cases: [string, Record<string, string>, string, string | null][] = [
      ["/api/pairing/start", { origin: "https://evil.example" }, "origin_not_allowed", null],
      ["/api/pairing/start", { origin: "null" }, "origin_not_allowed", null],
      ["/api/pairing/start", {}, "origin_not_allowed", null],
      ["/api/pairing/pending", { origin: HOSTED }, "same_origin_only", null],
      ["/api/setup/token", { origin: "https://evil.example" }, "same_origin_only", null],
      ["/api/version", { origin: HOSTED, "access-control-request-method": "TRACE" }, "forbidden", HOSTED],
      ["/api/shows", { origin: HOSTED, "access-control-request-method": "GET" }, "forbidden", HOSTED],
      ["/api/channels", { origin: HOSTED, "access-control-request-method": "GET" }, "forbidden", HOSTED],
      ["/api/version", { origin: HOSTED, "access-control-request-headers": "x-other" }, "forbidden", HOSTED],
    ]
    for (const [path, headers, code, cors] of cases) {
      const res = preflightFor(path, headers)
      expect(res.status, path + code).toBe(403)
      expect(res.headers.get("access-control-allow-origin"), path + code).toBe(cors)
      expect((await res.json()).error.code).toBe(code)
    }
  })
})
